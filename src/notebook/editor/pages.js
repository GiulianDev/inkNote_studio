/**
 * @module features/editor/pages
 *
 * PAGINE — creazione wrapper DOM, gestione canvas via pool, pagina attiva,
 * eliminazione/riordino/scroll con identità immutabile `pageId`.
 *
 * @see features/editor/page-pool.js
 * @see features/persistence/session.js
 * @see features/pages-sidebar/pages-sidebar.js
 */

import { state, viewport } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../render/canvas-helpers.js';
import { emit, on } from '../../shared/core/events.js';
import { generatePageId } from '../../shared/core/helpers.js';
import { showConfirmDialog } from '../../shared/ui-components/confirm-dialog.js';
import { redrawPageCanvas } from '../render/render.js';
import { clearOverlay } from '../render/canvas-overlay.js';
import { invalidateDelegatedInkPresenter } from '../render/delegated-ink.js';
import { attachPointerListeners } from '../tools/dispatcher.js';
import { pushHistory, syncHistoryToPage, dropPageHistory } from '../history/history.js';
import { shouldClearSelectionOnRestore } from '../history/history-helpers.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import {
  markPageDirty, markPageDeleted, markOrderDirty
} from '../../shared/persistence/session.js';
import {
  clearSelection,
  hasLassoSelection,
  getSelectionPage,
  hidePasteContextMenu
} from '../tools/selection/lazo.js';
import {
  commitActiveTextBox, resetTextToolState
} from '../tools/text.js';
import { finalizePendingShape } from '../tools/shapes/shapes.js';
import { normalizeTextBoxes } from '../tools/text-helpers.js';
import {
  applyTransform, applyPinchTransform, clampViewport, invalidateClampCache
} from '../viewport/transform.js';
import { computeDockTopClearance } from './hud-layout.js';
import { pagePool } from './page-pool.js';
import { unpackStrokes } from '../../shared/persistence/serialization.js';
import { attachLazyStrokes } from '../../shared/persistence/lazy-strokes.js';

let _resolutionRefreshTimer = null;
let _viewportResizeObserver = null;
let _lastVpW = 0;
let _lastVpH = 0;
let _programmaticScrollUntil = 0;

// ============================================================
// CREAZIONE PAGINA
// ============================================================

export function createNewPageDOM(
  pageIndex,
  initialStrokes = [],
  pageId = null,
  initialTextBoxes = [],
  opts = {}
) {
  const container = opts.parent || document.getElementById('canvasContainer');
  const pid = (typeof pageId === 'string' && pageId) ? pageId : generatePageId();

  const pageWrapper = document.createElement('div');
  pageWrapper.className = 'page-wrapper';
  pageWrapper.dataset.index = String(pageIndex);
  pageWrapper.dataset.pageId = pid;

  container.appendChild(pageWrapper);

  const textBoxes = normalizeTextBoxes(initialTextBoxes);

  const pageData = {
    pageId: pid,
    index: pageIndex,
    wrapper: pageWrapper,
    canvas: null,
    ctx: null,
    overlayCanvas: null,
    overlayCtx: null,
    textBoxes,
    dpr: 0,
    overlayDpr: 0
  };

  attachLazyStrokes(pageData, initialStrokes, unpackStrokes, {
    alreadyUnpacked: !!opts.alreadyUnpacked
  });

  state.pages.push(pageData);
  attachPointerListeners(pageData);
  return pageData;
}

export function addNewPage() {
  if (hasLassoSelection()) clearSelection();
  if (state.editingTextBoxId || state.selectedTextBoxId) commitActiveTextBox({ deselect: true });
  const newIndex = state.pages.length;
  const newPage = createNewPageDOM(newIndex, []);
  state.activePageIndex = newIndex;

  markPageDirty(newPage.pageId);
  markOrderDirty();

  emit('editor:page-count-changed');
  scheduleSave({ markDirty: false, immediate: true });
  syncHistoryToPage();
  scheduleResolutionRefresh();
  invalidateClampCache();

  _programmaticScrollUntil = performance.now() + 420;
  if (_activePageCheckTimer !== null) {
    clearTimeout(_activePageCheckTimer);
    _activePageCheckTimer = null;
  }

  requestAnimationFrame(() => {
    const vp = document.getElementById('viewport');
    const pageTop = newPage.wrapper.offsetTop;
    if (vp) {
      const pageLeft = newPage.wrapper.offsetLeft;
      const pageW = newPage.wrapper.offsetWidth || PAGE_WIDTH;
      viewport.x = vp.clientWidth / 2 - (pageLeft + pageW / 2) * viewport.scale;
    }
    viewport.y = -pageTop * viewport.scale + getViewportDockClearance();
    const c = clampViewport(viewport.x, viewport.y);
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform(true);
  });

  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index: newIndex, pageId: newPage.pageId }
  }));
}

