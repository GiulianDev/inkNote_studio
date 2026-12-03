/**
 * @module features/pages-sidebar/pages-sidebar
 *
 * SIDEBAR PAGINE — thumbnails, riordino via drag (hcg-sortable), eliminazione,
 * scroll nativo touch + drag-scroll con penna (stylus).
 *
 * Ottimizzazioni tablet:
 *   - Nessun `window.dispatchEvent(new Event('resize'))` su open/close
 *     (evita 10 redraw completi del pagePool ad ogni toggle).
 *   - Cache DOM + dirty tracking (`_thumbsNeedFullRebuild`, `_dirtyThumbKeys`):
 *     riaprire la sidebar senza modifiche è istantaneo.
 *   - Disegno progressivo prioritizzato attorno a `activePageIndex`.
 *   - Refresh thumbnail legato a `inknote:page-content-dirty` (niente pointerup globale).
 *
 * @see features/editor/pages.js — deletePage, movePage, scrollToPage
 * @see features/render/render.js — computeStrokeWidth, _buildLineDash
 * @see core/app-settings.js     — pagesSidebar settings
 */

import HcgSortable from 'hcg-sortable';
import 'hcg-sortable/hcg-sortable.css';

import './pages-sidebar.css';
import sidebarHtml from './pages-sidebar.html?raw';

import { state } from '../../shared/core/state.js';
import {
  PAGE_WIDTH, PAGE_HEIGHT, getEffectiveColor, isPaperDark, sliderToBaseSize
} from '../render/canvas-helpers.js';
import { on } from '../../shared/core/events.js';
import { showToast } from '../../shared/ui-components/toast.js';
import { showConfirmDialog } from '../../shared/ui-components/confirm-dialog.js';
import {
  getSettings, updateSettings, onSettingsChanged
} from '../../shared/core/app-settings.js';
import { onToolbarSettingsChanged } from '../toolbar/toolbar-settings.js';
import { computeStrokeWidth, _buildLineDash } from '../render/stroke-renderer.js';
import { buildPaperPatternPrimitives, resolvePaperColors } from '../render/paper-pattern-spec.js';
import { drawTextBoxOnCanvas } from '../render/text-box-render.js';
import { invalidateClampCache } from '../viewport/transform.js';
import {
  deletePage, movePage, addNewPage, scrollToPage
} from '../editor/pages.js';
import {
  resolveSidebarViewportTop,
  evaluateSidebarSwipeStart,
  resolveSidebarSwipeDecision
} from './sidebar-layout.js';

const THUMB_DPR = 2;
const THUMB_CSS_W = 120;
const THUMB_CSS_H = 170;
const THUMB_W = THUMB_CSS_W * THUMB_DPR;
const THUMB_H = THUMB_CSS_H * THUMB_DPR;

const REFRESH_DEBOUNCE_MS = 900;
const REFRESH_DRAW_DEFER_MS = 400;
const PEN_SCROLL_THRESHOLD_PX = 6;
const THUMB_SYNC_INITIAL_COUNT = 8;
const THUMB_BATCH_SIZE = 6;

let _mounted = false;
let _isOpen = false;
/** @type {Map<string|number, HTMLCanvasElement>} pageId -> canvas thumb */
const _thumbCanvases = new Map();
/** @type {HcgSortable|null} */
let _sortableInstance = null;
let _redrawAllRaf = null;
let _suppressClickUntil = 0;

// Dirty tracking per evitare rebuild/redraw inutili all'apertura
let _thumbsNeedFullRebuild = true;
let _thumbsNeedFullRedraw = false;
const _dirtyThumbKeys = new Set();
let _contentRefreshTimer = null;
const _pendingContentKeys = new Set();

// Batch progressivo per disegno thumbnail
let _drawQueue = [];
let _drawBatchRaf = null;
let _drawBatchToken = 0;

// Sync altezza header / dock mobile → top sidebar
let _lastHeaderTopPx = null;
let _syncTopRaf = null;
let _headerResizeObserver = null;
let _dockMutationObserver = null;
let _suppressTabClickUntil = 0;

// ============================================================
// MOUNT + BOOTSTRAP
// ============================================================

