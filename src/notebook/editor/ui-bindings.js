// ============================================================
// BINDINGS UI EDITOR
// Collega gli elementi DOM dell'editor alle rispettive funzioni.
// Chiamato una volta sola da main.js dopo il load.
//
// NOTA: gli elementi della toolbar v2 (mainbar, dock, popover
// Foglio, menu Condivisione/Export) sono gestiti internamente da
// features/toolbar/toolbar.js. Qui restano solo i bind
// "editor-specifici" e gli header/menu actions.
// ============================================================

import { state, authState } from '../../shared/core/state.js';
import { on } from '../../shared/core/events.js';
import { showToast } from '../../shared/ui-components/toast.js';
import { bindSingleLineEnterSubmit } from '../../shared/ui-components/enter-submit.js';
import { signInWithGoogle } from '../../shared/auth/firebase.js';
import {
  setMainMenu, setTool, selectColor, updateStrokeWidth, updateOpacity,
  updateStabilization, updateLazyString, updatePressureSmoothing,
  updateSmoothing, updateSmoothingAlgorithm, updateAdaptivePressure,
  updateEraserMode, toggleCompactMode, initCompactFullscreenSync,
  applySnapTogglesToUI, applyEraserLevelToUI,
  closeToolbarMenu, closeAllEditorMenus, repositionEditorPopovers
} from '../toolbar/toolbar.js';
import { getToolbarSettings } from '../toolbar/toolbar-settings.js';
import { openSettingsModal } from '../../shared/settings/settings-modal.js';
import { exportToPDF } from './export-pdf.js';
import { undo, redo } from '../history/history.js';
import { returnToLibrary, updateCurrentNotebookTitle } from './editor.js';
import { clearCurrentPage, resetZoom, zoomByFactor } from './pages.js';
import {
  computeSafeHudViewportRect,
  shouldStartUndoRedoDrag,
  resolveDefaultUndoRedoPosition,
  getUndoRedoDimensions
} from './hud-layout.js';
import { getSettings, onSettingsChanged } from '../../shared/core/app-settings.js';
import {
  clearSelection, deleteSelectedStrokes,
  copySelection, cutSelection, pasteSelection, duplicateSelection,
  previewSelectionColor, changeSelectionColor,
  previewSelectionWidth, changeSelectionWidth,
  stepSelectionFontSize,
  changeSelectionStyle,
  toggleSelectionStylePopover,
  hideSelectionStylePopover,
  isSelectionStylePopoverOpen,
  hasLassoSelection,
  isPinnedPasteMode,
  updateSelectionMenuPosition
} from '../tools/selection/lazo.js';
import { registerExternalMenuCloser, subscribeViewportChanges } from '../../shared/ui-components/floating-menu.js';
import { clampBoxToViewportRect, getVisualViewportRect } from '../../shared/ui-components/floating-menu-position.js';
import { finalizePendingShape } from '../tools/shapes/shapes.js';
import { commitActiveTextBox, editTextBoxById, updateTextSelectionMenuPosition } from '../tools/text.js';
import { getCurrentNotebook } from '../../shared/persistence/session.js';
import { forceSave } from '../../shared/persistence/autosave.js';
import { exportCurrentNotebookFlow } from '../../shared/persistence/backup/fileManager.js';
import { openSharingModal, handleGoogleAuthError } from '../../shared/sharing/sharing-ui.js';

async function _flushCurrentNotebookForAction() {
  if (state.pendingShape) finalizePendingShape();
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }
  const nb = getCurrentNotebook();
  if (!nb) return null;
  await forceSave();
  return getCurrentNotebook();
}

function _openEditorSettings() {
  closeAllEditorMenus();
  if (state.pendingShape) finalizePendingShape();
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }
  openSettingsModal();
}