// ============================================================
// VIEWPORT (centratura, zoom, resize observer)
// ============================================================

export function getViewportDockClearance() {
  const vp = document.getElementById('viewport');
  if (!vp) return 80;
  const vpRect = vp.getBoundingClientRect();
  const secToolbar = document.getElementById('secondaryToolbar');
  const dockHidden =
    document.body.classList.contains('dock-auto-hidden') ||
    document.body.classList.contains('secondary-toolbar-collapsed') ||
    !secToolbar;
  const dockRect = !dockHidden ? secToolbar.getBoundingClientRect() : null;
  const dockVisible = Boolean(dockRect && dockRect.height > 0 && dockRect.width > 0);
  return computeDockTopClearance({
    viewportTop: vpRect.top,
    dockBottom: dockRect ? dockRect.bottom : 0,
    dockVisible,
    minMargin: 24,
    dockGap: 16
  });
}

export function centerViewport() {
  const vp = document.getElementById('viewport');
  if (!vp) return;
  const firstPage = state.pages[0];
  if (firstPage && firstPage.wrapper) {
    const pageLeft = firstPage.wrapper.offsetLeft;
    const pageW = firstPage.wrapper.offsetWidth || PAGE_WIDTH;
    viewport.x = vp.clientWidth / 2 - (pageLeft + pageW / 2) * viewport.scale;
  } else {
    viewport.x = (vp.clientWidth - PAGE_WIDTH) / 2;
  }
  viewport.y = getViewportDockClearance();
  const c = clampViewport(viewport.x, viewport.y);
  viewport.x = c.x;
  viewport.y = c.y;
  applyTransform();
}

export function zoomByFactor(factor) {
  const newScale = Math.min(
    Math.max(viewport.scale * factor, viewport.minScale),
    viewport.maxScale
  );
  if (newScale === viewport.scale) return;
  const vp = document.getElementById('viewport');
  const rect = vp ? vp.getBoundingClientRect() : null;
  const center = rect
    ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  applyPinchTransform(
    center,
    { x: viewport.x, y: viewport.y, scale: viewport.scale },
    center,
    newScale
  );
  scheduleResolutionRefresh();
}

export function resetZoom() {
  const vp = document.getElementById('viewport');
  if (vp) {
    const rect = vp.getBoundingClientRect();
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    applyPinchTransform(
      center,
      { x: viewport.x, y: viewport.y, scale: viewport.scale },
      center,
      1.0
    );
  } else {
    viewport.scale = 1.0;
    const c = clampViewport(viewport.x, viewport.y);
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform();
  }
  scheduleResolutionRefresh();
}

export function installViewportResizeObserver() {
  if (_viewportResizeObserver) return;
  const vp = document.getElementById('viewport');
  if (!vp) return;

  _lastVpW = vp.clientWidth;
  _lastVpH = vp.clientHeight;

  _viewportResizeObserver = new ResizeObserver(() => {
    const newW = vp.clientWidth;
    const newH = vp.clientHeight;
    if (newW === _lastVpW && newH === _lastVpH) return;

    const canvasCX = (_lastVpW / 2 - viewport.x) / viewport.scale;
    const canvasCY = (_lastVpH / 2 - viewport.y) / viewport.scale;

    viewport.x = newW / 2 - canvasCX * viewport.scale;
    viewport.y = newH / 2 - canvasCY * viewport.scale;

    _lastVpW = newW;
    _lastVpH = newH;

    invalidateClampCache();
    const c = clampViewport(viewport.x, viewport.y);
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform();
    const s = viewport.scale || 1;
    if (s > 1.35 || s < 0.85) {
      scheduleResolutionRefresh();
    }
  });

  _viewportResizeObserver.observe(vp);
}

// ============================================================
// PAGINA ATTIVA (basata sul viewport)
// ============================================================

const ACTIVE_PAGE_SCAN_RADIUS = 3;