export function mountPagesSidebar() {
  if (_mounted || document.getElementById('pagesSidebar')) {
    _mounted = true;
    return;
  }
  document.body.insertAdjacentHTML('beforeend', sidebarHtml);
  _mounted = true;

  const s = getSettings().pagesSidebar;
  _applyPosition(s.position, { notifyResize: false });
  _updateTabTitle();

  _syncSidebarTop();
  window.addEventListener('resize', _scheduleSyncSidebarTop);
  _observeHeaderHeight();

  _bindUI();

  if (s.open) openPagesSidebar({ silent: true });

  onSettingsChanged(({ changed }) => {
    if (changed.includes('pagesSidebar')) {
      const next = getSettings().pagesSidebar;
      _applyPosition(next.position);
      _updateTabTitle();
      if (next.open !== _isOpen) {
        if (next.open) openPagesSidebar({ silent: true });
        else closePagesSidebar({ silent: true });
      }
    }
    if (changed.includes('theme') || changed.includes('theme.effective')) {
      if (_isOpen) _scheduleRedrawAllThumbs();
      else _thumbsNeedFullRedraw = true;
    }
    if (
      changed.includes('dockSize') ||
      changed.includes('mainMenuOrder') ||
      changed.includes('mainMenuHidden')
    ) {
      _scheduleSyncSidebarTop();
    }
  });

  // Colori foglio/pattern/margini o reset toolbar → ridisegna le thumbnail
  onToolbarSettingsChanged(({ changed }) => {
    if (
      changed.includes('paperColor') ||
      changed.includes('patternColor') ||
      changed.includes('showMargins') ||
      changed.includes('reset') ||
      changed.includes('init')
    ) {
      if (_isOpen) _scheduleRedrawAllThumbs();
      else _thumbsNeedFullRedraw = true;
    }
    if (
      changed.includes('compactMode') ||
      changed.includes('reset') ||
      changed.includes('init')
    ) {
      _scheduleSyncSidebarTop();
    }
  });

  // Struttura pagine cambiata (add/delete/clear/pattern) → rebuild completo.
  window.addEventListener('inknote:pages-changed', () => {
    _thumbsNeedFullRebuild = true;
    if (_isOpen) refreshThumbnails();
  });

  // Riordino (drag): aggiorna solo data-index + numeri in place.
  window.addEventListener('inknote:pages-reordered', () => {
    if (_isOpen) _syncThumbsAfterReorder();
    else _thumbsNeedFullRebuild = true;
  });

  window.addEventListener('inknote:notebook-opened', () => {
    _thumbsNeedFullRebuild = true;
    _dirtyThumbKeys.clear();
    _scheduleSyncSidebarTop();
    if (_isOpen) refreshThumbnails();
  });

  window.addEventListener('inknote:notebook-closed', () => {
    _clearThumbnailsDOM();
    _thumbsNeedFullRebuild = true;
    _thumbsNeedFullRedraw = false;
    _dirtyThumbKeys.clear();
  });

  window.addEventListener('inknote:active-page-changed', () => {
    if (_isOpen) _highlightActivePage(true);
  });

  on('history:restore', (detail) => {
    queueMicrotask(() => {
      if (detail?.patternChanged || detail?.paperAppearanceChanged) {
        if (_isOpen) _redrawAllThumbCanvases();
        else _thumbsNeedFullRedraw = true;
        return;
      }
      const targetKey = detail?.pageId || state.pages[state.activePageIndex]?.pageId || state.activePageIndex;
      if (targetKey == null) return;
      if (_isOpen) _updateThumbnail(targetKey);
      else _dirtyThumbKeys.add(targetKey);
    });
  });

  window.addEventListener('inknote:page-content-dirty', (e) => {
    const targetKey = e.detail?.key;
    if (targetKey == null) return;

    if (!_isOpen) {
      _dirtyThumbKeys.add(targetKey);
      return;
    }

    _pendingContentKeys.add(targetKey);
    const flushContent = () => {
      _contentRefreshTimer = null;
      if (!_isOpen) {
        for (const key of _pendingContentKeys) _dirtyThumbKeys.add(key);
        _pendingContentKeys.clear();
        return;
      }
      if (state.isDrawing) {
        _contentRefreshTimer = setTimeout(flushContent, REFRESH_DRAW_DEFER_MS);
        return;
      }
      for (const key of _pendingContentKeys) {
        _updateThumbnail(key);
      }
      _pendingContentKeys.clear();
    };
    if (_contentRefreshTimer) clearTimeout(_contentRefreshTimer);
    _contentRefreshTimer = setTimeout(flushContent, REFRESH_DEBOUNCE_MS);
  });
}

// ============================================================
// OPEN / CLOSE / TOGGLE
// ============================================================

export function togglePagesSidebar() {
  if (_isOpen) closePagesSidebar();
  else openPagesSidebar();
}