async function _handleSendCurrentNotebook() {
  closeAllEditorMenus();
  if (!authState.user) {
    if (authState.loading) return;
    try {
      const user = await signInWithGoogle();
      if (!user) return;
      showToast(`Benvenuto, ${user.displayName || user.email}!`, '👋');
    } catch (err) {
      await handleGoogleAuthError(err);
      return;
    }
  }

  let nb;
  try {
    nb = await _flushCurrentNotebookForAction();
  } catch (err) {
    console.error('[editor-send] save before share failed:', err);
    showToast('Salvataggio non riuscito prima dell\'invio', '❌');
    return;
  }
  if (!nb) {
    showToast('Nessun quaderno aperto', '⚠️');
    return;
  }
  openSharingModal({ sendNotebooks: [nb] });
}

export function bindEditorUI() {
  // --- Mainbar: 5 voci (3 modalità in Riga 2 + 2 popover rapidi) ---
  document.querySelectorAll('.main-menu-btn').forEach(btn => {
    btn.addEventListener('click', () => setMainMenu(btn.dataset.menu));
  });

  // --- Riga 2 Writing: palette colori (inerte quando Gomma attiva) ---
  document.querySelectorAll('.color-swatch').forEach(swatch => {
    swatch.addEventListener('click', () => {
      if (state.activeTool === 'eraser') return;
      selectColor(swatch.dataset.color, swatch);
    });
  });

  // --- Popover Tool Config: spessore, opacità, levigatura ---
  document.getElementById('strokeWidthSlider')
    ?.addEventListener('input', (e) => updateStrokeWidth(e.target.value));

  document.getElementById('toolOpacitySlider')
    ?.addEventListener('input', (e) => updateOpacity(e.target.value));

  document.getElementById('stabilizationSlider')
    ?.addEventListener('input', (e) => updateStabilization(e.target.value));

  document.getElementById('lazyStringToggle')
    ?.addEventListener('change', (e) => updateLazyString(e.target.checked));

  document.getElementById('pressureSmoothingSlider')
    ?.addEventListener('input', (e) => updatePressureSmoothing(e.target.value));

  document.getElementById('smoothingSlider')
    ?.addEventListener('input', (e) => updateSmoothing(e.target.value));

  document.getElementById('smoothingAlgoSelect')
    ?.addEventListener('change', (e) => updateSmoothingAlgorithm(e.target.value));

  document.getElementById('adaptivePressureToggle')
    ?.addEventListener('change', (e) => updateAdaptivePressure(e.target.checked));

  // --- Header: back, titolo, compact, impostazioni ---
  document.getElementById('backToLibraryBtn')
    ?.addEventListener('click', returnToLibrary);
  const docTitleInput = document.getElementById('docTitle');
  const commitDocTitle = () => {
    if (!docTitleInput) return;
    const resolved = updateCurrentNotebookTitle(docTitleInput.value);
    if (resolved && docTitleInput.value !== resolved) {
      docTitleInput.value = resolved;
    }
  };
  docTitleInput?.addEventListener('change', commitDocTitle);
  docTitleInput?.addEventListener('blur', commitDocTitle);
  if (docTitleInput) {
    bindSingleLineEnterSubmit({
      input: docTitleInput,
      onSubmit: () => {
        commitDocTitle();
        docTitleInput.blur();
      }
    });
  }
  document.getElementById('compactExitBtn')
    ?.addEventListener('click', toggleCompactMode);
  document.getElementById('openSettingsBtnHeader')
    ?.addEventListener('click', _openEditorSettings);

  // --- Menu Esporta e condividi ---
  document.getElementById('exportPdfFromMenu')
    ?.addEventListener('click', () => { closeToolbarMenu(); exportToPDF(); });
  document.getElementById('exportNotebookFromMenu')
    ?.addEventListener('click', () => exportCurrentNotebookFlow({
      closeMenus: closeAllEditorMenus,
      flushNotebook: _flushCurrentNotebookForAction
    }));
  document.getElementById('sendNotebookFromMenu')
    ?.addEventListener('click', _handleSendCurrentNotebook);

  // --- Popover Gomma: eraser mode + pulisci pagina ---
  document.getElementById('eraserModeSelect')
    ?.addEventListener('change', (e) => {
      updateEraserMode(e.target.value);
    });
  document.getElementById('clearPageBtn')
    ?.addEventListener('click', () => {
      closeAllEditorMenus();
      clearCurrentPage();
    });

  // --- Zoom bar (- / 100% / +) ---
  document.getElementById('zoomOutBtn')
    ?.addEventListener('click', () => zoomByFactor(1 / 1.2));
  document.getElementById('resetZoomBtn')
    ?.addEventListener('click', resetZoom);
  document.getElementById('zoomInBtn')
    ?.addEventListener('click', () => zoomByFactor(1.2));

  // --- Selection menu ---
  const selMenu = document.getElementById('selectionMenu');
  selMenu?.addEventListener('pointerdown', (e) => {
    const styleBtn = document.getElementById('selectionStyleBtn');
    if (isSelectionStylePopoverOpen() && !styleBtn?.contains(e.target)) {
      hideSelectionStylePopover();
    }
    e.stopPropagation();
  });

  const selColor = document.getElementById('selectionColorPicker');
  selColor?.addEventListener('input', (e) => previewSelectionColor(e.target.value));
  selColor?.addEventListener('change', (e) => changeSelectionColor(e.target.value));

  const selWidth = document.getElementById('selectionWidthSlider');
  selWidth?.addEventListener('input', (e) => previewSelectionWidth(e.target.value));
  selWidth?.addEventListener('change', (e) => changeSelectionWidth(e.target.value));

  document.getElementById('selectionFontDecBtn')
    ?.addEventListener('click', () => stepSelectionFontSize(-2));
  document.getElementById('selectionFontIncBtn')
    ?.addEventListener('click', () => stepSelectionFontSize(2));
  document.getElementById('selectionEditTextBtn')
    ?.addEventListener('click', () => {
      const targetBoxId = Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length === 1
        ? state.selectedTextBoxes[0]?.id
        : null;
      if (!targetBoxId) return;
      setTool('text');
      editTextBoxById(targetBoxId);
    });

  const selStyleBtn = document.getElementById('selectionStyleBtn');
  const selStylePopover = document.getElementById('selectionStylePopover');
  registerExternalMenuCloser('selectionStylePopover', hideSelectionStylePopover);

  selStyleBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeAllEditorMenus({ keep: 'selectionStylePopover' });
    toggleSelectionStylePopover();
  });

  selStylePopover?.querySelectorAll('[data-selection-style]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      changeSelectionStyle(btn.dataset.selectionStyle);
      hideSelectionStylePopover();
    });
  });

  document.addEventListener('pointerdown', (e) => {
    if (!isSelectionStylePopoverOpen()) return;
    if (selStylePopover?.contains(e.target) || selStyleBtn?.contains(e.target)) return;
    hideSelectionStylePopover();
  });

  document.getElementById('copySelectionBtn')
    ?.addEventListener('click', () => copySelection());
  document.getElementById('cutSelectionBtn')
    ?.addEventListener('click', () => cutSelection());
  document.getElementById('pasteSelectionBtn')
    ?.addEventListener('click', () => pasteSelection());
  document.getElementById('duplicateSelectionBtn')
    ?.addEventListener('click', () => duplicateSelection());
  document.getElementById('deleteSelectionBtn')
    ?.addEventListener('click', deleteSelectedStrokes);
  document.getElementById('clearSelectionBtn')
    ?.addEventListener('click', () => clearSelection({ dismissPinnedPaste: true }));

  subscribeViewportChanges(() => {
    if (hasLassoSelection() || isPinnedPasteMode()) updateSelectionMenuPosition();
    if (state.selectedTextBoxId && !state.editingTextBoxId) updateTextSelectionMenuPosition();
    repositionEditorPopovers();
  });

  // --- Undo / Redo ---
  document.getElementById('undoBtn')?.addEventListener('click', undo);
  document.getElementById('redoBtn')?.addEventListener('click', redo);

  // --- Sync fullscreen ↔ compact ---
  initCompactFullscreenSync();

  // --- Sincronizza controlli con lo stato corrente ---
  applyEraserModeToUI();
  applySnapTogglesToUI();
  applyEraserLevelToUI();
  initUndoRedoDrag();
}