export function getMostCenteredPage() {
  if (state.pages.length === 0) return null;
  const vp = document.getElementById('viewport');
  if (!vp) return state.pages[0];
  const vpRect = vp.getBoundingClientRect();
  const vpCenterX = vpRect.left + vpRect.width / 2;
  const vpCenterY = vpRect.top + vpRect.height / 2;

  const tryRange = (start, end) => {
    let bestPage = null;
    let bestVisibleArea = 0;
    let bestDist = Infinity;
    for (let i = start; i < end; i++) {
      const page = state.pages[i];
      if (!page) continue;
      const rect = page.wrapper.getBoundingClientRect();
      const visibleW = Math.max(0, Math.min(rect.right, vpRect.right) - Math.max(rect.left, vpRect.left));
      const visibleH = Math.max(0, Math.min(rect.bottom, vpRect.bottom) - Math.max(rect.top, vpRect.top));
      const visibleArea = visibleW * visibleH;
      if (visibleArea <= 0) continue;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dist = Math.hypot(cx - vpCenterX, cy - vpCenterY);
      if (visibleArea > bestVisibleArea || (visibleArea === bestVisibleArea && dist < bestDist)) {
        bestVisibleArea = visibleArea;
        bestDist = dist;
        bestPage = page;
      }
    }
    return bestPage;
  };

  const start = Math.max(0, state.activePageIndex - ACTIVE_PAGE_SCAN_RADIUS);
  const end = Math.min(state.pages.length, state.activePageIndex + ACTIVE_PAGE_SCAN_RADIUS + 1);
  const ranged = tryRange(start, end);
  if (ranged) return ranged;

  return tryRange(0, state.pages.length);
}

let _activePageCheckTimer = null;
const ACTIVE_PAGE_CHECK_INTERVAL = 45;

function _syncActivePageFromViewport() {
  if (performance.now() < _programmaticScrollUntil) return;
  const page = getMostCenteredPage();
  if (!page || page.index === state.activePageIndex) return;
  if (state.pendingShape) {
    finalizePendingShape();
  }
  if (hasLassoSelection()) {
    clearSelection();
  }
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }
  hidePasteContextMenu();
  state.activePageIndex = page.index;
  emit('editor:page-count-changed');
  syncHistoryToPage();
  pagePool.updateAround(state.activePageIndex);
  scheduleSave({ markDirty: false, silent: true });

  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index: page.index, pageId: page.pageId }
  }));
}

export function updateActivePageFromViewport({ immediate = false } = {}) {
  if (performance.now() < _programmaticScrollUntil) return;
  if (immediate) {
    if (_activePageCheckTimer !== null) {
      clearTimeout(_activePageCheckTimer);
      _activePageCheckTimer = null;
    }
    _syncActivePageFromViewport();
    return;
  }
  if (_activePageCheckTimer !== null) return;
  _activePageCheckTimer = setTimeout(() => {
    _activePageCheckTimer = null;
    _syncActivePageFromViewport();
  }, ACTIVE_PAGE_CHECK_INTERVAL);
}

// ============================================================
// POOL — delega
// ============================================================

export function cancelPendingPageTimers() {
  if (_activePageCheckTimer !== null) {
    clearTimeout(_activePageCheckTimer);
    _activePageCheckTimer = null;
  }
  if (_resolutionRefreshTimer !== null) {
    clearTimeout(_resolutionRefreshTimer);
    _resolutionRefreshTimer = null;
  }
  _programmaticScrollUntil = 0;
}

export function refreshCanvasResolution(force = false) {
  pagePool.updateAround(state.activePageIndex, force);
}

export function scheduleResolutionRefresh() {
  if (_resolutionRefreshTimer) clearTimeout(_resolutionRefreshTimer);
  const delay = (viewport.scale || 1) < 0.85 ? 140 : 200;
  _resolutionRefreshTimer = setTimeout(() => {
    _resolutionRefreshTimer = null;
    refreshCanvasResolution(true);
  }, delay);
}

// ============================================================
// AZIONI PAGINA
// ============================================================

export function changeBackgroundPattern(pattern) {
  state.bgPattern = pattern;
  scheduleSave({ markDirty: false });
  state.pages.forEach(p => {
    if (p.canvas) redrawPageCanvas(p);
  });
  pushHistory();

  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
}

