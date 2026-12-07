/**
 * @module features/tools/dispatcher
 *
 * POINTER EVENT DISPATCHER — cuore dell'input.
 *
 * Listener sul WRAPPER (non sul canvas) perché il canvas può essere
 * assente finché il pool non assegna uno slot alla pagina.
 *
 * @see core/types.js
 * @see tools/tool-shared.js
 * @see tools/ink.js, tools/eraser.js, tools/lazo.js
 */

import { state, viewport } from '../../shared/core/state.js';
import { getDeviceProfile, getPenCapabilities, recordPenCapabilityEvent } from '../platform/profiles/index.js';
import { emit } from '../../shared/core/events.js';
import {
  getCanvasCoords, invalidateStrokeRect, resetPointPool,
  isPenEraser, resetLastValidPenPressure
} from './pointer-utils.js';
import {
  pushPointsToBatch, forceFlushNow, cancelFlush, clearLineHoldTimer
} from './tool-shared.js';
import { shouldUseRawPointerUpdate } from './raw-pointer-helpers.js';
import {
  classifyPointerCancelAction,
  shouldSuppressPasteContextMenu
} from './pointer-cancel-helpers.js';
import {
  updateEraserCursor, hideEraserCursor, shouldShowEraserCursor,
  beginEraserStroke, moveEraserStroke, flushEraserFrame,
  cancelEraserFrame, consumeEraserModified
} from './eraser.js';
import {
  updatePenCursor, hidePenCursor, shouldShowPenCursor, syncBodyInkCursorClass
} from './pen-cursor.js';
import { clearPredictions } from '../render/prediction.js';
import { flushHistory, pushHistory, syncHistoryToPage } from '../history/history.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import { finalizePendingShape } from './shapes/shapes.js';
import { resetScribbleState } from './scribble.js';
import {
  clearSelection, applyResizeSelection, endResizeSelection,
  beginLasso, moveLasso, endLasso, flushLassoFrame,
  moveSelectionDrag, endSelectionDrag,
  resetSelectionDragState, updateCursorForSelection,
  hasLassoSelection, hasLassoClipboard, canStartLassoDragOnTouch,
  isSelectionStylePopoverOpen, hideSelectionStylePopover,
  showPasteContextMenu, hidePasteContextMenu, isPasteContextMenuOpen
} from './selection/lazo.js';
import { redrawPageCanvas } from '../render/render.js';
import { clearOverlay } from '../render/canvas-overlay.js';
import { beginInkStroke, moveInkStroke, endInkStroke } from './ink.js';
import {
  beginTextPointer, moveTextPointer, endTextPointer,
  commitActiveTextBox, canStartTextDragOnTouch, updateCursorForText
} from './text.js';
import { pagePool } from '../editor/page-pool.js';
import { releaseHdLiveSurface } from '../render/hd-zoom.js';
import { setRenderWorkerDrawingPaused } from '../render/render-worker-client.js';

const LASSO_LONG_PRESS_PASTE_MS = 480;
const LASSO_LONG_PRESS_MOVE_PX = 8;

let _gestureUsedEraser = false;
let _lastGestureWasEraser = false;
let _lassoLongPress = null;
let _lastPenActivityTs = 0;

function _markPenActivity(e) {
  if (!e) return;
  if (e.pointerType === 'pen' || e.pointerType === 'eraser' || isPenEraser(e)) {
    _lastPenActivityTs = Date.now();
  }
}

function _cancelLassoLongPress() {
  if (!_lassoLongPress) return;
  clearTimeout(_lassoLongPress.timer);
  _lassoLongPress = null;
}