export function openPagesSidebar({ silent = false } = {}) {
  const sidebar = document.getElementById('pagesSidebar');
  if (!sidebar || _isOpen) {
    if (!silent) {
      updateSettings(
        { pagesSidebar: { ...getSettings().pagesSidebar, open: true } },
        { persist: true }
      );
    }
    return;
  }

  sidebar.classList.remove('hidden');
  document.body.classList.add('pages-sidebar-open');
  _isOpen = true;
  _updateTabTitle();
  _syncSidebarTop();
  invalidateClampCache();
  window.dispatchEvent(new CustomEvent('inknote:pages-sidebar-changed', {
    detail: { open: true, position: sidebar.dataset.position || 'left' }
  }));

  if (_thumbsNeedFullRebuild) {
    refreshThumbnails();
  } else if (_thumbsNeedFullRedraw) {
    _redrawAllThumbCanvases();
    _highlightActivePage(true);
  } else if (_dirtyThumbKeys.size > 0) {
    for (const key of _dirtyThumbKeys) {
      _updateThumbnail(key);
    }
    _dirtyThumbKeys.clear();
    _highlightActivePage(true);
  } else {
    _highlightActivePage(true);
  }

  if (!silent) {
    updateSettings(
      { pagesSidebar: { ...getSettings().pagesSidebar, open: true } },
      { persist: true }
    );
  }
}

export function closePagesSidebar({ silent = false } = {}) {
  const sidebar = document.getElementById('pagesSidebar');
  if (!sidebar || !_isOpen) {
    if (!silent) {
      updateSettings(
        { pagesSidebar: { ...getSettings().pagesSidebar, open: false } },
        { persist: true }
      );
    }
    return;
  }

  _pausePendingDrawBatch();
  sidebar.classList.add('hidden');
  document.body.classList.remove('pages-sidebar-open');
  _isOpen = false;
  _updateTabTitle();
  invalidateClampCache();
  window.dispatchEvent(new CustomEvent('inknote:pages-sidebar-changed', {
    detail: { open: false, position: sidebar.dataset.position || 'left' }
  }));

  if (!silent) {
    updateSettings(
      { pagesSidebar: { ...getSettings().pagesSidebar, open: false } },
      { persist: true }
    );
  }
}

// ============================================================
// POSIZIONE + ALTEZZA + TITOLO LINGUETTA
// ============================================================

function _applyPosition(position, { notifyResize = true } = {}) {
  const sidebar = document.getElementById('pagesSidebar');
  if (!sidebar) return;
  const pos = position === 'right' ? 'right' : 'left';
  sidebar.dataset.position = pos;

  document.body.classList.toggle('pages-sidebar-left',  pos === 'left');
  document.body.classList.toggle('pages-sidebar-right', pos === 'right');

  if (notifyResize) invalidateClampCache();
  window.dispatchEvent(new CustomEvent('inknote:pages-sidebar-changed', {
    detail: { open: _isOpen, position: pos }
  }));
}

function _updateTabTitle() {
  const tab = document.getElementById('pagesSidebarTab');
  if (!tab) return;
  const label = _isOpen ? 'Nascondi pagine' : 'Mostra pagine';
  tab.title = label;
  tab.setAttribute('aria-label', label);
}

function _syncSidebarTop() {
  const header = document.getElementById('mainHeader');
  const topBar = document.getElementById('editorTopBar') || header;
  const sidebar = document.getElementById('pagesSidebar');
  if (!topBar || !sidebar) return;

  const isCompactMode = document.body.classList.contains('compact-mode');
  const secondaryToolbar = document.getElementById('secondaryToolbar');
  const dockHidden =
    document.body.classList.contains('dock-auto-hidden') ||
    document.body.classList.contains('secondary-toolbar-collapsed') ||
    !secondaryToolbar;
  const dockRect = !dockHidden ? secondaryToolbar.getBoundingClientRect() : null;
  const dockVisible = Boolean(dockRect && dockRect.width > 0 && dockRect.height > 0);
  const sidebarPosition = sidebar.dataset.position === 'right' ? 'right' : 'left';
  const sidebarWidth = sidebar.getBoundingClientRect().width ||
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pages-sidebar-width')) ||
    180;

  const nextTop = resolveSidebarViewportTop({
    headerRect: topBar.getBoundingClientRect(),
    dockRect,
    dockVisible,
    isCompactMode,
    sidebarPosition,
    sidebarWidth,
    viewportWidth: window.innerWidth || document.documentElement.clientWidth || 1024,
    dockGap: isCompactMode ? 8 : 0,
    lastTop: _lastHeaderTopPx
  });
  if (nextTop === null) return;
  _lastHeaderTopPx = nextTop;
  document.documentElement.style.setProperty(
    '--pages-sidebar-header-height', `${nextTop}px`
  );
}

