// ============================================================
// EDITOR: apri/chiudi quaderno + aggiornamento formato + orchestrazione
// ============================================================

import { state, viewport } from '../../shared/core/state.js';
import { emit, on } from '../../shared/core/events.js';
import { PAGE_WIDTH } from '../render/canvas-helpers.js';
import { showToast } from '../../shared/ui-components/toast.js';
import {
  loadNotebookWithPages, saveNotebookToDB, CURRENT_NOTEBOOK_FORMAT
} from '../../shared/persistence/db.js';
import { setCurrentNotebook, getCurrentNotebook } from '../../shared/persistence/session.js';
import { scheduleSave, forceSave, cancelPendingSave, flushAutoSave } from '../../shared/persistence/autosave.js';
import {
  DEFAULT_NOTEBOOK_TITLE,
  normalizeNotebookTitle
} from '../../shared/persistence/notebook-title.js';
import { createOpenGuard } from './open-guard.js';
import {
  countPageWorkUnits,
  shouldYieldPageBatch,
  getPoolRenderOrder,
  formatNotebookOpeningTitle
} from './open-loader-plan.js';
import { packStrokes, unpackStrokes } from '../../shared/persistence/serialization.js';
import { showProgressDialog } from '../../shared/ui-components/progress-dialog.js';
import {
  createNewPageDOM, scheduleResolutionRefresh, updateActivePageFromViewport,
  installViewportResizeObserver, refreshCanvasResolution, centerViewport,
  cancelPendingPageTimers, getViewportDockClearance
} from './pages.js';
import { pagePool } from './page-pool.js';
import { clearStrokeCache } from '../render/stroke-cache.js';
import {
  refreshPageCounter, setDockDrawingHidden,
  applyBgPatternToUI, applySnapTogglesToUI, applyEraserLevelToUI,
  closeAllEditorMenus
} from '../toolbar/toolbar.js';
import { resetHistory, flushHistory } from '../history/history.js';
import {
  setViewportChangeHandler, applyTransform, clampViewport, invalidateClampCache
} from '../viewport/transform.js';
import {
  clearSelection,
  hasLassoSelection,
  isPinnedPasteMode,
  updateSelectionMenuPosition,
  hidePasteContextMenu
} from '../tools/selection/lazo.js';
import { finalizePendingShape } from '../tools/shapes/shapes.js';
import {
  commitActiveTextBox, resetTextToolState, updateTextSelectionMenuPosition
} from '../tools/text.js';
import { abortCurrentDrawing } from '../tools/dispatcher.js';
import {
  initToolbarSettings, resetToolbarSettings,
  getToolbarSettings, getActiveToolConfig, getToolbarSettingsForSave
} from '../toolbar/toolbar-settings.js';
import {
  pushEditorBackState,
  popEditorBackStateIfActive
} from '../../shared/core/back-navigation.js';

const _openGuard = createOpenGuard();
let _returningPromise = null;
let _activeOpenDialog = null;

function _yieldToUI() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function _yieldToPaint() {
  if (typeof document !== 'undefined' && document.hidden) {
    return _yieldToUI();
  }
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const fallback = setTimeout(finish, 50);
    requestAnimationFrame(() => {
      setTimeout(() => {
        clearTimeout(fallback);
        finish();
      }, 0);
    });
  });
}

function _ensureOpenDialog(title) {
  if (!_activeOpenDialog) {
    _activeOpenDialog = showProgressDialog(title);
  } else {
    _activeOpenDialog.setTitle(title);
  }
  return _activeOpenDialog;
}

function _closeOpenDialog() {
  if (_activeOpenDialog) {
    _activeOpenDialog.close();
    _activeOpenDialog = null;
  }
}

let _menuPosRaf = null;
function _scheduleSelectionMenuReposition() {
  if (_menuPosRaf !== null) return;
  _menuPosRaf = requestAnimationFrame(() => {
    _menuPosRaf = null;
    if (hasLassoSelection() || isPinnedPasteMode()) updateSelectionMenuPosition();
    if (state.selectedTextBoxId && !state.editingTextBoxId) updateTextSelectionMenuPosition();
  });
}