function _startLassoLongPress(e, pageData, point) {
  _cancelLassoLongPress();
  if (!hasLassoClipboard() || !pageData || state.activeTool !== 'lasso' || !state.isDrawing) return;
  const pointerId = e.pointerId;
  const startClientX = e.clientX;
  const startClientY = e.clientY;
  const timer = setTimeout(() => {
    const active = _lassoLongPress;
    _lassoLongPress = null;
    if (!active || !state.isDrawing || state.activeTool !== 'lasso') return;
    if (state.currentPointerId !== pointerId || viewport.isPanning || viewport.isPinching) return;
    if (!hasLassoClipboard()) return;

    if (pageData.wrapper) {
      try { pageData.wrapper.releasePointerCapture(pointerId); } catch {}
    }
    emit('editor:dock-drawing-hidden', { hidden: false });
    state.isDrawing = false;
    state.lassoPath = [];
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    resetSelectionDragState();
    resetPointPool();
    invalidateStrokeRect();
    clearOverlay(pageData);
    showPasteContextMenu({
      clientX: startClientX,
      clientY: startClientY,
      pageData,
      canvasPoint: point
    });
  }, LASSO_LONG_PRESS_PASTE_MS);

  _lassoLongPress = {
    timer,
    pointerId,
    startClientX,
    startClientY,
    pageData,
    point
  };
}

export function attachPointerListeners(pageData) {
  const target = pageData.wrapper;

  target.addEventListener('pointerdown', (e) => {
    if (!pageData.canvas) pagePool.forceAssign(pageData.index);
    if (!pageData.canvas) return; // pool esaurito, impossibile
    if (pageData._pendingBgPaint) {
      pageData._pendingBgPaint = false;
      redrawPageCanvas(pageData);
    }
    handlePointerDown(e, pageData);
  });

  target.addEventListener('pointermove', (e) => {
    if (!pageData.canvas) return;
    handlePointerMove(e, pageData);
  }, { passive: false });

  if (shouldUseRawPointerUpdate(getDeviceProfile(state.platform?.family))) {
    target.addEventListener('pointerrawupdate', (e) => {
      if (!pageData.canvas) return;
      handlePointerRawUpdate(e, pageData);
    }, { passive: true });
  }

  target.addEventListener('pointerup', (e) => {
    _markPenActivity(e);
    if (!pageData.canvas) return;
    handlePointerUp(e, pageData);
  });
  target.addEventListener('mousedown', (e) => {
    if (state.activeTool === 'text' && state.editingTextBoxId &&
        !e.target?.closest?.('.text-box-editor-wrap, #textSelectionMenu')) {
      e.preventDefault();
    }
  });
  target.addEventListener('pointercancel', (e) => {
    _markPenActivity(e);
    if (!pageData.canvas) return;
    handlePointerCancel(e, pageData);
  });
  target.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    _cancelLassoLongPress();
    if (shouldSuppressPasteContextMenu({
      hasClipboard: hasLassoClipboard(),
      editingTextBoxId: state.editingTextBoxId,
      isDrawing: state.isDrawing,
      penEraserActive: state._penEraserActive,
      isPenEraserEvent: isPenEraser(e),
      pointerType: e.pointerType || '',
      activeTool: state.activeTool,
      lastPenActivityTs: _lastPenActivityTs,
      now: Date.now()
    })) {
      hidePasteContextMenu();
      return;
    }
    if (!pageData.canvas) pagePool.forceAssign(pageData.index);
    showPasteContextMenu({
      clientX: e.clientX,
      clientY: e.clientY,
      pageData
    });
  });
  target.addEventListener('pointerenter', (e) => {
    _markPenActivity(e);
    if (!pageData.canvas) return;
    if (shouldShowEraserCursor(e)) {
      hidePenCursor();
      updateEraserCursor(e, pageData);
    } else if (shouldShowPenCursor(e)) {
      hideEraserCursor();
      updatePenCursor(e, pageData);
    } else {
      hidePenCursor();
    }
  });
  target.addEventListener('pointerleave', () => {
    hideEraserCursor();
    hidePenCursor();
  });
}