function _scheduleSyncSidebarTop() {
  if (_syncTopRaf !== null) return;
  _syncTopRaf = requestAnimationFrame(() => {
    _syncTopRaf = null;
    _syncSidebarTop();
  });
}

function _observeHeaderHeight() {
  const header = document.getElementById('mainHeader');
  const topBar = document.getElementById('editorTopBar');
  const secondaryToolbar = document.getElementById('secondaryToolbar');
  if (!header && !topBar) return;
  if (typeof ResizeObserver !== 'undefined' && !_headerResizeObserver) {
    _headerResizeObserver = new ResizeObserver(() => {
      _scheduleSyncSidebarTop();
    });
    if (topBar) _headerResizeObserver.observe(topBar);
    if (header) _headerResizeObserver.observe(header);
    if (secondaryToolbar) _headerResizeObserver.observe(secondaryToolbar);
  }
  if (typeof MutationObserver !== 'undefined' && !_dockMutationObserver) {
    _dockMutationObserver = new MutationObserver(() => {
      _scheduleSyncSidebarTop();
    });
    _dockMutationObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class']
    });
    if (secondaryToolbar) {
      _dockMutationObserver.observe(secondaryToolbar, {
        attributes: true,
        attributeFilter: ['class']
      });
    }
  }
  (topBar || header)?.addEventListener('transitionend', (e) => {
    if (e.target !== (topBar || header)) return;
    _scheduleSyncSidebarTop();
  });
  secondaryToolbar?.addEventListener('transitionend', (e) => {
    if (e.target !== secondaryToolbar) return;
    _scheduleSyncSidebarTop();
  });
}

// ============================================================
// BIND UI + SWIPE DA BORDO / LINGUETTA + SCROLL CON PENNA (STYLUS)
// ============================================================

function _setupEdgeSwipe() {
  let swipe = null;

  const clearSwipe = () => {
    swipe = null;
  };

  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    // Non interferire se libreria aperta o se si sta riordinando una miniatura
    const libView = document.getElementById('libraryView');
    if (libView && !libView.classList.contains('hidden')) return;
    if (e.target?.closest?.('.page-thumb-drag-handle')) return;

    const sidebar = document.getElementById('pagesSidebar');
    const tab = document.getElementById('pagesSidebarTab');
    if (!sidebar || !tab) return;

    const startedOnTab = Boolean(e.target?.closest?.('#pagesSidebarTab'));
    const startedInSidebar = Boolean(e.target?.closest?.('#pagesSidebar'));
    const sidebarPosition = sidebar.dataset.position === 'right' ? 'right' : 'left';
    const tabRect = tab.getBoundingClientRect();

    const evalRes = evaluateSidebarSwipeStart({
      clientX: e.clientX,
      clientY: e.clientY,
      viewportWidth: window.innerWidth || document.documentElement.clientWidth || 1024,
      sidebarPosition,
      sidebarOpen: _isOpen,
      pointerType: e.pointerType || 'touch',
      tabRect,
      startedOnTab,
      startedInSidebar
    });

    if (!evalRes.accept) {
      swipe = null;
      return;
    }

    swipe = {
      pointerId: e.pointerId,
      mode: evalRes.mode,
      sidebarPosition,
      startX: e.clientX,
      startY: e.clientY,
      startedOnTab
    };
  }, { capture: true, passive: true });

  window.addEventListener('pointermove', (e) => {
    if (!swipe) return;
    if (e.pointerId !== swipe.pointerId) {
      // Secondo dito (es. pinch) → annulla subito lo swipe sidebar
      clearSwipe();
      return;
    }

    const dx = e.clientX - swipe.startX;
    const dy = e.clientY - swipe.startY;
    const decision = resolveSidebarSwipeDecision({
      mode: swipe.mode,
      dx,
      dy,
      sidebarPosition: swipe.sidebarPosition
    });

    if (!decision) {
      // Se l'utente sta chiaramente scorrendo in verticale, abbandona lo swipe
      if (Math.abs(dy) > 22 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        clearSwipe();
      }
      return;
    }

    const wasOnTab = swipe.startedOnTab;
    clearSwipe();
    if (wasOnTab) _suppressTabClickUntil = performance.now() + 300;
    _suppressClickUntil = performance.now() + 260;

    if (decision === 'open') {
      openPagesSidebar();
    } else {
      closePagesSidebar();
    }

    window.dispatchEvent(new CustomEvent('inknote:sidebar-swipe-committed', {
      detail: { action: decision }
    }));
  }, { capture: true, passive: true });

  window.addEventListener('pointerup', (e) => {
    if (swipe && e.pointerId === swipe.pointerId) clearSwipe();
  }, { capture: true, passive: true });

  window.addEventListener('pointercancel', (e) => {
    if (swipe && e.pointerId === swipe.pointerId) clearSwipe();
  }, { capture: true, passive: true });
}

