/**
 * @module features/tools/lasso-drag
 *
 * Gestione trascinamento della selezione lazo tramite offscreen snapshot
 * e coalescing su single requestAnimationFrame con clamping ai bordi pagina.
 */

import { translateStrokeInPlace } from '../../render/stroke-geometry.js';
import { state } from '../../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, sliderToBaseSize } from '../../render/canvas-helpers.js';
import {
  redrawSelectionOverlay,
  getSelectionBoundingBox,
  getVisualBoundingBox,
  drawSelectionBBoxOnOverlay
} from './lasso-overlay.js';
import { pushHistory } from '../../history/history.js';
import { scheduleSave } from '../../../shared/persistence/autosave.js';
import { markPageDirty } from '../../../shared/persistence/session.js';
import { getDefaultCanvasCursorForTool } from '../pen-cursor-helpers.js';

export function computeClampedDragDelta(rawPoint, startPoint, startBBox, pageWidth = PAGE_WIDTH, pageHeight = PAGE_HEIGHT) {
  if (!startPoint || !startBBox) return { dx: 0, dy: 0 };
  let desiredX = rawPoint.x - startPoint.x;
  let desiredY = rawPoint.y - startPoint.y;

  if (startBBox.maxX + desiredX > pageWidth)  desiredX = pageWidth  - startBBox.maxX;
  if (startBBox.minX + desiredX < 0)          desiredX = -startBBox.minX;
  if (startBBox.maxY + desiredY > pageHeight) desiredY = pageHeight - startBBox.maxY;
  if (startBBox.minY + desiredY < 0)          desiredY = -startBBox.minY;
  return { dx: desiredX, dy: desiredY };
}