export function handlePointerDown(e, pageData) {
  _markPenActivity(e);
  _cancelLassoLongPress();
  if (e.target && e.target.closest &&
      e.target.closest('.text-box-editor-wrap, #textSelectionMenu, #pasteContextMenu')) {
    hidePenCursor();
    return;
  }

  if (isPasteContextMenuOpen()) {
    hidePenCursor();
    hidePasteContextMenu();
    return;
  }

  if (isSelectionStylePopoverOpen()) {
    hidePenCursor();
    hideSelectionStylePopover();
    return;
  }

  if (e.pointerType === 'mouse' && e.button !== 0) {
    return;
  }

  if (e.pointerType === 'pen' || e.pointerType === 'eraser') {
    recordPenCapabilityEvent(e);
  }
  const penEraser = isPenEraser(e);

  if (penEraser || state.activeTool === 'eraser') {
    hidePenCursor();
    updateEraserCursor(e, pageData);
  } else {
    hideEraserCursor();
    hidePenCursor();
  }

  const isTextTool = state.activeTool === 'text' && !penEraser;
  const isLassoTool = state.activeTool === 'lasso' && !penEraser;
  const palmCheck = state.palmRejection;
  const isPenLike = e.pointerType === 'pen' || e.pointerType === 'eraser' || penEraser;

  if (isTextTool) {
    const canTextTouch = e.pointerType === 'touch' &&
      (state.fingerWriting || canStartTextDragOnTouch(e));
    if (!isPenLike && e.pointerType !== 'mouse' && !canTextTouch) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
  } else if (isLassoTool && e.pointerType === 'touch' && canStartLassoDragOnTouch(e)) {
    // Consente spostamento/ridimensionamento selezione lazo con 1 dito
  } else if (palmCheck && !isPenLike) {
    return;
  }

  if (viewport.isPanning || viewport.isPinching) return;
  if (viewport.activePointers.size > 1) return;

  // Fix A.1 (rafforzato): chiude qualsiasi gesto/tratto orfano anche su pagina o pointerId diversi
  if (state.isDrawing || state.currentStroke || state.isDraggingSelection || state.isResizingSelection) {
    const orphanPage = state.currentPageForPointer || pageData;
    const prevPointerId = state.currentPointerId;
    if (prevPointerId !== null && orphanPage?.wrapper) {
      try { orphanPage.wrapper.releasePointerCapture(prevPointerId); } catch {}
    }
    if (orphanPage && orphanPage.canvas) {
      if (state.activeTool === 'text' && !state._penEraserActive && state.isDrawing) {
        state.isDrawing = false;
        endTextPointer(orphanPage);
      } else if (_gestureUsedEraser) {
        flushEraserFrame(orphanPage);
        if (consumeEraserModified()) {
          pushHistory();
          scheduleSave({ pageId: orphanPage.pageId });
        }
        _gestureUsedEraser = false;
        _lastGestureWasEraser = true;
      } else if (state.isResizingSelection) {
        endResizeSelection(orphanPage, state.selectionMoved);
      } else if (state.isDraggingSelection) {
        endSelectionDrag(orphanPage, state.selectionMoved);
      } else if (state.currentStroke && state.isDrawing) {
        forceFlushNow(orphanPage);
        clearPredictions(orphanPage, true);
        endInkStroke(orphanPage);
      } else if (state.activeTool === 'lasso' && state.isDrawing) {
        flushLassoFrame(orphanPage);
        endLasso(orphanPage);
      }
    }
    state.isDrawing = false;
    state.currentStroke = null;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state._penEraserActive = false;
    resetLastValidPenPressure();
  }

  const isEraserGesture = penEraser || state.activeTool === 'eraser';
  if (isEraserGesture && !_lastGestureWasEraser) flushHistory();
  _gestureUsedEraser = false;

  resetPointPool();
  invalidateStrokeRect();

  const pageChanged = state.activePageIndex !== pageData.index;
  if (pageChanged && hasLassoSelection()) clearSelection();

  if (state.pendingShape) finalizePendingShape();
  state.scribbleMode = false;
  state.scribbleTargets = [];
  cancelFlush();

  clearPredictions(pageData);

  if (isTextTool) {
    state.activePageIndex = pageData.index;
    if (pageChanged) syncHistoryToPage();
    state.currentPointerId = e.pointerId;
    state.currentPageForPointer = pageData;
    state._penEraserActive = false;
    emit('editor:page-count-changed');
    const point = getCanvasCoords(e, pageData.canvas);
    beginTextPointer(pageData, point);
    if (state.isDrawing) {
      try { pageData.wrapper.setPointerCapture(e.pointerId); } catch {}
    }
    return;
  }

  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }

  try { pageData.wrapper.setPointerCapture(e.pointerId); } catch {}

  state.activePageIndex = pageData.index;
  if (pageChanged) syncHistoryToPage();
  state.currentPointerId = e.pointerId;
  state.currentPageForPointer = pageData;
  state._penEraserActive = penEraser;
  emit('editor:page-count-changed');

  const point = getCanvasCoords(e, pageData.canvas);

  const effectiveTool = penEraser ? 'eraser' : state.activeTool;

  emit('editor:dock-drawing-hidden', { hidden: true });

  if (effectiveTool === 'lasso') {
    const mode = beginLasso(pageData, point);
    if (mode === 'lasso') {
      _startLassoLongPress(e, pageData, point);
    }
    return mode;
  }

  clearSelection();
  if (pageData._overlayDirty || pageData._hdLiveActive) {
    clearOverlay(pageData);
  }
  setRenderWorkerDrawingPaused(true);
  state.isDrawing = true;

  if (effectiveTool === 'eraser') {
    _gestureUsedEraser = true;
    return beginEraserStroke(point, pageData);
  }

  return beginInkStroke(point, pageData);
}