function _bindUI() {
  document.getElementById('pagesSidebarTab')
    ?.addEventListener('click', (e) => {
      if (performance.now() < _suppressTabClickUntil) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      togglePagesSidebar();
    });

  document.getElementById('pagesSidebarCloseBtn')
    ?.addEventListener('click', () => closePagesSidebar());

  document.getElementById('pagesSidebarAddBtn')
    ?.addEventListener('click', () => {
      addNewPage();
      setTimeout(() => _highlightActivePage(true), 120);
    });

  _setupThumbDelegation();
  _setupPenScroll();
  _setupEdgeSwipe();
}

function _resolveThumbIndex(thumb) {
  if (!thumb) return -1;
  const pageId = thumb.dataset.pageId;
  if (pageId) {
    const byId = state.pages.findIndex(p => p.pageId === pageId);
    if (byId !== -1) return byId;
  }
  const idx = parseInt(thumb.dataset.index, 10);
  return Number.isFinite(idx) ? idx : -1;
}

function _setupThumbDelegation() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  list.addEventListener('click', async (e) => {
    if (performance.now() < _suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (e.target.closest('.page-thumb-drag-handle')) return;

    const delBtn = e.target.closest('.page-thumb-delete');
    const thumb = (delBtn || e.target).closest('.page-thumb');
    const idx = _resolveThumbIndex(thumb);
    if (idx < 0) return;

    if (delBtn) {
      e.stopPropagation();
      if (state.pages.length <= 1) {
        showToast('Non puoi eliminare l\'unica pagina', '⚠️');
        return;
      }

      const confirmed = await showConfirmDialog({
        title: `Eliminare la pagina ${idx + 1}?`,
        message: 'L\'operazione non è reversibile.',
        confirmText: 'Elimina',
        danger: true
      });
      if (!confirmed) return;

      const currentIdx = _resolveThumbIndex(thumb);
      if (currentIdx < 0 || state.pages.length <= 1) return;

      const ok = deletePage(currentIdx);
      if (ok) showToast(`Pagina ${currentIdx + 1} eliminata`, '🗑️');
      return;
    }

    scrollToPage(idx);
  });
}

function _setupPenScroll() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  let penState = null;
  let inertiaRaf = null;
  let inertiaVy = 0;
  let inertiaLastTime = 0;

  const stopInertia = () => {
    if (inertiaRaf !== null) {
      cancelAnimationFrame(inertiaRaf);
      inertiaRaf = null;
    }
    inertiaVy = 0;
  };

  const stepInertia = (now) => {
    inertiaRaf = null;
    if (!inertiaLastTime) inertiaLastTime = now;
    const dt = Math.min(now - inertiaLastTime, 32);
    inertiaLastTime = now;

    const prevTop = list.scrollTop;
    list.scrollTop = prevTop + inertiaVy * dt;
    inertiaVy *= Math.pow(0.995, dt);

    if (Math.abs(inertiaVy) < 0.03 || list.scrollTop === prevTop) {
      stopInertia();
      return;
    }
    inertiaRaf = requestAnimationFrame(stepInertia);
  };

  list.addEventListener('pointerdown', (e) => {
    stopInertia();
    if (e.pointerType !== 'pen') return;
    if (e.target.closest('.page-thumb-drag-handle, .page-thumb-delete')) return;

    penState = {
      id: e.pointerId,
      startY: e.clientY,
      startScrollTop: list.scrollTop,
      lastY: e.clientY,
      lastTime: performance.now(),
      vy: 0,
      dragging: false
    };
  }, { passive: true });

  list.addEventListener('pointermove', (e) => {
    if (!penState || e.pointerId !== penState.id) return;

    const dy = e.clientY - penState.startY;
    if (!penState.dragging) {
      if (Math.abs(dy) < PEN_SCROLL_THRESHOLD_PX) return;
      penState.dragging = true;
      try { list.setPointerCapture(e.pointerId); } catch {}
    }

    const now = performance.now();
    const dt = now - penState.lastTime;
    if (dt > 0) {
      const instVy = -(e.clientY - penState.lastY) / dt;
      penState.vy = penState.vy * 0.5 + instVy * 0.5;
    }
    penState.lastY = e.clientY;
    penState.lastTime = now;

    list.scrollTop = penState.startScrollTop - dy;
    e.preventDefault();
  }, { passive: false });

  const endPen = (e) => {
    if (!penState || e.pointerId !== penState.id) return;
    const wasDragging = penState.dragging;
    const vy = penState.vy;
    const stale = performance.now() - penState.lastTime > 90;
    try {
      if (list.hasPointerCapture && list.hasPointerCapture(e.pointerId)) {
        list.releasePointerCapture(e.pointerId);
      }
    } catch {}
    penState = null;

    if (wasDragging) {
      _suppressClickUntil = performance.now() + 180;
      if (!stale && Math.abs(vy) > 0.12) {
        inertiaVy = vy;
        inertiaLastTime = 0;
        inertiaRaf = requestAnimationFrame(stepInertia);
      }
    }
  };

  list.addEventListener('pointerup', endPen);
  list.addEventListener('pointercancel', endPen);
  list.addEventListener('wheel', stopInertia, { passive: true });
}