export function createLassoDragController({
  setSelectionMenuInteracting,
  setCanvasCursor
}) {
  let _dragStartPoint = null;
  let _dragStartBBox = null;
  let _dragStartVisualBBox = null;
  let _dragAccX = 0;
  let _dragAccY = 0;
  let _dragRaf = null;
  let _dragPendingPoint = null;
  let _dragPage = null;

  let _dragSnapshotCanvas = null;
  let _dragCropX = 0;
  let _dragCropY = 0;
  let _dragCropW = 0;
  let _dragCropH = 0;

  function _freeDragSnapshot() {
    if (_dragSnapshotCanvas) {
      _dragSnapshotCanvas.width = 0;
      _dragSnapshotCanvas.height = 0;
      _dragSnapshotCanvas = null;
    }
    _dragCropX = 0;
    _dragCropY = 0;
    _dragCropW = 0;
    _dragCropH = 0;
  }

  function reset() {
    if (_dragRaf !== null) {
      cancelAnimationFrame(_dragRaf);
      _dragRaf = null;
    }
    _dragPendingPoint = null;
    _dragPage = null;
    _dragStartPoint = null;
    _dragStartBBox = null;
    _dragStartVisualBBox = null;
    _dragAccX = 0;
    _dragAccY = 0;
    _freeDragSnapshot();
  }

  function _buildDragSnapshot(pageData) {
    _freeDragSnapshot();
    if (!pageData || !pageData.overlayCanvas || !_dragStartBBox) return;

    redrawSelectionOverlay(pageData, { skipBBox: true });

    let maxStrokeSize = 4;
    for (let i = 0; i < state.selectedStrokes.length; i++) {
      const s = state.selectedStrokes[i];
      if (s && s.size > maxStrokeSize) maxStrokeSize = s.size;
    }
    const pad = Math.max(48, Math.ceil(sliderToBaseSize(maxStrokeSize) * 4 + 16));
    const minX = Math.max(0, Math.floor(_dragStartBBox.minX - pad));
    const minY = Math.max(0, Math.floor(_dragStartBBox.minY - pad));
    const maxX = Math.min(PAGE_WIDTH, Math.ceil(_dragStartBBox.maxX + pad));
    const maxY = Math.min(PAGE_HEIGHT, Math.ceil(_dragStartBBox.maxY + pad));

    const oDpr = pageData.overlayDpr || pageData.dpr || 1;
    const oCanvas = pageData.overlayCanvas;
    const sx = Math.max(0, Math.floor(minX * oDpr));
    const sy = Math.max(0, Math.floor(minY * oDpr));
    const sw = Math.min(oCanvas.width - sx, Math.ceil((maxX - minX) * oDpr));
    const sh = Math.min(oCanvas.height - sy, Math.ceil((maxY - minY) * oDpr));

    if (sw > 0 && sh > 0) {
      const snap = document.createElement('canvas');
      snap.width = sw;
      snap.height = sh;
      const sctx = snap.getContext('2d');
      if (sctx) {
        sctx.drawImage(oCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
        _dragSnapshotCanvas = snap;
        _dragCropX = sx / oDpr;
        _dragCropY = sy / oDpr;
        _dragCropW = sw / oDpr;
        _dragCropH = sh / oDpr;
      }
    }

    drawSelectionBBoxOnOverlay(pageData, _dragStartVisualBBox);
  }

  function _renderDragPreview(pageData, dx, dy) {
    if (!pageData || !pageData.overlayCtx || !pageData.overlayCanvas) return;
    const octx = pageData.overlayCtx;
    const oCanvas = pageData.overlayCanvas;
    const oDpr = pageData.overlayDpr || pageData.dpr || 1;

    if (_dragSnapshotCanvas && _dragStartVisualBBox) {
      octx.save();
      octx.setTransform(1, 0, 0, 1, 0, 0);
      octx.clearRect(0, 0, oCanvas.width, oCanvas.height);
      octx.setTransform(oDpr, 0, 0, oDpr, 0, 0);
      octx.drawImage(
        _dragSnapshotCanvas,
        _dragCropX + dx,
        _dragCropY + dy,
        _dragCropW,
        _dragCropH
      );
      octx.restore();

      const v = _dragStartVisualBBox;
      drawSelectionBBoxOnOverlay(pageData, {
        minX: v.minX + dx,
        maxX: v.maxX + dx,
        minY: v.minY + dy,
        maxY: v.maxY + dy,
        width: v.width,
        height: v.height
      }, { dx, dy });
    } else {
      redrawSelectionOverlay(pageData);
    }
  }

  function _flushDragFrame() {
    _dragRaf = null;
    const pt = _dragPendingPoint;
    const page = _dragPage;
    if (!pt || !page || !state.isDraggingSelection) return;

    const { dx, dy } = computeClampedDragDelta(pt, _dragStartPoint, _dragStartBBox);
    if (dx === _dragAccX && dy === _dragAccY) return;

    state.selectionMoved = true;
    if (!_dragSnapshotCanvas) {
      const incX = dx - _dragAccX;
      const incY = dy - _dragAccY;
      for (let i = 0; i < state.selectedStrokes.length; i++) {
        translateStrokeInPlace(state.selectedStrokes[i], incX, incY);
      }
      if (Array.isArray(state.selectedTextBoxes)) {
        for (let i = 0; i < state.selectedTextBoxes.length; i++) {
          const tb = state.selectedTextBoxes[i];
          if (!tb) continue;
          tb.x += incX;
          tb.y += incY;
        }
      }
    }
    _dragAccX = dx;
    _dragAccY = dy;
    _renderDragPreview(page, dx, dy);
  }

  function begin(point, pageData) {
    reset();
    state.isDraggingSelection = true;
    _dragStartPoint = { x: point.x, y: point.y };
    _dragStartBBox = getSelectionBoundingBox(false);
    _dragStartVisualBBox = getVisualBoundingBox(_dragStartBBox);
    _dragAccX = 0;
    _dragAccY = 0;
    _dragPage = pageData;
    state.dragStartPoint = _dragStartPoint;
    state.isDrawing = true;
    state.selectionMoved = false;
    setSelectionMenuInteracting(true);
    setCanvasCursor(pageData, 'grabbing');
    _buildDragSnapshot(pageData);
  }

  function move(pageData, rawPoint) {
    if (!_dragStartPoint || !_dragStartBBox) return;
    _dragPage = pageData;
    _dragPendingPoint = { x: rawPoint.x, y: rawPoint.y };
    if (_dragRaf === null) {
      _dragRaf = requestAnimationFrame(_flushDragFrame);
    }
  }

  function end(pageData, wasMoved, { skipMenuReveal = false } = {}) {
    const targetPage = pageData || _dragPage || state.pages[state.activePageIndex];
    const hadSnapshot = !!_dragSnapshotCanvas;

    if (_dragRaf !== null) {
      cancelAnimationFrame(_dragRaf);
      _dragRaf = null;
    }

    let finalDx = _dragAccX;
    let finalDy = _dragAccY;
    if (_dragPendingPoint && _dragStartPoint && _dragStartBBox) {
      const clamped = computeClampedDragDelta(_dragPendingPoint, _dragStartPoint, _dragStartBBox);
      finalDx = clamped.dx;
      finalDy = clamped.dy;
    }
    _dragPendingPoint = null;

    const commitDx = hadSnapshot ? finalDx : (finalDx - _dragAccX);
    const commitDy = hadSnapshot ? finalDy : (finalDy - _dragAccY);

    if (commitDx !== 0 || commitDy !== 0) {
      for (let i = 0; i < state.selectedStrokes.length; i++) {
        translateStrokeInPlace(state.selectedStrokes[i], commitDx, commitDy);
      }
      if (Array.isArray(state.selectedTextBoxes)) {
        for (let i = 0; i < state.selectedTextBoxes.length; i++) {
          const tb = state.selectedTextBoxes[i];
          if (!tb) continue;
          tb.x += commitDx;
          tb.y += commitDy;
        }
      }
      wasMoved = true;
    } else if (finalDx !== 0 || finalDy !== 0) {
      wasMoved = true;
    }

    state.isDraggingSelection = false;
    state.isDrawing = false;
    state.dragStartPoint = null;
    state.selectionMoved = false;

    reset();

    if (targetPage && targetPage.canvas) {
      setCanvasCursor(targetPage, getDefaultCanvasCursorForTool(state.activeTool, {
        penEraserActive: !!state._penEraserActive
      }));
      redrawSelectionOverlay(targetPage);
    }
    setSelectionMenuInteracting(false, { skipMenuReveal });

    if (wasMoved) {
      if (targetPage?.pageId) markPageDirty(targetPage.pageId);
      pushHistory();
      scheduleSave();
    }
  }

  return { reset, begin, move, end };
}