export function handlePointerMove(e, pageData) {
  _markPenActivity(e);
  if (!pageData.canvas) return;
  if (e.target && e.target.closest &&
      e.target.closest('.text-box-editor-wrap, #textSelectionMenu')) {
    hidePenCursor();
    return;
  }

  if (shouldShowEraserCursor(e)) {
    hidePenCursor();
    updateEraserCursor(e, pageData);
  } else {
    hideEraserCursor();
    if (shouldShowPenCursor(e)) updatePenCursor(e, pageData);
    else hidePenCursor();
  }

  const isTextToolGesture = state.activeTool === 'text' && !state._penEraserActive;
  const isLassoTouchGesture = state.activeTool === 'lasso' && !state._penEraserActive &&
    (state.isDraggingSelection || state.isResizingSelection) && e.pointerId === state.currentPointerId;
  const palmCheck = state.palmRejection;
  const isPenLike = e.pointerType === 'pen' || e.pointerType === 'eraser' || state._penEraserActive;
  if (!isTextToolGesture && !isLassoTouchGesture && palmCheck && !isPenLike) return;
  if (viewport.isPanning || viewport.isPinching) return;

  if ((e.pointerType === 'pen' || e.pointerType === 'eraser') &&
      (state.isDrawing || e.buttons > 0 || (Number.isFinite(e.pressure) && e.pressure > 0) || !getPenCapabilities().hoverSupported)) {
    recordPenCapabilityEvent(e);
  }
  // Fix A.1: ignora hover durante stroke attivo secondo il profilo dispositivo
  const profile = getDeviceProfile(state.platform?.family);
  if (state.isDrawing && profile.input.shouldIgnoreUnpressedPenMove(e, state)) return;

  if (!state.isDrawing && e.pointerType !== 'touch') {
    if (state.activeTool === 'lasso') {
      updateCursorForSelection(e, pageData);
    } else if (state.activeTool === 'text') {
      updateCursorForText(e, pageData);
    }
  }
  if (!state.isDrawing) return;
  if (e.pointerId !== state.currentPointerId) return;

  if (_lassoLongPress && _lassoLongPress.pointerId === e.pointerId) {
    if (Math.hypot(e.clientX - _lassoLongPress.startClientX, e.clientY - _lassoLongPress.startClientY) >= LASSO_LONG_PRESS_MOVE_PX) {
      _cancelLassoLongPress();
    }
  }

  if (isTextToolGesture) {
    moveTextPointer(pageData, e);
    return;
  }

  if (state.pendingShape) { moveInkStroke(pageData, e); return; }
  if (state.isResizingSelection) { applyResizeSelection(getCanvasCoords(e, pageData.canvas)); return; }
  if (state.isDraggingSelection) { moveSelectionDrag(pageData, getCanvasCoords(e, pageData.canvas)); return; }
  if (state.activeTool === 'lasso') { moveLasso(pageData, e); return; }
  if (state.activeTool === 'eraser' || state._penEraserActive) {
    _gestureUsedEraser = true;
    moveEraserStroke(pageData, e);
    return;
  }
  if (!state.currentStroke) return;
  moveInkStroke(pageData, e);
}