export function initEditorHandlers() {
  setViewportChangeHandler(() => {
    if (!viewport.isPinching) {
      scheduleResolutionRefresh();
      updateActivePageFromViewport();
    }
    if (hasLassoSelection() || isPinnedPasteMode() || (state.selectedTextBoxId && !state.editingTextBoxId)) {
      _scheduleSelectionMenuReposition();
    }
  });
  window.addEventListener('resize', () => updateActivePageFromViewport());
  on('toolbar:menu-changed', () => {
    if (hasLassoSelection() || isPinnedPasteMode() || (state.selectedTextBoxId && !state.editingTextBoxId)) {
      _scheduleSelectionMenuReposition();
    }
  });
  installViewportResizeObserver();
}

function _resetEditorWorkspace({ keepNotebook = false } = {}) {
  closeAllEditorMenus();
  hidePasteContextMenu();
  cancelPendingPageTimers();
  abortCurrentDrawing();
  clearSelection({ dismissPinnedPaste: true });
  pagePool.reset();
  clearStrokeCache();
  const container = document.getElementById('canvasContainer');
  if (container) container.innerHTML = '';
  state.pages = [];
  state.pendingShape = null;
  state.currentStroke = null;
  state.currentPointerId = null;
  state.currentPageForPointer = null;
  state.isDrawing = false;
  resetTextToolState();
  if (!keepNotebook) {
    setCurrentNotebook(null);
  }
  setDockDrawingHidden(false, { immediate: true });
  resetToolbarSettings();
  resetHistory();
}

export function getActiveOrOpeningNotebookId() {
  return _openGuard.getActiveOrOpeningId(getCurrentNotebook()?.id ?? null);
}

export function isEditorActive() {
  if (getCurrentNotebook() !== null || _openGuard.getState().isOpening) return true;
  const lib = document.getElementById('libraryView');
  return !!(lib && lib.classList.contains('hidden'));
}