export async function clearCurrentPage() {
  const initialPage = state.pages[state.activePageIndex];
  const initialHasContent = initialPage &&
    (initialPage.strokes.length > 0 || (initialPage.textBoxes && initialPage.textBoxes.length > 0));
  if (!initialHasContent) return;

  const targetPageId = initialPage.pageId;
  const confirmed = await showConfirmDialog({
    title: 'Pulisci pagina',
    message: 'Vuoi davvero cancellare tutti i tratti e i testi di questa pagina? L\'operazione è reversibile con Annulla (Ctrl+Z).',
    confirmText: 'Pulisci',
    cancelText: 'Annulla',
    danger: true
  });
  if (!confirmed) return;

  const page = state.pages.find(p => p.pageId === targetPageId);
  const pageHasContent = page &&
    (page.strokes.length > 0 || (page.textBoxes && page.textBoxes.length > 0));
  if (!pageHasContent) return;

  const isActive = page.index === state.activePageIndex;
  if (isActive) {
    if (state.pendingShape) state.pendingShape = null;
    if (hasLassoSelection()) clearSelection();
    resetTextToolState();
  }
  page.strokes = [];
  page.textBoxes = [];
  if (page.canvas) redrawPageCanvas(page);
  markPageDirty(page.pageId);
  scheduleSave({ markDirty: false });
  if (isActive) pushHistory();

  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
}

// ============================================================
// ELIMINA / RIORDINA / SCROLL-TO-PAGE
// ============================================================

export function deletePage(index) {
  if (state.pages.length <= 1) return false;
  if (index < 0 || index >= state.pages.length) return false;

  const page = state.pages[index];
  if (!page) return false;

  if (state.activePageIndex === index) {
    state.pendingShape = null;
    if (hasLassoSelection()) clearSelection();
    resetTextToolState();
  } else if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }

  pagePool.reset();

  invalidateDelegatedInkPresenter(page);
  page.wrapper.remove();
  state.pages.splice(index, 1);

  state.pages.forEach((p, i) => {
    p.index = i;
    p.wrapper.dataset.index = String(i);
  });

  if (state.activePageIndex >= state.pages.length) {
    state.activePageIndex = state.pages.length - 1;
  } else if (state.activePageIndex > index) {
    state.activePageIndex--;
  }

  markPageDeleted(page.pageId);
  markOrderDirty();

  invalidateClampCache();
  const c = clampViewport(viewport.x, viewport.y);
  if (c.x !== viewport.x || c.y !== viewport.y) {
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform(false);
  }

  emit('editor:page-count-changed');
  pagePool.updateAround(state.activePageIndex);
  dropPageHistory(page.pageId);
  syncHistoryToPage();
  scheduleSave({ markDirty: false, immediate: true });

  const activePage = state.pages[state.activePageIndex];
  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index: state.activePageIndex, pageId: activePage?.pageId }
  }));

  return true;
}

export function movePage(from, to) {
  if (from === to) return false;
  if (from < 0 || from >= state.pages.length) return false;
  if (to < 0 || to >= state.pages.length) return false;

  if (state.pendingShape) finalizePendingShape();
  if (hasLassoSelection()) clearSelection();
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }
  hidePasteContextMenu();

  const container = document.getElementById('canvasContainer');

  pagePool.reset();

  const [moved] = state.pages.splice(from, 1);
  state.pages.splice(to, 0, moved);

  state.pages.forEach((p, i) => {
    p.index = i;
    p.wrapper.dataset.index = String(i);
    container.appendChild(p.wrapper);
  });

  if (state.activePageIndex === from) {
    state.activePageIndex = to;
  } else if (from < state.activePageIndex && to >= state.activePageIndex) {
    state.activePageIndex--;
  } else if (from > state.activePageIndex && to <= state.activePageIndex) {
    state.activePageIndex++;
  }

  markOrderDirty();

  emit('editor:page-count-changed');
  pagePool.updateAround(state.activePageIndex);
  invalidateClampCache();
  syncHistoryToPage();
  scheduleSave({ markDirty: false, immediate: true });

  const activePage = state.pages[state.activePageIndex];
  window.dispatchEvent(new CustomEvent('inknote:pages-reordered'));
  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index: state.activePageIndex, pageId: activePage?.pageId }
  }));

  return true;
}

/**
 * Porta la pagina `index` centrata nel viewport e la rende attiva.
 * @param {number} index
 */