export function handlePointerRawUpdate(e, pageData) {
  if (!pageData || !pageData.canvas) return;
  if (!state.isDrawing || !state.currentStroke || state.pendingShape || state.scribbleMode) return;
  if (e.pointerId !== state.currentPointerId) return;
  if (viewport.isPanning || viewport.isPinching) return;
  if (state._penEraserActive ||
      state.activeTool === 'eraser' ||
      state.activeTool === 'lasso' ||
      state.activeTool === 'text') {
    return;
  }
  const isPenLike = e.pointerType === 'pen' || e.pointerType === 'eraser';
  if (state.palmRejection && !isPenLike) return;

  const profile = getDeviceProfile(state.platform?.family);
  if (!shouldUseRawPointerUpdate(profile)) return;
  if (profile.input.shouldIgnoreUnpressedPenMove(e, state)) return;

  moveInkStroke(pageData, e, { fromRawUpdate: true });
}

export function handlePointerUp(e, pageData) {
  _cancelLassoLongPress();
  if (!pageData.canvas) return;

  const isTextToolGesture = state.activeTool === 'text' && !state._penEraserActive;
  const isLassoTouchGesture = state.activeTool === 'lasso' && !state._penEraserActive &&
    (state.isDraggingSelection || state.isResizingSelection) && e.pointerId === state.currentPointerId;
  const palmCheck = state.palmRejection;
  const isPenLike = e.pointerType === 'pen' || e.pointerType === 'eraser' || state._penEraserActive;
  if (!isTextToolGesture && !isLassoTouchGesture && palmCheck && !isPenLike) return;
  if (e.pointerId !== state.currentPointerId) return;

  if (e.pointerType === 'pen' || e.pointerType === 'eraser') {
    recordPenCapabilityEvent(e);
  }

  if (isTextToolGesture) {
    try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}
    const wasDraggingText = state.isDrawing;
    state.isDrawing = false;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state._penEraserActive = false;
    if (wasDraggingText) endTextPointer(pageData);
    return;
  }

  emit('editor:dock-drawing-hidden', { hidden: false });

  if (!shouldShowEraserCursor(e)) hideEraserCursor();

  const profile = getDeviceProfile(state.platform?.family);
  if (profile.input.capturePointerUpEndpoint &&
      state.isDrawing &&
      state.currentStroke &&
      !state.pendingShape &&
      !state.scribbleMode &&
      !_gestureUsedEraser &&
      !state._penEraserActive &&
      !state.isResizingSelection &&
      !state.isDraggingSelection &&
      state.activeTool !== 'lasso' &&
      state.activeTool !== 'eraser' &&
      Number.isFinite(e.clientX) &&
      Number.isFinite(e.clientY)) {
    const upPt = getCanvasCoords(e, pageData.canvas, e.pointerType);
    const pts = state.currentStroke.points;
    const lastPt = pts && pts.length > 0 ? pts[pts.length - 1] : null;
    const prevPt = pts && pts.length > 1 ? pts[pts.length - 2] : null;
    const shouldCapture = typeof profile.input.shouldCapturePointerUpEndpoint === 'function'
      ? profile.input.shouldCapturePointerUpEndpoint(e, prevPt, lastPt, upPt)
      : (!lastPt || Math.hypot(upPt.x - lastPt.x, upPt.y - lastPt.y) > 0.5);
    if (shouldCapture) {
      pushPointsToBatch([upPt]);
    }
  }

  state._penEraserActive = false;
  syncBodyInkCursorClass();
  hidePenCursor();
  forceFlushNow(pageData);
  clearPredictions(pageData, true);

  if (_gestureUsedEraser) {
    flushEraserFrame(pageData);
    if (consumeEraserModified()) {
      pushHistory();
      scheduleSave({ pageId: pageData.pageId });
    }
    _gestureUsedEraser = false;
    _lastGestureWasEraser = true;
  } else {
    _lastGestureWasEraser = false;
  }

  try {
    if (state.pendingShape) {
      endInkStroke(pageData);
      try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}
      state.isDrawing = false; state.currentPointerId = null; state.currentPageForPointer = null;
      resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
      return;
    }

    try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}

    if (state.scribbleMode) {
      endInkStroke(pageData);
      state.isDrawing = false; state.currentPointerId = null; state.currentPageForPointer = null;
      resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
      return;
    }

    if (state.isResizingSelection) {
      const wasMoved = state.selectionMoved;
      endResizeSelection(pageData, wasMoved);
      state.isDrawing = false; state.currentPointerId = null; state.currentPageForPointer = null;
      resetPointPool(); invalidateStrokeRect();
      return;
    }

    if (state.isDraggingSelection) {
      const wasMoved = state.selectionMoved;
      endSelectionDrag(pageData, wasMoved);
      state.isDrawing = false; state.currentPointerId = null; state.currentPageForPointer = null;
      resetPointPool(); invalidateStrokeRect();
      return;
    }

    if (!state.isDrawing) {
      resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
      return;
    }
    state.isDrawing = false; state.currentPointerId = null; state.currentPageForPointer = null;

    if (state.activeTool === 'lasso') {
      flushLassoFrame(pageData);
      endLasso(pageData);
      resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
      return;
    }

    endInkStroke(pageData);
    resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
  } finally {
    setRenderWorkerDrawingPaused(false);
    if (e.type !== 'pointercancel' && e.pointerType === 'mouse' && !state.isDrawing && !shouldShowEraserCursor(e) && shouldShowPenCursor(e)) {
      updatePenCursor(e, pageData);
    }
  }
}