export async function openNotebook(id) {
  const myToken = _openGuard.beginOpen(id);

  if (_returningPromise) {
    try {
      await _returningPromise;
    } catch {
      // ignore return cleanup failure
    }
    if (!_openGuard.isCurrent(myToken)) return;
  }

  const prevNb = getCurrentNotebook();
  if (prevNb && prevNb.id !== id) {
    try {
      await flushActiveEditorBeforeLeave({ deselect: true });
    } catch (err) {
      console.warn('[editor] flush previous notebook before switch failed:', err);
    }
    if (!_openGuard.isCurrent(myToken)) return;
    _resetEditorWorkspace();
  } else if (prevNb && prevNb.id === id) {
    cancelPendingSave();
    _resetEditorWorkspace();
  } else {
    cancelPendingSave();
  }

  pushEditorBackState(id);
  _closeOpenDialog();

  const openDlg = _ensureOpenDialog('Apertura quaderno...');
  openDlg.update({ done: 0, total: 0, label: 'Lettura quaderno dal database...' });

  let nb;
  try {
    nb = await loadNotebookWithPages(id);
  } catch (err) {
    if (_openGuard.isCurrent(myToken)) {
      _openGuard.finishOpen(myToken);
      _closeOpenDialog();
      if (!getCurrentNotebook()) popEditorBackStateIfActive();
    }
    console.error('[editor] load failed:', err);
    showToast('Errore nel caricamento del quaderno', '❌');
    return;
  }

  if (!_openGuard.isCurrent(myToken)) {
    _closeOpenDialog();
    return;
  }
  if (!nb) {
    _openGuard.finishOpen(myToken);
    _closeOpenDialog();
    if (!getCurrentNotebook()) popEditorBackStateIfActive();
    return;
  }

  let wasUpgraded = false;
  const unpackedByPageId = new Map();

  try {
    nb.title = normalizeNotebookTitle(nb.title, DEFAULT_NOTEBOOK_TITLE);
    openDlg.setTitle(formatNotebookOpeningTitle(nb.title));

    const needsUpgrade = !!nb._needsFormatUpgrade;
    const orderReconstructed = !!nb._orderReconstructed;
    const legacyPageIds = Array.isArray(nb._legacyPageIds) ? nb._legacyPageIds : [];
    const legacyIdSet = new Set(legacyPageIds);

    initToolbarSettings(nb.toolbarSettings || null);

    if (needsUpgrade) {
      wasUpgraded = true;
      const dlg = _ensureOpenDialog('Aggiornamento quaderno al nuovo formato...');
      const totalPages = nb.pages.length || 1;
      dlg.update({ done: 0, total: totalPages, label: 'Conversione pagine in corso...' });
      await _yieldToUI();
      if (!_openGuard.isCurrent(myToken)) return;

      const pagesToPersist = [];
      for (let i = 0; i < nb.pages.length; i++) {
        if (!_openGuard.isCurrent(myToken)) return;
        const pageData = nb.pages[i];
        if (legacyIdSet.has(pageData.pageId)) {
          const unpacked = unpackStrokes(pageData.strokes || []);
          pageData.strokes = packStrokes(unpacked);
          unpackedByPageId.set(pageData.pageId, unpacked);
          pagesToPersist.push(pageData.pageId);
        }
        dlg.update({ done: i + 1, total: totalPages, label: 'Conversione pagine al nuovo formato' });
        if ((i & 3) === 3) await _yieldToUI();
      }

      if (!_openGuard.isCurrent(myToken)) return;

      nb.pattern = nb.pattern || 'ruled';
      nb.lastEditAt = nb.lastEditAt || nb.updatedAt || nb.createdAt || new Date().toISOString();
      nb.toolbarSettings = getToolbarSettingsForSave();
      nb.formatVersion = CURRENT_NOTEBOOK_FORMAT;

      dlg.update({ done: totalPages, total: totalPages, label: 'Salvataggio nel nuovo formato...' });
      await _yieldToUI();
      if (!_openGuard.isCurrent(myToken)) return;

      try {
        await saveNotebookToDB(nb, pagesToPersist, {
          saveOrder: true,
          replaceAllPages: orderReconstructed,
          preserveLastEditAt: true,
          preserveUpdatedAt: true
        });
      } catch (saveErr) {
        console.warn('[editor] Salvataggio upgrade fallito:', saveErr);
      }

      if (!_openGuard.isCurrent(myToken)) return;
      openDlg.setTitle(formatNotebookOpeningTitle(nb.title));
    }

    delete nb._needsFormatUpgrade;
    delete nb._orderReconstructed;
    delete nb._legacyPageIds;

    setCurrentNotebook(nb);
    const docTitleEl = document.getElementById('docTitle');
    if (docTitleEl) docTitleEl.value = nb.title;
    state.bgPattern = nb.pattern || 'ruled';
    applyToolbarControlsToUI();

    pagePool.reset();

    const container = document.getElementById('canvasContainer');
    container.innerHTML = '';
    state.pages = [];
    state.pendingShape = null;
    clearSelection({ dismissPinnedPaste: true });
    state.currentStroke = null;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state.isDrawing = false;
    resetTextToolState();

    if (nb.pages && nb.pages.length > 0) {
      const total = nb.pages.length;
      const frag = document.createDocumentFragment();
      let pendingWorkUnits = 0;
      for (let i = 0; i < total; i++) {
        if (!_openGuard.isCurrent(myToken)) return;
        const pageData = nb.pages[i];
        const preUnpacked = unpackedByPageId.get(pageData.pageId);
        const initialStrokes = preUnpacked || pageData.strokes || [];
        createNewPageDOM(
          pageData.pageIndex,
          initialStrokes,
          pageData.pageId,
          pageData.textBoxes || [],
          { parent: frag, alreadyUnpacked: !!preUnpacked }
        );

        pendingWorkUnits += countPageWorkUnits(pageData);
        if (_activeOpenDialog) {
          _activeOpenDialog.update({ done: i + 1, total, label: 'Preparazione pagine' });
        }
        if (shouldYieldPageBatch({ index: i, total, pendingWorkUnits })) {
          pendingWorkUnits = 0;
          await _yieldToUI();
        }
      }
      if (!_openGuard.isCurrent(myToken)) return;
      container.appendChild(frag);
    } else {
      createNewPageDOM(0, [], null, []);
    }

    if (!_openGuard.isCurrent(myToken)) return;

    const targetIndex = Math.min(
      typeof nb.lastPageIndex === 'number' ? nb.lastPageIndex : 0,
      state.pages.length - 1
    );
    state.activePageIndex = Math.max(0, targetIndex);

    const renderOrder = getPoolRenderOrder(state.activePageIndex, state.pages.length, 2);
    if (_activeOpenDialog) {
      _activeOpenDialog.update({
        done: 0,
        total: renderOrder.length,
        label: 'Rendering iniziale...'
      });
    }

    document.getElementById('libraryView').classList.add('hidden');
    window.dispatchEvent(new CustomEvent('inknote:notebook-opened', {
      detail: { id: nb.id }
    }));

    // Cede un frame affinché il browser dipinga il loader sopra l'editor
    // prima del rendering ad alta densità dei canvas delle pagine.
    await _yieldToPaint();
    if (!_openGuard.isCurrent(myToken)) return;

    const targetPage = state.pages[state.activePageIndex];
    if (targetPage) {
      const vp = document.getElementById('viewport');
      viewport.scale = 1.0;
      const pageLeft = targetPage.wrapper.offsetLeft;
      const pageW = targetPage.wrapper.offsetWidth || PAGE_WIDTH;
      viewport.x = vp.clientWidth / 2 - (pageLeft + pageW / 2) * viewport.scale;
      viewport.y = -targetPage.wrapper.offsetTop * viewport.scale + getViewportDockClearance();
      invalidateClampCache();
      const c = clampViewport(viewport.x, viewport.y);
      viewport.x = c.x;
      viewport.y = c.y;
      applyTransform(false);

      for (let step = 0; step < renderOrder.length; step++) {
        if (!_openGuard.isCurrent(myToken)) return;
        pagePool.forceAssign(renderOrder[step], { forceRedraw: true });
        if (_activeOpenDialog) {
          _activeOpenDialog.update({
            done: step + 1,
            total: renderOrder.length,
            label: 'Rendering pagine'
          });
        }
        if (step < renderOrder.length - 1) {
          await _yieldToUI();
        }
      }
      if (!_openGuard.isCurrent(myToken)) return;
      pagePool.updateAround(state.activePageIndex, false);
    } else {
      centerViewport();
      refreshCanvasResolution(true);
    }

    if (!_openGuard.isCurrent(myToken)) return;

    refreshPageCounter();
    resetHistory();

    await _yieldToPaint();
    if (!_openGuard.isCurrent(myToken)) return;

    if (wasUpgraded) {
      showToast(`Quaderno "${nb.title}" aggiornato al nuovo formato`, '✨');
    }
  } finally {
    if (_openGuard.isCurrent(myToken)) {
      _openGuard.finishOpen(myToken);
      _closeOpenDialog();
    }
  }
}