// ============================================================
// SORTABLE (hcg-sortable) — riordino con maniglia
// ============================================================

function _setupSortable() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  if (_sortableInstance) {
    try { _sortableInstance.destroy(); } catch {}
    _sortableInstance = null;
  }

  _sortableInstance = new HcgSortable(list, {
    axis: 'y',
    animation: 180,
    handle: '.page-thumb-drag-handle',
    cursor: false,
    dragThreshold: 3,
    scroll: true,
    onUpdate(detail) {
      if (detail.oldIndex === detail.newIndex) return;
      movePage(detail.oldIndex, detail.newIndex);
    },
  });
}

// ============================================================
// RENDER THUMBNAILS (progressivo + prioritizzato)
// ============================================================

function _cancelDrawBatch() {
  _drawBatchToken++;
  if (_drawBatchRaf !== null) {
    cancelAnimationFrame(_drawBatchRaf);
    _drawBatchRaf = null;
  }
  _drawQueue = [];
}

function _pausePendingDrawBatch() {
  _drawBatchToken++;
  if (_drawBatchRaf !== null) {
    cancelAnimationFrame(_drawBatchRaf);
    _drawBatchRaf = null;
  }
  for (const item of _drawQueue) {
    if (item && item.key != null) _dirtyThumbKeys.add(item.key);
  }
  _drawQueue = [];
}

function _startProgressiveDraw() {
  _cancelDrawBatch();
  if (state.pages.length === 0) return;

  const active = Math.max(0, state.activePageIndex || 0);
  const items = state.pages.map((page, i) => {
    const key = page.pageId ?? i;
    const canvas = _thumbCanvases.get(key) || _thumbCanvases.get(i);
    return { page, canvas, key, dist: Math.abs(i - active), idx: i };
  }).filter(item => !!item.canvas);

  // Disegna prima le pagine visibili attorno alla pagina attiva
  items.sort((a, b) => (a.dist - b.dist) || (a.idx - b.idx));

  const immediate = items.slice(0, THUMB_SYNC_INITIAL_COUNT);
  for (const item of immediate) {
    _drawThumbnail(item.page, item.canvas);
  }

  if (items.length <= THUMB_SYNC_INITIAL_COUNT) return;

  const myToken = ++_drawBatchToken;
  _drawQueue = items.slice(THUMB_SYNC_INITIAL_COUNT);

  const pump = () => {
    _drawBatchRaf = null;
    if (!_isOpen || myToken !== _drawBatchToken) return;

    const batch = _drawQueue.splice(0, THUMB_BATCH_SIZE);
    for (const item of batch) {
      _drawThumbnail(item.page, item.canvas);
    }
    if (_drawQueue.length > 0) {
      _drawBatchRaf = requestAnimationFrame(pump);
    }
  };

  _drawBatchRaf = requestAnimationFrame(pump);
}

function _clearThumbnailsDOM() {
  _cancelDrawBatch();
  if (_contentRefreshTimer) {
    clearTimeout(_contentRefreshTimer);
    _contentRefreshTimer = null;
  }
  _pendingContentKeys.clear();
  if (_sortableInstance) {
    try { _sortableInstance.destroy(); } catch {}
    _sortableInstance = null;
  }
  _thumbCanvases.clear();
  const list = document.getElementById('pagesThumbnailsList');
  if (list) list.innerHTML = '';
}