export function handlePointerCancel(e, pageData) {
  _cancelLassoLongPress();
  if (!pageData || !pageData.canvas) return;

  const action = classifyPointerCancelAction({
    pointerId: e?.pointerId ?? null,
    currentPointerId: state.currentPointerId,
    pointerType: e?.pointerType || '',
    isDrawing: state.isDrawing,
    activeTool: state.activeTool,
    penEraserActive: state._penEraserActive,
    gestureUsedEraser: _gestureUsedEraser,
    isResizingSelection: state.isResizingSelection,
    isDraggingSelection: state.isDraggingSelection,
    hasPendingShape: Boolean(state.pendingShape),
    scribbleMode: Boolean(state.scribbleMode),
    currentStroke: state.currentStroke,
    now: performance.now()
  });

  if (action === 'ignore') return;

  if (e && (e.pointerType === 'pen' || e.pointerType === 'eraser')) {
    recordPenCapabilityEvent(e);
  }

  if (e && e.pointerId != null && pageData.wrapper) {
    try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}
  }

  if (action === 'text') {
    const wasDraggingText = state.isDrawing;
    state.isDrawing = false;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state._penEraserActive = false;
    if (wasDraggingText) endTextPointer(pageData);
    return;
  }

  emit('editor:dock-drawing-hidden', { hidden: false });
  hideEraserCursor();
  hidePenCursor();
  clearLineHoldTimer();

  try {
    if (action === 'eraser') {
      cancelFlush();
      cancelEraserFrame();
      clearPredictions(pageData, true);
      clearOverlay(pageData);
      if (consumeEraserModified()) {
        pushHistory();
        scheduleSave({ pageId: pageData.pageId });
      }
      _gestureUsedEraser = false;
      _lastGestureWasEraser = true;
      return;
    }

    if (action === 'lasso-resize') {
      endResizeSelection(pageData, state.selectionMoved);
      return;
    }

    if (action === 'lasso-drag') {
      endSelectionDrag(pageData, state.selectionMoved);
      return;
    }

    if (action === 'ink-commit') {
      forceFlushNow(pageData);
      clearPredictions(pageData, true);
      state.isDrawing = false;
      endInkStroke(pageData);
      return;
    }

    // Azioni distruttive annullate dal sistema operativo (palmo, tocco accidentale,
    // Scribble/gesture iPadOS-Android, shape/lasso interrotti): scarta senza salvare.
    cancelFlush();
    if (action === 'pending-shape') {
      state.pendingShape = null;
    } else if (action === 'scribble') {
      resetScribbleState();
      redrawPageCanvas(pageData);
    } else if (action === 'lasso-path') {
      state.lassoPath = [];
      flushLassoFrame(pageData);
    }

    if (state.currentStroke?._useHdLive) {
      releaseHdLiveSurface(pageData);
    }
    state.currentStroke = null;
    if (pageData.overlayCanvas) {
      pageData.overlayCanvas.style.opacity = '';
      pageData.overlayCanvas.style.mixBlendMode = '';
    }
    clearOverlay(pageData);
    clearPredictions(pageData, true);
  } finally {
    state.isDrawing = false;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state._penEraserActive = false;
    _gestureUsedEraser = false;
    if (action !== 'eraser') _lastGestureWasEraser = false;
    syncBodyInkCursorClass();
    resetLastValidPenPressure();
    resetSelectionDragState();
    resetPointPool();
    invalidateStrokeRect();
    setRenderWorkerDrawingPaused(false);
  }
}