export async function returnToLibrary({ fromPopstate = false } = {}) {
  if (_returningPromise) return _returningPromise;

  _returningPromise = (async () => {
    _openGuard.cancelAll();
    _closeOpenDialog();
    closeAllEditorMenus();
    hidePasteContextMenu();
    cancelPendingPageTimers();

    const docTitleEl = document.getElementById('docTitle');
    if (docTitleEl && getCurrentNotebook()) {
      updateCurrentNotebookTitle(docTitleEl.value);
    }
    if (state.pendingShape) finalizePendingShape();
    if (state.editingTextBoxId || state.selectedTextBoxId) {
      commitActiveTextBox({ deselect: true });
    }
    abortCurrentDrawing();
    try {
      await forceSave();
    } catch {
      // errore già loggato in autosave; procediamo comunque
    }

    _resetEditorWorkspace();

    window.dispatchEvent(new CustomEvent('inknote:notebook-closed'));
    document.getElementById('libraryView').classList.remove('hidden');
    if (!fromPopstate) {
      popEditorBackStateIfActive();
    }
    emit('library:refresh');
  })().finally(() => {
    _returningPromise = null;
  });

  return _returningPromise;
}

export function flushActiveEditorBeforeLeave({ deselect = false } = {}) {
  const nb = getCurrentNotebook();
  if (!nb) {
    return flushAutoSave();
  }
  const docTitleEl = document.getElementById('docTitle');
  if (docTitleEl) {
    updateCurrentNotebookTitle(docTitleEl.value);
  }
  if (state.pendingShape) {
    finalizePendingShape();
  }
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect });
  }
  flushHistory();
  return flushAutoSave();
}