export function scrollToPage(index) {
  const page = state.pages[index];
  if (!page) return;
  const vp = document.getElementById('viewport');
  if (!vp) return;

  // Evita che updateActivePageFromViewport() sovrascriva activePageIndex
  // durante i 300ms della transizione CSS di applyTransform(true).
  _programmaticScrollUntil = performance.now() + 420;
  if (_activePageCheckTimer !== null) {
    clearTimeout(_activePageCheckTimer);
    _activePageCheckTimer = null;
  }

  const scale = viewport.scale || 1;
  const pageLeft = page.wrapper.offsetLeft;
  const pageTop = page.wrapper.offsetTop;
  const pageW = page.wrapper.offsetWidth || PAGE_WIDTH;
  const pageH = page.wrapper.offsetHeight || PAGE_HEIGHT;

  // Centra orizzontalmente tenendo conto di zoom e padding di #canvasContainer
  const targetX = vp.clientWidth / 2 - (pageLeft + pageW / 2) * scale;

  const dockClearance = getViewportDockClearance();
  const scaledH = pageH * scale;
  const targetY = scaledH <= (vp.clientHeight - dockClearance)
    ? dockClearance + (vp.clientHeight - dockClearance - scaledH) / 2 - pageTop * scale
    : -pageTop * scale + dockClearance;

  viewport.x = targetX;
  viewport.y = targetY;
  const c = clampViewport(viewport.x, viewport.y);
  viewport.x = c.x;
  viewport.y = c.y;

  const pageChanged = state.activePageIndex !== index;
  if (pageChanged) {
    if (state.pendingShape) finalizePendingShape();
    if (hasLassoSelection()) clearSelection();
    if (state.editingTextBoxId || state.selectedTextBoxId) commitActiveTextBox({ deselect: true });
  }

  state.activePageIndex = index;
  emit('editor:page-count-changed');
  if (pageChanged) syncHistoryToPage();
  applyTransform(true);
  pagePool.updateAround(index);
  scheduleSave({ markDirty: false, silent: true });

  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index, pageId: page.pageId }
  }));
}

// ============================================================
// RESTORE DA HISTORY
// ============================================================

function restorePageFromSnapshot(snap) {
  if (!snap) return;
  let page = snap.pageId
    ? state.pages.find(p => p.pageId === snap.pageId)
    : null;
  if (!page && typeof snap.pageIndex === 'number') {
    page = state.pages[snap.pageIndex] || null;
  }
  if (!page) return;

  const selPage = getSelectionPage();
  if (shouldClearSelectionOnRestore({
    hasSelection: hasLassoSelection(),
    hasLassoPath: Array.isArray(state.lassoPath) && state.lassoPath.length > 0,
    selectionPageId: selPage?.pageId || null,
    targetPageId: page.pageId || null,
    targetPageIndex: page.index,
    activePageIndex: state.activePageIndex
  })) {
    clearSelection();
  }
  const activeTextId = state.editingTextBoxId || state.selectedTextBoxId;
  if (activeTextId) {
    const belongsToPage = Array.isArray(page.textBoxes) && page.textBoxes.some(tb => tb && tb.id === activeTextId);
    if (belongsToPage || page.index === state.activePageIndex) {
      resetTextToolState();
    }
  }
  hidePasteContextMenu();

  page.strokes = unpackStrokes(snap.strokes || []);
  page.textBoxes = normalizeTextBoxes(snap.textBoxes || []);
  markPageDirty(page.pageId);

  if (snap.patternChanged || snap.paperAppearanceChanged) {
    state.pages.forEach(p => {
      if (p.canvas) redrawPageCanvas(p);
    });
    window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
  } else if (page.canvas) {
    redrawPageCanvas(page);
  }
  if (page.overlayCanvas) {
    clearOverlay(page);
  }

  emit('editor:page-count-changed');
  invalidateClampCache();
  refreshCanvasResolution(false);
}

on('history:restore', restorePageFromSnapshot);

on('settings:changed', ({ changed } = {}) => {
  if (!Array.isArray(changed) || !changed.includes('horizontalScrollLock')) return;
  if (state.pages.length === 0) return;
  invalidateClampCache();
  const c = clampViewport(viewport.x, viewport.y);
  if (c.x !== viewport.x || c.y !== viewport.y) {
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform(true);
    scheduleResolutionRefresh();
  }
});