export function refreshThumbnails() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  _clearThumbnailsDOM();
  _thumbsNeedFullRebuild = false;
  _thumbsNeedFullRedraw = false;
  _dirtyThumbKeys.clear();

  const frag = document.createDocumentFragment();
  state.pages.forEach((page, i) => {
    const thumb = _buildThumbElement(page, i);
    frag.appendChild(thumb);
    const canvas = thumb.querySelector('.page-thumb-canvas');
    const key = page.pageId ?? i;
    _thumbCanvases.set(key, canvas);
  });
  list.appendChild(frag);

  _setupSortable();
  _highlightActivePage(true);
  _startProgressiveDraw();
}

function _syncThumbsAfterReorder() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  const thumbs = [...list.querySelectorAll('.page-thumb')];
  let outOfSync = thumbs.length !== state.pages.length;

  _thumbCanvases.clear();
  thumbs.forEach((el, i) => {
    el.dataset.index = String(i);
    const num = el.querySelector('.page-thumb-number');
    if (num) num.textContent = String(i + 1);

    const pageId = el.dataset.pageId;
    const expectedId = state.pages[i]?.pageId;
    if (expectedId && pageId !== expectedId) {
      outOfSync = true;
    }

    const canvas = el.querySelector('.page-thumb-canvas');
    if (canvas) _thumbCanvases.set(pageId || i, canvas);
  });

  if (outOfSync) {
    requestAnimationFrame(() => {
      if (_isOpen) refreshThumbnails();
    });
    return;
  }

  _highlightActivePage(true);
}