export function updateCurrentNotebookTitle(newTitle) {
  const nb = getCurrentNotebook();
  const docTitleEl = document.getElementById('docTitle');
  const resolved = normalizeNotebookTitle(newTitle, nb?.title || DEFAULT_NOTEBOOK_TITLE);
  if (docTitleEl && docTitleEl.value !== resolved) {
    docTitleEl.value = resolved;
  }
  if (!nb) return resolved;
  if (nb.title !== resolved) {
    nb.title = resolved;
    scheduleSave({ markDirty: false });
  }
  return resolved;
}

export function closeNotebookIfOpen(id) {
  const nb = getCurrentNotebook();
  const res = _openGuard.cancelIfTarget(id, nb?.id ?? null);
  if (!res.cancelled) return false;

  _closeOpenDialog();
  cancelPendingSave();
  if (res.isCurrentTarget) {
    _resetEditorWorkspace();
  } else {
    closeAllEditorMenus();
    cancelPendingPageTimers();
    abortCurrentDrawing();
  }
  if (!getCurrentNotebook()) {
    popEditorBackStateIfActive();
  }
  window.dispatchEvent(new CustomEvent('inknote:notebook-closed'));
  return true;
}

function applyToolbarControlsToUI() {
  const s = getToolbarSettings();
  const conf = getActiveToolConfig();
  const activeStabilization = (conf && typeof conf.stabilization === 'number')
    ? conf.stabilization
    : s.stabilization;
  const stabSlider = document.getElementById('stabilizationSlider');
  const stabLabel  = document.getElementById('stabilizationValue');
  if (stabSlider) stabSlider.value = activeStabilization;
  if (stabLabel)  stabLabel.innerText = activeStabilization;

  const lazyToggle = document.getElementById('lazyStringToggle');
  if (lazyToggle) {
    lazyToggle.checked = (conf && typeof conf.lazyString === 'boolean')
      ? conf.lazyString
      : !!s.lazyString;
  }

  const activePressureSmoothing = (conf && typeof conf.pressureSmoothing === 'number')
    ? conf.pressureSmoothing
    : (s.pressureSmoothing ?? 0);
  const psSlider = document.getElementById('pressureSmoothingSlider');
  const psLabel  = document.getElementById('pressureSmoothingValue');
  if (psSlider) psSlider.value = activePressureSmoothing;
  if (psLabel)  psLabel.innerText = activePressureSmoothing;

  const activeSmoothing = (conf && typeof conf.smoothing === 'number')
    ? conf.smoothing
    : s.smoothing;

  const slider = document.getElementById('smoothingSlider');
  const label  = document.getElementById('smoothingValue');
  if (slider) slider.value = activeSmoothing;
  if (label)  label.innerText = activeSmoothing;

  const eraserModeSel = document.getElementById('eraserModeSelect');
  if (eraserModeSel) eraserModeSel.value = s.eraserMode;

  applySnapTogglesToUI();
  applyEraserLevelToUI();
  applyBgPatternToUI();
  const adaptiveEl = document.getElementById('adaptivePressureToggle');
  if (adaptiveEl) adaptiveEl.checked = state.settings?.adaptivePressure !== false;
}