export function abortCurrentDrawing() {
  _cancelLassoLongPress();
  hidePasteContextMenu();
  emit('editor:dock-drawing-hidden', { hidden: false });
  if (state.pendingShape) finalizePendingShape();
  hideEraserCursor();
  hidePenCursor();
  cancelFlush();
  cancelEraserFrame();
  const currPage = state.currentPageForPointer || state.pages[state.activePageIndex];
  if (state.activeTool === 'text' && state.isDrawing) {
    if (state.currentPointerId !== null && state.currentPageForPointer) {
      try { state.currentPageForPointer.wrapper.releasePointerCapture(state.currentPointerId); } catch {}
    }
    state.isDrawing = false;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    endTextPointer(currPage);
  }
  if (state.isResizingSelection) {
    if (state.currentPointerId !== null && state.currentPageForPointer) {
      try { state.currentPageForPointer.wrapper.releasePointerCapture(state.currentPointerId); } catch {}
    }
    if (currPage?.canvas) endResizeSelection(currPage, state.selectionMoved, { skipMenuReveal: true });
    state.currentPointerId = null;
    state.currentPageForPointer = null;
  } else if (state.isDraggingSelection) {
    if (state.currentPointerId !== null && state.currentPageForPointer) {
      try { state.currentPageForPointer.wrapper.releasePointerCapture(state.currentPointerId); } catch {}
    }
    if (currPage?.canvas) endSelectionDrag(currPage, state.selectionMoved, { skipMenuReveal: true });
    state.currentPointerId = null;
    state.currentPageForPointer = null;
  }
  if (state.isDrawing || state.currentStroke) {
    if (_gestureUsedEraser && consumeEraserModified()) {
      pushHistory();
      scheduleSave({ pageId: currPage?.pageId });
    }
    if (state.currentPointerId !== null && state.currentPageForPointer) {
      try { state.currentPageForPointer.wrapper.releasePointerCapture(state.currentPointerId); } catch {}
    }
    state.isDrawing = false;
    state.currentStroke = null;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    clearSelection();
    resetScribbleState();
    const curr = state.pages[state.activePageIndex];
    const pagesToClear = curr && currPage && curr !== currPage ? [currPage, curr] : [curr || currPage];
    for (const p of pagesToClear) {
      if (p && p.canvas) {
        if (p.overlayCanvas) {
          p.overlayCanvas.style.opacity = '';
          p.overlayCanvas.style.mixBlendMode = '';
        }
        redrawPageCanvas(p);
        clearOverlay(p);
        clearPredictions(p, true);
      }
    }
  }
  state._penEraserActive = false;
  syncBodyInkCursorClass();
  _gestureUsedEraser = false;
  _lastGestureWasEraser = false;
  resetLastValidPenPressure();
  flushLassoFrame(currPage);
  resetSelectionDragState();
  resetPointPool();
  invalidateStrokeRect();
  setRenderWorkerDrawingPaused(false);
}