function _buildThumbElement(pageData, index) {
  const div = document.createElement('div');
  div.className = 'page-thumb';
  div.dataset.index = String(index);
  if (pageData && pageData.pageId) {
    div.dataset.pageId = pageData.pageId;
  }

  const handle = document.createElement('div');
  handle.className = 'page-thumb-drag-handle';
  handle.title = 'Trascina per riordinare';
  handle.innerHTML = `
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/>
      <circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/>
      <circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/>
    </svg>`;
  div.appendChild(handle);

  const preview = document.createElement('div');
  preview.className = 'page-thumb-preview';
  const canvas = document.createElement('canvas');
  canvas.className = 'page-thumb-canvas';
  canvas.width = THUMB_W;
  canvas.height = THUMB_H;
  preview.appendChild(canvas);

  const footer = document.createElement('div');
  footer.className = 'page-thumb-footer';
  const num = document.createElement('span');
  num.className = 'page-thumb-number';
  num.textContent = String(index + 1);
  footer.appendChild(num);

  const del = document.createElement('button');
  del.className = 'page-thumb-delete';
  del.title = 'Elimina pagina';
  del.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
         stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
      <line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>
    </svg>`;

  div.appendChild(preview);
  div.appendChild(footer);
  div.appendChild(del);
  return div;
}

function _updateThumbnail(pageKey) {
  let page = null;
  let canvas = null;

  if (typeof pageKey === 'string') {
    page = state.pages.find(p => p.pageId === pageKey) || null;
    canvas = _thumbCanvases.get(pageKey) || null;
  } else if (typeof pageKey === 'number') {
    page = state.pages[pageKey] || null;
    const key = page ? (page.pageId ?? pageKey) : pageKey;
    canvas = _thumbCanvases.get(key) || _thumbCanvases.get(pageKey) || null;
  }

  if (!page || !canvas) return;
  _drawThumbnail(page, canvas);
}

function _scheduleRedrawAllThumbs() {
  if (_redrawAllRaf !== null) return;
  _redrawAllRaf = requestAnimationFrame(() => {
    _redrawAllRaf = null;
    if (_isOpen) _redrawAllThumbCanvases();
  });
}

function _redrawAllThumbCanvases() {
  _thumbsNeedFullRedraw = false;
  _dirtyThumbKeys.clear();
  _startProgressiveDraw();
}

function _drawThumbnail(pageData, canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const cssW = THUMB_W / THUMB_DPR;
  const cssH = THUMB_H / THUMB_DPR;

  const hasActiveMask = pageData.index === state.activePageIndex && (
    state.scribbleMode ||
    state.editingTextBoxId ||
    state._draggingTextBoxId ||
    (state.selectedStrokes && state.selectedStrokes.length > 0) ||
    (Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0)
  );
  if (pageData.canvas && pageData.canvas.width > 0 && pageData.canvas.height > 0 && !hasActiveMask) {
    ctx.setTransform(THUMB_DPR, 0, 0, THUMB_DPR, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.drawImage(pageData.canvas, 0, 0, cssW, cssH);
    return;
  }

  const isDark = !!state.isDarkMode;
  const inkDark = isPaperDark(isDark, state.paperColor);
  const scaleX = cssW / PAGE_WIDTH;
  const scaleY = cssH / PAGE_HEIGHT;
  const scale = scaleX;

  ctx.setTransform(THUMB_DPR, 0, 0, THUMB_DPR, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  ctx.save();
  ctx.scale(scaleX, scaleY);

  // 1. Sfondo carta, pattern e margini interni (allineati a paper-background.js)
  const { bgFill, lineColor, dotColor, marginColor } = resolvePaperColors({
    isDark,
    paperColor: state.paperColor,
    patternColor: state.patternColor
  });

  ctx.fillStyle = bgFill;
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);

  const spec = buildPaperPatternPrimitives(state.bgPattern || 'ruled', PAGE_WIDTH, PAGE_HEIGHT, {
    includePattern: true,
    showMargins: state.showMargins !== false
  });
  if (spec.lines.length > 0) {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = Math.max(spec.lineWidth || 1, 0.55 / scale);
    ctx.beginPath();
    for (let i = 0; i < spec.lines.length; i++) {
      const ln = spec.lines[i];
      ctx.moveTo(ln.x1, ln.y1);
      ctx.lineTo(ln.x2, ln.y2);
    }
    ctx.stroke();
  }
  if (spec.dots.length > 0) {
    ctx.fillStyle = dotColor;
    const r = Math.max(spec.dotRadius || 1.2, 0.48 / scale);
    ctx.beginPath();
    for (let i = 0; i < spec.dots.length; i++) {
      const dt = spec.dots[i];
      ctx.moveTo(dt.x + r, dt.y);
      ctx.arc(dt.x, dt.y, r, 0, Math.PI * 2);
    }
    ctx.fill();
  }
  if (spec.marginLines.length > 0) {
    ctx.strokeStyle = marginColor;
    ctx.lineWidth = Math.max(spec.marginLineWidth || 0.9, 0.5 / scale);
    ctx.beginPath();
    for (let i = 0; i < spec.marginLines.length; i++) {
      const ln = spec.marginLines[i];
      ctx.moveTo(ln.x1, ln.y1);
      ctx.lineTo(ln.x2, ln.y2);
    }
    ctx.stroke();
  }

  // 2. Tratti (strokes)
  if (pageData.strokes && pageData.strokes.length > 0) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const stroke of pageData.strokes) {
      if (!stroke || !stroke.points || stroke.points.length === 0) continue;

      const tool = stroke.tool || 'pen';
      const baseOpacity = stroke.opacity != null ? stroke.opacity : 1.0;
      const baseSize = sliderToBaseSize(stroke.size);

      let color;
      let alpha = baseOpacity;
      let gco = 'source-over';
      let lineWidth;

      if (tool === 'highlighter') {
        color = stroke.color || '#FFEB3B';
        gco = inkDark ? 'screen' : 'multiply';
        lineWidth = Math.max(1.2 / scale, baseSize * 4.0);
      } else {
        color = getEffectiveColor(stroke.color || '#000000', inkDark);
        if (tool === 'pencil') alpha *= 0.55;
        const realW = computeStrokeWidth(tool, stroke.size, 0.5, 0, 0, 1.0, baseSize);
        lineWidth = Math.max(0.55 / scale, realW);
      }

      ctx.save();
      ctx.globalCompositeOperation = gco;
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = lineWidth;

      if (tool !== 'highlighter') {
        const lineDash = _buildLineDash(stroke.style, Math.max(baseSize, lineWidth * 0.8));
        if (lineDash) {
          ctx.setLineDash(lineDash);
          ctx.lineDashOffset = 0;
        }
      }

      const pts = stroke.points;
      if (pts.length === 1) {
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(pts[0].x, pts[0].y, lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  if (Array.isArray(pageData.textBoxes) && pageData.textBoxes.length > 0) {
    for (const tb of pageData.textBoxes) {
      if (tb) drawTextBoxOnCanvas(ctx, tb, inkDark);
    }
  }

  ctx.restore();
}

// ============================================================
// HIGHLIGHT + SCROLL TO ACTIVE
// ============================================================

function _highlightActivePage(scrollIntoView) {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;
  const activeIndex = state.activePageIndex;
  const activePageId = state.pages[activeIndex]?.pageId;

  let activeEl = null;
  list.querySelectorAll('.page-thumb').forEach((el) => {
    const isMatch = activePageId
      ? el.dataset.pageId === activePageId
      : parseInt(el.dataset.index, 10) === activeIndex;
    el.classList.toggle('active', isMatch);
    if (isMatch) activeEl = el;
  });

  if (scrollIntoView && activeEl) {
    activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}