function applyEraserModeToUI() {
  const sel = document.getElementById('eraserModeSelect');
  if (sel) sel.value = getToolbarSettings().eraserMode;
}

// ============================================================
// UNDO/REDO DRAG — immediato su maniglia o trascinamento,
// con posizionamento adattivo rispetto a sidebar e header.
// ============================================================

const UNDO_REDO_POS_KEY = 'inknote_undo_redo_pos';
const UNDO_REDO_HOLD_FALLBACK_MS = 220;
const UNDO_REDO_MARGIN = 10;

function initUndoRedoDrag() {
  const el = document.getElementById('undoRedoContainer');
  if (!el) return;

  const getSafeBounds = () => {
    const baseRect = getVisualViewportRect();
    const sidebarEl = document.getElementById('pagesSidebar');
    const sidebarOpen = document.body.classList.contains('pages-sidebar-open') &&
      Boolean(sidebarEl && !sidebarEl.classList.contains('hidden'));
    const sidebarPosition = document.body.classList.contains('pages-sidebar-right') ? 'right' : 'left';
    const sidebarWidth = sidebarEl ? sidebarEl.getBoundingClientRect().width : 0;
    const topBarEl = document.getElementById('editorTopBar') || document.getElementById('mainHeader');
    const secToolbarEl = document.getElementById('secondaryToolbar');
    const secToolbarVisible = Boolean(
      secToolbarEl &&
      !document.body.classList.contains('dock-auto-hidden') &&
      !document.body.classList.contains('secondary-toolbar-collapsed') &&
      secToolbarEl.getBoundingClientRect().height > 0
    );
    const isCompactMode = document.body.classList.contains('compact-mode');
    const headerBottom = Math.max(
      topBarEl ? topBarEl.getBoundingClientRect().bottom : 0,
      (!isCompactMode && secToolbarVisible) ? secToolbarEl.getBoundingClientRect().bottom : 0
    );

    return computeSafeHudViewportRect({
      viewportRect: baseRect,
      sidebarOpen,
      sidebarPosition,
      sidebarWidth,
      headerBottom,
      isCompactMode,
      margin: UNDO_REDO_MARGIN
    });
  };

  const clampToViewport = (x, y) => {
    const fallback = getUndoRedoDimensions(getSettings().undoRedoSize);
    const w = el.offsetWidth || fallback.estimatedWidth;
    const h = el.offsetHeight || fallback.estimatedHeight;
    const { viewportRect, minTop } = getSafeBounds();
    return clampBoxToViewportRect({
      x,
      y,
      width: w,
      height: h,
      viewportRect,
      minTop,
      margin: UNDO_REDO_MARGIN
    });
  };

  let hasCustomPos = false;
  let preferredPos = { x: 16, y: 140 };
  try {
    const raw = localStorage.getItem(UNDO_REDO_POS_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
        preferredPos = { x: saved.x, y: saved.y };
        hasCustomPos = true;
      }
    }
  } catch {}

  const applyClampedPreferredPos = () => {
    const { viewportRect, minTop } = getSafeBounds();
    let targetPos = preferredPos;
    if (!hasCustomPos) {
      const activeDock =
        !document.body.classList.contains('dock-auto-hidden') &&
        !document.body.classList.contains('secondary-toolbar-collapsed')
          ? document.getElementById('secondaryToolbar')
          : null;
      const dockRect = activeDock ? activeDock.getBoundingClientRect() : null;
      const dockVisible = Boolean(
        activeDock &&
        dockRect &&
        dockRect.width > 0 &&
        dockRect.height > 0 &&
        getComputedStyle(activeDock).display !== 'none'
      );
      const fallback = getUndoRedoDimensions(getSettings().undoRedoSize);
      targetPos = resolveDefaultUndoRedoPosition({
        viewportRect,
        dockRect,
        dockVisible,
        minTop,
        containerWidth: el.offsetWidth || fallback.estimatedWidth,
        containerHeight: el.offsetHeight || fallback.estimatedHeight,
        margin: UNDO_REDO_MARGIN
      });
    }
    const pos = clampToViewport(targetPos.x, targetPos.y);
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;
  };

  applyClampedPreferredPos();

  subscribeViewportChanges(applyClampedPreferredPos);
  window.addEventListener('inknote:pages-sidebar-changed', applyClampedPreferredPos);
  window.addEventListener('inknote:notebook-opened', () => {
    requestAnimationFrame(applyClampedPreferredPos);
  });
  on('toolbar:menu-changed', () => {
    requestAnimationFrame(applyClampedPreferredPos);
  });
  onSettingsChanged(({ changed }) => {
    if (changed.includes('pagesSidebar') || changed.includes('dockSize') || changed.includes('undoRedoSize')) {
      requestAnimationFrame(applyClampedPreferredPos);
    }
  });

  let pressTimer = null;
  let dragging = false;
  let activePointerId = null;
  let startX = 0, startY = 0;
  let origX = 0, origY = 0;
  let skipNextClick = false;

  const cancelPress = () => {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  };

  const setDraggingVisual = (active) => {
    el.style.cursor = active ? 'grabbing' : '';
    el.querySelectorAll('button').forEach(b => {
      b.style.cursor = active ? 'grabbing' : '';
    });
    el.classList.toggle('undo-redo-dragging', active);
  };

  const beginDragging = () => {
    if (dragging) return;
    cancelPress();
    dragging = true;
    skipNextClick = true;
    setDraggingVisual(true);
    if (navigator.vibrate) {
      try { navigator.vibrate(10); } catch {}
    }
  };

  const onDocumentPointerMove = (e) => {
    if (e.pointerId !== activePointerId) return;

    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    if (!dragging) {
      if (shouldStartUndoRedoDrag({
        distancePx: Math.hypot(dx, dy)
      })) {
        beginDragging();
      } else {
        return;
      }
    }

    const pos = clampToViewport(origX + dx, origY + dy);
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;
  };

  const onDocumentPointerUp = (e) => {
    if (e.pointerId !== activePointerId) return;
    cancelPress();

    if (dragging) {
      dragging = false;
      setDraggingVisual(false);

      try {
        const rect = el.getBoundingClientRect();
        preferredPos = {
          x: Math.round(rect.left),
          y: Math.round(rect.top)
        };
        hasCustomPos = true;
        localStorage.setItem(UNDO_REDO_POS_KEY, JSON.stringify(preferredPos));
      } catch {}

      setTimeout(() => { skipNextClick = false; }, 60);
    }

    detachDocumentListeners();
    activePointerId = null;
  };

  const detachDocumentListeners = () => {
    document.removeEventListener('pointermove', onDocumentPointerMove);
    document.removeEventListener('pointerup', onDocumentPointerUp);
    document.removeEventListener('pointercancel', onDocumentPointerUp);
  };

  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    cancelPress();
    detachDocumentListeners();

    const rect = el.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    origX = rect.left;
    origY = rect.top;
    dragging = false;
    skipNextClick = false;
    activePointerId = e.pointerId;

    document.addEventListener('pointermove', onDocumentPointerMove);
    document.addEventListener('pointerup', onDocumentPointerUp);
    document.addEventListener('pointercancel', onDocumentPointerUp);

    pressTimer = setTimeout(() => {
      pressTimer = null;
      if (activePointerId !== e.pointerId) return;
      beginDragging();
    }, UNDO_REDO_HOLD_FALLBACK_MS);
  });

  el.addEventListener('click', (e) => {
    if (skipNextClick) {
      e.preventDefault();
      e.stopPropagation();
      skipNextClick = false;
    }
  }, true);
}