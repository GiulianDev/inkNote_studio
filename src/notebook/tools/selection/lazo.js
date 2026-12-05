/**
 * @module features/tools/lazo
 *
 * TOOL LAZO UNIFICATO — selezione mista (inchiostro + caselle di testo),
 * modalità mano libera o rettangolo, spostamento via offscreen snapshot + rAF,
 * resize/rotazione coalesced in rAF, copia/taglia/incolla/duplica e barra contestuale GPU.
 *
 * @see core/types.js  — Stroke, BBox
 * @see features/render/render.js  — bbox, handlers, overlay
 * @see features/render/stroke-geometry.js — BBox cache & broad-phase
 * @see features/history/history.js
 */

import './selection-text.css';
import { invalidateStrokeBitmap } from '../../render/stroke-cache.js';
import {
  setNonEnumerable,
  getRawStrokeBBox,
  invalidateStrokeBBox,
  invalidateStrokePacked,
  bboxesOverlap,
  computePolygonBBox,
  isPointInPolygon as _isPointInPolygonGeom,
  getSelectionBBoxFromItems,
  normalizeTextBoxAngle,
  getTextBoxCorners,
  getTextBoxAABB,
  isPointInRotatedTextBox
} from '../../render/stroke-geometry.js';
import { state, viewport } from '../../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, sliderToBaseSize } from '../../render/canvas-helpers.js';
import { showToast } from '../../../shared/ui-components/toast.js';
import { createLassoDragController } from './lasso-drag.js';
import { redrawPageCanvas } from '../../render/render.js';
import { clearOverlay } from '../../render/canvas-overlay.js';
import { layoutTextBox } from '../../render/text-box-render.js';
import {
  redrawSelectionOverlay,
  hasLassoSelectionItems,
  getSelectionBoundingBox,
  getVisualBoundingBox, getHandlePositions, getEdgeHandlePositions,
  hitTestHandle,
  isPointInActiveSelectionBody,
  getActiveEditableShapeGeometry,
  drawLassoIncrementalOnOverlay
} from './lasso-overlay.js';
import {
  EDGE_HANDLES,
  getOppositeCornerHandle,
  getOppositeEdgeHandle,
  getBBoxCenter,
  computePureRotationDeltaAngle,
  computeRotatedSelectionItems,
  computeUniformScaleFromCorner,
  computeAxisScaleFromEdge,
  applyVertexEditToVertices,
  rebuildShapeStrokePoints
} from './selection-shape-edit.js';
import { pushHistory, syncHistoryToPage } from '../../history/history.js';
import { scheduleSave } from '../../../shared/persistence/autosave.js';
import { markPageDirty } from '../../../shared/persistence/session.js';
import { packStrokes, unpackStrokes } from '../../../shared/persistence/serialization.js';
import { pagePool } from '../../editor/page-pool.js';
import { emit } from '../../../shared/core/events.js';
import { getCanvasCoords, getCanvasRect } from '../pointer-utils.js';
import { getDefaultCanvasCursorForTool } from '../pen-cursor-helpers.js';
import {
  computeAnchoredPosition,
  getVisualViewportRect,
  isRectVisibleInViewport
} from '../../../shared/ui-components/floating-menu-position.js';
import { getEditorTopObstructionBottom } from '../../../shared/ui-components/floating-menu.js';
import {
  resolveSelectionStrokeStyle,
  applyStyleToStrokes,
  computeSelectionStylePopoverPosition,
  computeSelectionMenuPosition,
  isValidSelectionStrokeStyle,
  resolveSelectionMenuMode,
  resolveSelectionColor,
  resolveSelectionFontSize,
  computeSteppedSelectionFontSize,
  TEXT_FONT_SIZE_MIN,
  TEXT_FONT_SIZE_MAX
} from './selection-style.js';
import {
  resolveClipboardPasteOffset,
  computeCenterPasteDelta,
  resolveFloatingSelectionBarMode,
  resolvePinnedPasteBarAnchor,
  clampPinnedPasteBarPosition,
  DEFAULT_PAGE_MARGIN_PX
} from './selection-clipboard.js';

let _clipboard = null; // { strokes: [], textBoxes: [], sourcePageId: string|null, lastTargetPageId: string|null, targetPasteCount: number, wasCut: boolean }
let _selectionPageId = null;

let _menuActive = false;
let _menuInteractingHidden = false;
let _pinnedPasteMode = false;
let _pinnedBarAnchor = null;
let _pasteContextTarget = null;
let _pasteContextBindingsDone = false;

let _lassoRaf = null;
let _lassoRafPage = null;

function _resolveSelectionPage() {
  if (_selectionPageId) {
    const matched = state.pages.find(p => p && p.pageId === _selectionPageId);
    if (matched) return matched;
  }
  return state.pages[state.activePageIndex] || null;
}

export function getSelectionPage() {
  return hasLassoSelection() ? _resolveSelectionPage() : null;
}

function _setCanvasCursor(pageData, cursor) {
  if (!pageData || !pageData.canvas) return;
  if (pageData._lastCursor === cursor) return;
  pageData._lastCursor = cursor;
  pageData.canvas.style.cursor = cursor;
}

export function hasLassoSelection() {
  return hasLassoSelectionItems();
}

export function hasLassoClipboard() {
  return !!(_clipboard && (
    (_clipboard.strokes && _clipboard.strokes.length > 0) ||
    (_clipboard.textBoxes && _clipboard.textBoxes.length > 0)
  ));
}

export function isPinnedPasteMode() {
  return _pinnedPasteMode && hasLassoClipboard();
}

export function dismissPinnedPasteBar() {
  _pinnedPasteMode = false;
  _pinnedBarAnchor = null;
  if (!hasLassoSelection()) {
    hideSelectionMenu();
  }
}

function _notifySelectionChanged(activateLasso = false) {
  window.dispatchEvent(new CustomEvent('inknote:selection-changed', {
    detail: { activateLasso }
  }));
}

function _generateTextBoxId() {
  return `tb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function _measureCtx(pageData) {
  return (pageData && (pageData.ctx || pageData.overlayCtx)) ||
    document.createElement('canvas').getContext('2d');
}

function _getSelectionDirtyRect(strokes, textBoxes) {
  let maxSize = 4;
  if (Array.isArray(strokes)) {
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      if (s && s.size > maxSize) maxSize = s.size;
    }
  }
  const pad = Math.max(28, Math.ceil(sliderToBaseSize(maxSize) * 4 + 16));
  const box = getSelectionBBoxFromItems(strokes, textBoxes, pad);
  if (!box) return null;
  return { minX: box.minX, maxX: box.maxX, minY: box.minY, maxY: box.maxY };
}

function _cloneTextBoxData(tb, freshId = false) {
  return {
    id: freshId ? _generateTextBoxId() : tb.id,
    x: tb.x,
    y: tb.y,
    width: Math.max(80, tb.width || 240),
    height: Math.max(24, tb.height || 32),
    angle: normalizeTextBoxAngle(tb.angle),
    text: typeof tb.text === 'string' ? tb.text : '',
    fontFamily: tb.fontFamily || 'sans',
    fontSize: Math.max(10, Math.min(72, tb.fontSize || 18)),
    bold: !!tb.bold,
    italic: !!tb.italic,
    align: tb.align === 'center' || tb.align === 'right' ? tb.align : 'left',
    color: tb.color || '#000000'
  };
}

function _isTextBoxInPolygon(tb, polygon, ctx) {
  if (!tb) return false;
  const layout = layoutTextBox(ctx, tb);
  const w = Math.max(80, tb.width || 240);
  const h = Math.max(24, tb.height || layout.height || 32);
  const box = { ...tb, width: w, height: h };
  const corners = getTextBoxCorners(box); // [nw, ne, sw, se]
  const center = { x: tb.x + w * 0.5, y: tb.y + h * 0.5 };
  const mid = (a, b) => ({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 });

  const samples = [
    center,
    corners[0], corners[1], corners[2], corners[3],
    mid(corners[0], corners[1]),
    mid(corners[2], corners[3]),
    mid(corners[0], corners[2]),
    mid(corners[1], corners[3])
  ];
  for (let i = 0; i < samples.length; i++) {
    if (_isPointInPolygonGeom(samples[i], polygon)) return true;
  }
  for (let i = 0; i < polygon.length; i++) {
    if (isPointInRotatedTextBox(polygon[i], box)) return true;
  }
  return false;
}

function _isTextBoxInRect(tb, rect, ctx) {
  if (!tb) return false;
  const layout = layoutTextBox(ctx, tb);
  const w = Math.max(80, tb.width || 240);
  const h = Math.max(24, tb.height || layout.height || 32);
  const box = { ...tb, width: w, height: h };
  const aabb = getTextBoxAABB(box);
  if (!aabb || !bboxesOverlap(aabb, rect)) return false;
  if (normalizeTextBoxAngle(tb.angle) === 0) return true;

  const corners = getTextBoxCorners(box);
  const center = { x: tb.x + w * 0.5, y: tb.y + h * 0.5 };
  if (center.x >= rect.minX && center.x <= rect.maxX && center.y >= rect.minY && center.y <= rect.maxY) {
    return true;
  }
  for (let i = 0; i < corners.length; i++) {
    const c = corners[i];
    if (c.x >= rect.minX && c.x <= rect.maxX && c.y >= rect.minY && c.y <= rect.maxY) return true;
  }
  const rectPts = [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.minX, y: rect.maxY },
    { x: rect.maxX, y: rect.maxY },
    { x: (rect.minX + rect.maxX) * 0.5, y: (rect.minY + rect.maxY) * 0.5 }
  ];
  for (let i = 0; i < rectPts.length; i++) {
    if (isPointInRotatedTextBox(rectPts[i], box)) return true;
  }
  return false;
}

// ============================================================
// SELEZIONE (editing)
// ============================================================

export function selectStrokesInsideLasso(pageData) {
  if (!pageData) return;
  const path = state.lassoPath;
  const selectInk = state.lassoSelectInk !== false;
  const selectText = state.lassoSelectText !== false;
  const ctx = _measureCtx(pageData);

  if (state.lassoMode === 'rect' && path.length >= 2) {
    const p0 = path[0];
    const p1 = path[path.length - 1];
    const rect = {
      minX: Math.min(p0.x, p1.x),
      maxX: Math.max(p0.x, p1.x),
      minY: Math.min(p0.y, p1.y),
      maxY: Math.max(p0.y, p1.y)
    };
    state.selectedStrokes = selectInk
      ? pageData.strokes.filter(stroke => {
          const sb = getRawStrokeBBox(stroke);
          if (!bboxesOverlap(sb, rect)) return false;
          if (sb.minX >= rect.minX && sb.maxX <= rect.maxX &&
              sb.minY >= rect.minY && sb.maxY <= rect.maxY) {
            return true;
          }
          const pts = stroke.points;
          for (let i = 0; i < pts.length; i++) {
            const pt = pts[i];
            if (pt.x >= rect.minX && pt.x <= rect.maxX &&
                pt.y >= rect.minY && pt.y <= rect.maxY) {
              return true;
            }
          }
          return false;
        })
      : [];
    state.selectedTextBoxes = (selectText && Array.isArray(pageData.textBoxes))
      ? pageData.textBoxes.filter(tb => _isTextBoxInRect(tb, rect, ctx))
      : [];
  } else {
    const polyBBox = computePolygonBBox(path);
    state.selectedStrokes = selectInk && polyBBox
      ? pageData.strokes.filter(stroke => {
          const sb = getRawStrokeBBox(stroke);
          if (!bboxesOverlap(sb, polyBBox)) return false;
          const pts = stroke.points;
          for (let i = 0; i < pts.length; i++) {
            if (_isPointInPolygonGeom(pts[i], path)) return true;
          }
          return false;
        })
      : [];
    state.selectedTextBoxes = (selectText && Array.isArray(pageData.textBoxes))
      ? pageData.textBoxes.filter(tb => _isTextBoxInPolygon(tb, path, ctx))
      : [];
  }

  state.lassoPath = [];

  if (hasLassoSelection()) {
    _selectionPageId = pageData.pageId || null;
    showSelectionMenu();
    if (pageData.canvas) {
      const dirtyRect = _getSelectionDirtyRect(state.selectedStrokes, state.selectedTextBoxes);
      redrawPageCanvas(pageData, state.isDarkMode, dirtyRect ? { dirtyRect } : {});
      redrawSelectionOverlay(pageData);
    }
    _notifySelectionChanged();
  } else {
    _selectionPageId = null;
    state.selectedStrokes = [];
    state.selectedTextBoxes = [];
    state.isDraggingSelection = false;
    _resetResizeStateFields();
    hideSelectionMenu();
    if (pageData.canvas) redrawSelectionOverlay(pageData);
    _notifySelectionChanged();
  }
}

function _resetResizeStateFields() {
  state.isResizingSelection = false;
  state.resizeHandle = null;
  state.resizeMode = null;
  state.resizePivot = null;
  state.resizeAnchor = null;
  state.resizeOffset = null;
  state.resizeCurrentAngle = 0;
  state.vertexEditKind = null;
  state.vertexEditIndex = -1;
  state.vertexEditBaseVertices = null;
  state.vertexEditCurrentVertices = null;
  state.vertexEditSnapAxis = null;
  state.initialStrokesSnapshot = null;
  state.initialTextBoxesSnapshot = null;
  state.selectionMoved = false;
}

export function clearSelection({ dismissPinnedPaste = false } = {}) {
  const hadSelection = hasLassoSelection();
  const hadLasso = state.lassoPath.length > 0;
  const selPage = hadSelection ? _resolveSelectionPage() : null;
  const dirtyRect = hadSelection
    ? _getSelectionDirtyRect(state.selectedStrokes, state.selectedTextBoxes)
    : null;
  _cancelLassoFrame();
  _cancelResizeFrame();
  if (dismissPinnedPaste) {
    _pinnedPasteMode = false;
    _pinnedBarAnchor = null;
  }
  _selectionPageId = null;
  state.selectedStrokes = [];
  state.selectedTextBoxes = [];
  state.lassoPath = [];
  state.isDraggingSelection = false;
  _resetResizeStateFields();
  resetSelectionDragState();
  if (!(_pinnedPasteMode && hasLassoClipboard())) {
    hideSelectionMenu();
  }
  if (hadSelection || hadLasso) {
    const activePage = state.pages[state.activePageIndex];
    const targetPage = selPage || activePage;
    const fallbackCursor = getDefaultCanvasCursorForTool(state.activeTool, {
      penEraserActive: !!state._penEraserActive
    });
    if (targetPage && targetPage.canvas) {
      _setCanvasCursor(targetPage, fallbackCursor);
      if (hadSelection) {
        redrawPageCanvas(targetPage, state.isDarkMode, dirtyRect ? { dirtyRect } : {});
      }
      redrawSelectionOverlay(targetPage);
    }
    if (activePage && activePage !== targetPage && activePage.canvas) {
      _setCanvasCursor(activePage, fallbackCursor);
      clearOverlay(activePage);
    }
    _notifySelectionChanged();
  }
}

function snapshotSelectedStrokes() {
  return state.selectedStrokes.map(s => ({
    points: s.points.map(p => ({
      x: p.x, y: p.y, pressure: p.pressure,
      tiltX: p.tiltX, tiltY: p.tiltY,
      speed: p.speed, pointerType: p.pointerType
    }))
  }));
}

function snapshotSelectedTextBoxes() {
  return state.selectedTextBoxes.map(tb => ({
    x: tb.x,
    y: tb.y,
    width: Math.max(80, tb.width || 240),
    height: Math.max(24, tb.height || 32),
    angle: normalizeTextBoxAngle(tb.angle),
    fontSize: Math.max(10, Math.min(72, tb.fontSize || 18))
  }));
}

// ============================================================
// RESIZE / ROTAZIONE (coalesced via rAF)
// ============================================================

let _resizeRaf = null;
let _resizePendingPoint = null;
let _resizePage = null;

function _cancelResizeFrame() {
  if (_resizeRaf !== null) {
    cancelAnimationFrame(_resizeRaf);
    _resizeRaf = null;
  }
  _resizePendingPoint = null;
  _resizePage = null;
}

function _getSelectionCursorForHandle(handle, active = false) {
  if (!handle) return getDefaultCanvasCursorForTool(state.activeTool);
  if (handle === 'rotate' || handle.startsWith('vertex:')) {
    return active ? 'grabbing' : 'grab';
  }
  if (handle === 'n' || handle === 's') return 'ns-resize';
  if (handle === 'e' || handle === 'w') return 'ew-resize';
  if (handle === 'ne' || handle === 'sw') return 'nesw-resize';
  return 'nwse-resize';
}

export function startResizeSelection(handle, startPoint) {
  if (!handle || !startPoint) return;
  const shapeGeo = getActiveEditableShapeGeometry();
  const realBBox = getSelectionBoundingBox(false);
  const visualBBox = getVisualBoundingBox(realBBox, shapeGeo);
  if (!realBBox && !shapeGeo) return;

  _cancelResizeFrame();
  state.vertexEditKind = null;
  state.vertexEditIndex = -1;
  state.vertexEditBaseVertices = null;
  state.vertexEditCurrentVertices = null;
  state.vertexEditSnapAxis = null;

  if (handle.startsWith('vertex:')) {
    const vIdx = Number(handle.slice(7));
    if (!shapeGeo || !Array.isArray(shapeGeo.vertices) || !Number.isInteger(vIdx) ||
        vIdx < 0 || vIdx >= shapeGeo.vertices.length) {
      return;
    }
    const anchor = shapeGeo.vertices[vIdx];
    state.isResizingSelection = true;
    state.isDrawing = true;
    state.resizeHandle = handle;
    state.resizeMode = 'vertex';
    state.resizePivot = { x: anchor.x, y: anchor.y };
    state.resizeAnchor = { x: anchor.x, y: anchor.y };
    state.resizeOffset = { x: startPoint.x - anchor.x, y: startPoint.y - anchor.y };
    state.resizeBaseDist = 1;
    state.resizeBaseAngle = 0;
    state.resizeCurrentAngle = 0;
    state.vertexEditKind = shapeGeo.kind;
    state.vertexEditIndex = vIdx;
    state.vertexEditBaseVertices = shapeGeo.vertices.map(v => ({ x: v.x, y: v.y }));
    state.vertexEditCurrentVertices = shapeGeo.vertices.map(v => ({ x: v.x, y: v.y }));
    state.initialStrokesSnapshot = snapshotSelectedStrokes();
    state.initialTextBoxesSnapshot = null;
    state.selectionMoved = false;
  } else if (handle === 'rotate') {
    const center = (shapeGeo && shapeGeo.kind === 'line' && shapeGeo.vertices.length === 2)
      ? {
          x: (shapeGeo.vertices[0].x + shapeGeo.vertices[1].x) * 0.5,
          y: (shapeGeo.vertices[0].y + shapeGeo.vertices[1].y) * 0.5
        }
      : getBBoxCenter(realBBox || visualBBox);
    if (!center) return;
    state.isResizingSelection = true;
    state.isDrawing = true;
    state.resizeHandle = 'rotate';
    state.resizeMode = 'rotate';
    state.resizePivot = center;
    state.resizeAnchor = { x: startPoint.x, y: startPoint.y };
    state.resizeOffset = { x: 0, y: 0 };
    state.resizeBaseDist = Math.max(1, Math.hypot(startPoint.x - center.x, startPoint.y - center.y));
    state.resizeBaseAngle = Math.atan2(startPoint.y - center.y, startPoint.x - center.x);
    state.resizeCurrentAngle = 0;
    state.initialStrokesSnapshot = snapshotSelectedStrokes();
    state.initialTextBoxesSnapshot = snapshotSelectedTextBoxes();
    state.selectionMoved = false;
  } else if (EDGE_HANDLES.includes(handle)) {
    const opposite = getOppositeEdgeHandle(handle);
    if (!opposite) return;
    const isHoriz = handle === 'e' || handle === 'w';
    const hasAxisSpan = realBBox && (isHoriz ? realBBox.width >= 12 : realBBox.height >= 12);
    const refBox = hasAxisSpan ? realBBox : visualBBox;
    if (!refBox) return;
    const handles = getEdgeHandlePositions(refBox);
    const pivot = handles[opposite];
    const anchor = handles[handle];
    if (!pivot || !anchor) return;
    const baseDist = Math.hypot(anchor.x - pivot.x, anchor.y - pivot.y);
    if (baseDist < 1 / viewport.scale) {
      showToast('Selezione troppo piccola per ridimensionare', '⚠️');
      return;
    }
    state.isResizingSelection = true;
    state.isDrawing = true;
    state.resizeHandle = handle;
    state.resizeMode = 'edge';
    state.resizePivot = { x: pivot.x, y: pivot.y };
    state.resizeAnchor = { x: anchor.x, y: anchor.y };
    state.resizeOffset = { x: startPoint.x - anchor.x, y: startPoint.y - anchor.y };
    state.resizeBaseDist = baseDist;
    state.resizeBaseAngle = 0;
    state.resizeCurrentAngle = 0;
    state.initialStrokesSnapshot = snapshotSelectedStrokes();
    state.initialTextBoxesSnapshot = snapshotSelectedTextBoxes();
    state.selectionMoved = false;
  } else {
    const opposite = getOppositeCornerHandle(handle);
    if (!opposite) return;
    const refBox = (realBBox && realBBox.width >= 12 && realBBox.height >= 12) ? realBBox : visualBBox;
    if (!refBox) return;
    const handles = getHandlePositions(refBox);
    const pivot = handles[opposite];
    const anchor = handles[handle];
    if (!pivot || !anchor) return;
    const baseDist = Math.hypot(anchor.x - pivot.x, anchor.y - pivot.y);
    if (baseDist < 1 / viewport.scale) {
      showToast('Selezione troppo piccola per ridimensionare', '⚠️');
      return;
    }
    const offset = {
      x: startPoint.x - anchor.x,
      y: startPoint.y - anchor.y
    };
    state.isResizingSelection = true;
    state.isDrawing = true;
    state.resizeHandle = handle;
    state.resizeMode = 'corner';
    state.resizePivot = { x: pivot.x, y: pivot.y };
    state.resizeAnchor = { x: anchor.x, y: anchor.y };
    state.resizeOffset = offset;
    state.resizeBaseDist = baseDist;
    state.resizeBaseAngle = Math.atan2(anchor.y - pivot.y, anchor.x - pivot.x);
    state.resizeCurrentAngle = 0;
    state.initialStrokesSnapshot = snapshotSelectedStrokes();
    state.initialTextBoxesSnapshot = snapshotSelectedTextBoxes();
    state.selectionMoved = false;
  }

  _setSelectionMenuInteracting(true);
  const current = _resolveSelectionPage();
  if (current && current.canvas) {
    _setCanvasCursor(current, _getSelectionCursorForHandle(handle, true));
    redrawSelectionOverlay(current);
  }
}

function _applyTransformedStrokesInPlace(transformedStrokes) {
  for (let i = 0; i < state.selectedStrokes.length; i++) {
    const stroke = state.selectedStrokes[i];
    const nextPts = transformedStrokes[i] || [];
    const pts = stroke.points;
    for (let j = 0; j < nextPts.length; j++) {
      const np = nextPts[j];
      if (pts[j]) {
        pts[j].x = np.x;
        pts[j].y = np.y;
      } else {
        pts[j] = {
          x: np.x,
          y: np.y,
          pressure: np.pressure,
          tiltX: np.tiltX,
          tiltY: np.tiltY,
          speed: np.speed,
          pointerType: np.pointerType
        };
      }
    }
    invalidateStrokeBBox(stroke);
    if (stroke._cacheCanvas) invalidateStrokeBitmap(stroke);
  }
}

function _applyResizeNow(point, targetPage = null) {
  if (!state.isResizingSelection || !state.resizePivot) return;
  const current = targetPage || _resolveSelectionPage();

  if (state.resizeMode === 'vertex') {
    const stroke = state.selectedStrokes[0];
    if (!stroke || !Array.isArray(state.vertexEditBaseVertices)) return;
    const offset = state.resizeOffset || { x: 0, y: 0 };
    const target = { x: point.x - offset.x, y: point.y - offset.y };
    const edited = applyVertexEditToVertices(
      state.vertexEditBaseVertices,
      state.vertexEditIndex,
      target,
      {
        kind: state.vertexEditKind || 'polygon',
        snapLineAxis: state.snapLines !== false,
        pageWidth: PAGE_WIDTH,
        pageHeight: PAGE_HEIGHT
      }
    );
    state.vertexEditCurrentVertices = edited.vertices;
    state.vertexEditSnapAxis = edited.snappedAxis;
    stroke.points = rebuildShapeStrokePoints(state.vertexEditKind, edited.vertices);
    invalidateStrokeBBox(stroke);
    if (stroke._cacheCanvas) invalidateStrokeBitmap(stroke);
    state.selectionMoved = true;
    if (current && current.canvas) redrawSelectionOverlay(current);
    return;
  }

  if (state.resizeMode === 'rotate') {
    const center = state.resizePivot;
    const deltaAngle = computePureRotationDeltaAngle(center, state.resizeBaseAngle, point);
    state.resizeCurrentAngle = deltaAngle;
    const mCtx = _measureCtx(current);
    const transformed = computeRotatedSelectionItems({
      strokeSnapshots: state.initialStrokesSnapshot || [],
      textBoxSnapshots: state.initialTextBoxesSnapshot || [],
      center,
      deltaAngle,
      measureTextBoxHeight: (stb) => {
        const layout = layoutTextBox(mCtx, stb);
        return Math.max(24, stb.height || layout.height || 32);
      },
      pageWidth: PAGE_WIDTH,
      pageHeight: PAGE_HEIGHT
    });
    _applyTransformedStrokesInPlace(transformed.strokes);
    for (let i = 0; i < state.selectedTextBoxes.length; i++) {
      const tb = state.selectedTextBoxes[i];
      const nextTb = transformed.textBoxes[i];
      if (!tb || !nextTb) continue;
      tb.x = nextTb.x;
      tb.y = nextTb.y;
      tb.angle = nextTb.angle;
      tb._layoutCache = null;
    }
    state.selectionMoved = true;
    if (current && current.canvas) redrawSelectionOverlay(current);
    return;
  }

  // Modalità 'edge' (stiramento mono-asse) o 'corner' (scala proporzionale dall'angolo opposto)
  const offset = state.resizeOffset || { x: 0, y: 0 };
  const targetPoint = { x: point.x - offset.x, y: point.y - offset.y };
  const textSnap = state.initialTextBoxesSnapshot || [];
  const scaled = state.resizeMode === 'edge'
    ? computeAxisScaleFromEdge({
        handle: state.resizeHandle,
        pivot: state.resizePivot,
        anchor: state.resizeAnchor,
        targetPoint,
        strokeSnapshots: state.initialStrokesSnapshot || [],
        textBoxSnapshots: textSnap,
        pageWidth: PAGE_WIDTH,
        pageHeight: PAGE_HEIGHT
      })
    : computeUniformScaleFromCorner({
        pivot: state.resizePivot,
        anchor: state.resizeAnchor,
        targetPoint,
        strokeSnapshots: state.initialStrokesSnapshot || [],
        textBoxSnapshots: textSnap,
        pageWidth: PAGE_WIDTH,
        pageHeight: PAGE_HEIGHT
      });
  if (!scaled) return;

  state.resizeCurrentAngle = 0;
  _applyTransformedStrokesInPlace(scaled.strokes);

  const mCtx = _measureCtx(current);
  for (let i = 0; i < state.selectedTextBoxes.length; i++) {
    const tb = state.selectedTextBoxes[i];
    const nextTb = scaled.textBoxes[i];
    if (!tb || !nextTb) continue;
    tb.angle = nextTb.angle;
    tb.width = nextTb.width;
    tb.fontSize = nextTb.fontSize;
    tb._layoutCache = null;
    const layout = layoutTextBox(mCtx, tb);
    const h = Math.max(24, tb.height || layout.height || 32);
    const absCos = Math.abs(Math.cos(nextTb.angle));
    const absSin = Math.abs(Math.sin(nextTb.angle));
    const halfSpanX = Math.min(PAGE_WIDTH * 0.5, (absCos * tb.width + absSin * h) * 0.5);
    const halfSpanY = Math.min(PAGE_HEIGHT * 0.5, (absSin * tb.width + absCos * h) * 0.5);
    const clampedCx = Math.max(halfSpanX, Math.min(PAGE_WIDTH - halfSpanX, nextTb.cx));
    const clampedCy = Math.max(halfSpanY, Math.min(PAGE_HEIGHT - halfSpanY, nextTb.cy));
    tb.x = Math.round(clampedCx - tb.width * 0.5);
    tb.y = Math.round(clampedCy - h * 0.5);
  }

  state.selectionMoved = true;
  if (current && current.canvas) redrawSelectionOverlay(current);
}

function _flushResizeFrame() {
  _resizeRaf = null;
  const pt = _resizePendingPoint;
  const page = _resizePage;
  _resizePendingPoint = null;
  if (!pt || !state.isResizingSelection) return;
  _applyResizeNow(pt, page);
}

export function applyResizeSelection(point) {
  if (!state.isResizingSelection || !state.resizePivot) return;
  _resizePendingPoint = { x: point.x, y: point.y };
  _resizePage = _resolveSelectionPage();
  if (_resizeRaf === null) {
    _resizeRaf = requestAnimationFrame(_flushResizeFrame);
  }
}

export function endResizeSelection(pageData, wasMoved = false, { skipMenuReveal = false } = {}) {
  const pendingPt = _resizePendingPoint;
  const targetPage = pageData || _resizePage || _resolveSelectionPage();
  if (_resizeRaf !== null) {
    cancelAnimationFrame(_resizeRaf);
    _resizeRaf = null;
  }
  _resizePendingPoint = null;
  _resizePage = null;

  if (pendingPt && state.isResizingSelection) {
    _applyResizeNow(pendingPt, targetPage);
  }
  const finalMoved = !!(wasMoved || state.selectionMoved);

  _resetResizeStateFields();
  state.isDrawing = false;

  if (targetPage && targetPage.canvas) {
    _setCanvasCursor(targetPage, getDefaultCanvasCursorForTool(state.activeTool, {
      penEraserActive: !!state._penEraserActive
    }));
    // Ridisegna overlay per rimuovere il badge attivo e aggiornare eventuali maniglie forma
    redrawSelectionOverlay(targetPage);
  }
  _setSelectionMenuInteracting(false, { skipMenuReveal });
  if (finalMoved) {
    if (targetPage?.pageId) markPageDirty(targetPage.pageId);
    pushHistory();
    scheduleSave();
  }
  resetSelectionDragState();
}

export function previewSelectionColor(newColor) {
  if (!hasLassoSelection()) return;
  for (let i = 0; i < state.selectedStrokes.length; i++) {
    const s = state.selectedStrokes[i];
    s.color = newColor;
    setNonEnumerable(s, '_styleCache', null);
    invalidateStrokePacked(s);
    invalidateStrokeBitmap(s);
  }
  if (Array.isArray(state.selectedTextBoxes)) {
    for (let i = 0; i < state.selectedTextBoxes.length; i++) {
      const tb = state.selectedTextBoxes[i];
      if (tb) tb.color = newColor;
    }
  }
  const current = _resolveSelectionPage();
  if (current && current.canvas) {
    redrawSelectionOverlay(current);
  }
}

export function changeSelectionColor(newColor) {
  if (!hasLassoSelection()) return;
  previewSelectionColor(newColor);
  const current = _resolveSelectionPage();
  if (current) markPageDirty(current.pageId);
  scheduleSave();
  pushHistory();
}

export function previewSelectionWidth(newWidth) {
  if (state.selectedStrokes.length === 0) return;
  const w = parseInt(newWidth, 10);
  for (let i = 0; i < state.selectedStrokes.length; i++) {
    const s = state.selectedStrokes[i];
    s.size = w;
    setNonEnumerable(s, '_styleCache', null);
    invalidateStrokeBBox(s);
    invalidateStrokeBitmap(s);
  }
  const label = document.getElementById('selectionWidthValue');
  if (label) label.innerText = w;
  const current = _resolveSelectionPage();
  if (current && current.canvas) {
    redrawSelectionOverlay(current);
  }
}

export function changeSelectionWidth(newWidth) {
  if (state.selectedStrokes.length === 0) return;
  previewSelectionWidth(newWidth);
  const current = _resolveSelectionPage();
  if (current) markPageDirty(current.pageId);
  scheduleSave();
  pushHistory();
}

function _syncSelectionFontSizeUI() {
  const info = resolveSelectionFontSize(state.selectedTextBoxes);
  const label = document.getElementById('selectionFontSizeValue');
  if (label) {
    label.textContent = info.isMixed ? `~${info.fontSize}px` : `${info.fontSize}px`;
  }
  const decBtn = document.getElementById('selectionFontDecBtn');
  const incBtn = document.getElementById('selectionFontIncBtn');
  if (decBtn) decBtn.disabled = !info.isMixed && info.fontSize <= TEXT_FONT_SIZE_MIN;
  if (incBtn) incBtn.disabled = !info.isMixed && info.fontSize >= TEXT_FONT_SIZE_MAX;
}

export function stepSelectionFontSize(delta) {
  if (!Array.isArray(state.selectedTextBoxes) || state.selectedTextBoxes.length === 0) return false;
  const info = resolveSelectionFontSize(state.selectedTextBoxes);
  const nextSize = computeSteppedSelectionFontSize(info.fontSize, delta);

  const current = _resolveSelectionPage();
  const mCtx = _measureCtx(current);
  let changed = false;

  for (let i = 0; i < state.selectedTextBoxes.length; i++) {
    const tb = state.selectedTextBoxes[i];
    if (!tb) continue;
    if (tb.fontSize !== nextSize) changed = true;
    tb.fontSize = nextSize;
    tb._layoutCache = null;
    const layout = layoutTextBox(mCtx, tb);
    const w = Math.max(80, tb.width || 240);
    const h = Math.max(24, tb.height || layout.height || 32);
    tb.x = Math.max(8, Math.min(PAGE_WIDTH - w - 8, tb.x));
    tb.y = Math.max(8, Math.min(PAGE_HEIGHT - h - 8, tb.y));
  }

  _syncSelectionFontSizeUI();
  if (current && current.canvas) {
    redrawSelectionOverlay(current);
  }
  updateSelectionMenuPosition();

  if (changed) {
    if (current) markPageDirty(current.pageId);
    scheduleSave();
    pushHistory();
  }
  return true;
}

const _STYLE_SVG_ATTRS = {
  solid:        { dash: null,            width: '2' },
  dashed:       { dash: '6 4',           width: '2' },
  'dashed-large': { dash: '9 5',         width: '2' },
  dotted:       { dash: '0.1 5',         width: '2.5' },
  'dash-dot':   { dash: '6 3 0.1 3',     width: '2' }
};

function _syncSelectionStyleUI() {
  const info = resolveSelectionStrokeStyle(state.selectedStrokes);
  const menu = document.getElementById('selectionMenu');
  if (menu) {
    menu.querySelectorAll('[data-selection-style-only]').forEach(el => {
      el.classList.toggle('hidden', !info.hasStyleCapable);
    });
  }

  const previewWrap = document.getElementById('selectionStylePreview');
  const previewLine = document.getElementById('selectionStylePreviewLine');
  if (previewWrap) {
    previewWrap.classList.toggle('is-mixed', info.isMixed);
  }
  if (previewLine) {
    const spec = _STYLE_SVG_ATTRS[info.style] || _STYLE_SVG_ATTRS.solid;
    previewLine.setAttribute('stroke-width', spec.width);
    if (spec.dash) {
      previewLine.setAttribute('stroke-dasharray', spec.dash);
    } else {
      previewLine.removeAttribute('stroke-dasharray');
    }
  }

  const popover = document.getElementById('selectionStylePopover');
  if (popover) {
    popover.querySelectorAll('.selection-style-option').forEach(btn => {
      const isActive = info.activeStyle !== null && btn.dataset.selectionStyle === info.activeStyle;
      btn.classList.toggle('active', isActive);
    });
  }
  return info;
}

export function isSelectionStylePopoverOpen() {
  const popover = document.getElementById('selectionStylePopover');
  return !!(popover && !popover.classList.contains('hidden'));
}

export function repositionSelectionStylePopover() {
  const popover = document.getElementById('selectionStylePopover');
  const trigger = document.getElementById('selectionStyleBtn');
  if (!popover || !trigger || popover.classList.contains('hidden')) return;
  const triggerRect = trigger.getBoundingClientRect();
  if (!triggerRect || (triggerRect.width === 0 && triggerRect.height === 0)) return;
  const pos = computeSelectionStylePopoverPosition({
    triggerRect,
    popoverWidth: popover.offsetWidth || 204,
    popoverHeight: popover.offsetHeight || 42,
    viewportRect: getVisualViewportRect(),
    minTop: getEditorTopObstructionBottom()
  });
  popover.style.left = `${pos.left}px`;
  popover.style.top = `${pos.top}px`;
}

export function hideSelectionStylePopover() {
  const popover = document.getElementById('selectionStylePopover');
  if (popover) popover.classList.add('hidden');
  document.getElementById('selectionStyleBtn')?.setAttribute('aria-expanded', 'false');
}

export function showSelectionStylePopover() {
  const popover = document.getElementById('selectionStylePopover');
  const trigger = document.getElementById('selectionStyleBtn');
  if (!popover || !trigger) return;
  const info = _syncSelectionStyleUI();
  if (!info.hasStyleCapable) return;
  popover.classList.remove('hidden');
  trigger.setAttribute('aria-expanded', 'true');
  repositionSelectionStylePopover();
}

export function toggleSelectionStylePopover() {
  if (isSelectionStylePopoverOpen()) {
    hideSelectionStylePopover();
  } else {
    showSelectionStylePopover();
  }
}

export function changeSelectionStyle(newStyle) {
  if (state.selectedStrokes.length === 0 || !isValidSelectionStrokeStyle(newStyle)) return false;
  const result = applyStyleToStrokes(state.selectedStrokes, newStyle, {
    onInvalidate: (s) => {
      setNonEnumerable(s, '_styleCache', null);
      invalidateStrokePacked(s);
      invalidateStrokeBitmap(s);
    }
  });
  if (result.updatedCount === 0) return false;

  _syncSelectionStyleUI();
  const current = _resolveSelectionPage();
  if (current && current.canvas) {
    redrawSelectionOverlay(current);
  }
  if (result.changed) {
    if (current) markPageDirty(current.pageId);
    scheduleSave();
    pushHistory();
  }
  return true;
}

export function deleteSelection() {
  const current = _resolveSelectionPage();
  if (!current || !hasLassoSelection()) return false;

  _cancelResizeFrame();
  resetSelectionDragState();

  const dirtyRect = _getSelectionDirtyRect(state.selectedStrokes, state.selectedTextBoxes);

  if (state.selectedStrokes.length > 0) {
    const strokeSet = new Set(state.selectedStrokes);
    current.strokes = current.strokes.filter(s => !strokeSet.has(s));
  }
  if (state.selectedTextBoxes.length > 0 && Array.isArray(current.textBoxes)) {
    const textSet = new Set(state.selectedTextBoxes);
    current.textBoxes = current.textBoxes.filter(tb => !textSet.has(tb));
  }

  _selectionPageId = null;
  state.selectedStrokes = [];
  state.selectedTextBoxes = [];
  state.initialStrokesSnapshot = null;
  state.initialTextBoxesSnapshot = null;
  hideSelectionMenu();
  if (current.canvas) {
    redrawPageCanvas(current, state.isDarkMode, dirtyRect ? { dirtyRect } : {});
    clearOverlay(current);
  }
  markPageDirty(current.pageId);
  scheduleSave();
  pushHistory();
  _notifySelectionChanged();
  return true;
}

export const deleteSelectedStrokes = deleteSelection;

function _captureVisibleSelectionMenuRect() {
  const menu = document.getElementById('selectionMenu');
  if (!menu || menu.classList.contains('hidden')) return null;
  const r = menu.getBoundingClientRect();
  if (!r || r.width <= 0 || r.height <= 0) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

export function copySelection({ clearAfter = true, showPinnedPaste = clearAfter } = {}) {
  if (!hasLassoSelection()) return false;
  const prevMenuRect = showPinnedPaste ? _captureVisibleSelectionMenuRect() : null;
  const current = _resolveSelectionPage();
  _clipboard = {
    strokes: packStrokes(state.selectedStrokes),
    textBoxes: state.selectedTextBoxes.map(tb => _cloneTextBoxData(tb, false)),
    sourcePageId: current?.pageId || null,
    lastTargetPageId: null,
    targetPasteCount: 0,
    wasCut: false
  };
  if (clearAfter) {
    clearSelection({ dismissPinnedPaste: true });
    if (showPinnedPaste) {
      showPinnedPasteMenu({ prevMenuRect });
    }
  } else {
    _notifySelectionChanged();
  }
  return true;
}

export function cutSelection() {
  if (!hasLassoSelection()) return false;
  const prevMenuRect = _captureVisibleSelectionMenuRect();
  if (!copySelection({ clearAfter: false, showPinnedPaste: false })) return false;
  _clipboard.wasCut = true;
  _cancelResizeFrame();
  resetSelectionDragState();
  const current = _resolveSelectionPage();
  _selectionPageId = null;
  if (current) {
    const dirtyRect = _getSelectionDirtyRect(state.selectedStrokes, state.selectedTextBoxes);
    if (state.selectedStrokes.length > 0) {
      const strokeSet = new Set(state.selectedStrokes);
      current.strokes = current.strokes.filter(s => !strokeSet.has(s));
    }
    if (state.selectedTextBoxes.length > 0 && Array.isArray(current.textBoxes)) {
      const textSet = new Set(state.selectedTextBoxes);
      current.textBoxes = current.textBoxes.filter(tb => !textSet.has(tb));
    }
    state.selectedStrokes = [];
    state.selectedTextBoxes = [];
    if (current.canvas) {
      redrawPageCanvas(current, state.isDarkMode, dirtyRect ? { dirtyRect } : {});
      clearOverlay(current);
    }
    markPageDirty(current.pageId);
    scheduleSave();
    pushHistory();
  }
  showPinnedPasteMenu({ prevMenuRect });
  _notifySelectionChanged();
  return true;
}

function _computeItemsOffsetForPage(strokes, textBoxes, desiredDx, desiredDy) {
  const box = getSelectionBBoxFromItems(strokes, textBoxes, 0);
  if (!box) return { dx: 0, dy: 0 };

  let dx = desiredDx;
  let dy = desiredDy;
  if (box.maxX + dx > PAGE_WIDTH - DEFAULT_PAGE_MARGIN_PX) dx = (PAGE_WIDTH - DEFAULT_PAGE_MARGIN_PX) - box.maxX;
  if (box.minX + dx < DEFAULT_PAGE_MARGIN_PX) dx = DEFAULT_PAGE_MARGIN_PX - box.minX;
  if (box.maxY + dy > PAGE_HEIGHT - DEFAULT_PAGE_MARGIN_PX) dy = (PAGE_HEIGHT - DEFAULT_PAGE_MARGIN_PX) - box.maxY;
  if (box.minY + dy < DEFAULT_PAGE_MARGIN_PX) dy = DEFAULT_PAGE_MARGIN_PX - box.minY;
  return { dx, dy };
}

function _pasteItemsIntoPage(pageData, items, dx, dy, { atPoint = null } = {}) {
  if (!pageData || !items) return false;
  if (hasLassoSelection()) {
    clearSelection();
  }
  if (!pageData.canvas) pagePool.forceAssign(pageData.index);
  if (!Array.isArray(pageData.textBoxes)) pageData.textBoxes = [];

  _cancelResizeFrame();
  resetSelectionDragState();

  const clonedStrokes = unpackStrokes(items.strokes || []);
  const clonedTexts = (items.textBoxes || []).map(tb => _cloneTextBoxData(tb, true));
  let effectiveAtPoint = atPoint;
  if (!effectiveAtPoint && items.sourcePageId && pageData.pageId && items.sourcePageId !== pageData.pageId &&
      pageData.canvas) {
    const rawBBox = getSelectionBBoxFromItems(clonedStrokes, clonedTexts, 0);
    const canvasRect = getCanvasRect(pageData.canvas);
    const vpRect = getVisualViewportRect();
    const minTop = getEditorTopObstructionBottom();
    if (rawBBox && canvasRect && canvasRect.width > 0) {
      const scaleRatio = canvasRect.width / PAGE_WIDTH;
      const projectedRect = {
        left: canvasRect.left + (rawBBox.minX + dx) * scaleRatio,
        right: canvasRect.left + (rawBBox.maxX + dx) * scaleRatio,
        top: canvasRect.top + (rawBBox.minY + dy) * scaleRatio,
        bottom: canvasRect.top + (rawBBox.maxY + dy) * scaleRatio
      };
      if (!isRectVisibleInViewport({ rect: projectedRect, viewportRect: vpRect, minTop })) {
        const visLeft = Math.max(canvasRect.left, vpRect.left);
        const visRight = Math.min(canvasRect.right, vpRect.right);
        const visTop = Math.max(canvasRect.top, minTop);
        const visBottom = Math.min(canvasRect.bottom, vpRect.bottom);
        if (visRight > visLeft && visBottom > visTop) {
          effectiveAtPoint = getCanvasCoords({
            clientX: (visLeft + visRight) * 0.5,
            clientY: (visTop + visBottom) * 0.5
          }, pageData.canvas);
        }
      }
    }
  }

  let clampedDx;
  let clampedDy;
  if (effectiveAtPoint && Number.isFinite(effectiveAtPoint.x) && Number.isFinite(effectiveAtPoint.y)) {
    const bbox = getSelectionBBoxFromItems(clonedStrokes, clonedTexts, 0);
    const delta = computeCenterPasteDelta({
      bbox,
      atPoint: effectiveAtPoint,
      pageWidth: PAGE_WIDTH,
      pageHeight: PAGE_HEIGHT,
      margin: DEFAULT_PAGE_MARGIN_PX
    });
    clampedDx = delta.dx;
    clampedDy = delta.dy;
  } else {
    const offsetRes = _computeItemsOffsetForPage(clonedStrokes, clonedTexts, dx, dy);
    clampedDx = offsetRes.dx;
    clampedDy = offsetRes.dy;
  }

  for (let i = 0; i < clonedStrokes.length; i++) {
    const s = clonedStrokes[i];
    const pts = s.points;
    for (let j = 0; j < pts.length; j++) {
      pts[j].x = Math.max(0, Math.min(PAGE_WIDTH, pts[j].x + clampedDx));
      pts[j].y = Math.max(0, Math.min(PAGE_HEIGHT, pts[j].y + clampedDy));
    }
    invalidateStrokeBBox(s);
    pageData.strokes.push(s);
  }
  for (let i = 0; i < clonedTexts.length; i++) {
    const tb = clonedTexts[i];
    const h = Math.max(24, tb.height || 32);
    const angle = normalizeTextBoxAngle(tb.angle);
    tb.angle = angle;
    const absCos = Math.abs(Math.cos(angle));
    const absSin = Math.abs(Math.sin(angle));
    const halfSpanX = Math.min(PAGE_WIDTH * 0.5 - 8, (absCos * tb.width + absSin * h) * 0.5);
    const halfSpanY = Math.min(PAGE_HEIGHT * 0.5 - 8, (absSin * tb.width + absCos * h) * 0.5);
    const nextCx = tb.x + tb.width * 0.5 + clampedDx;
    const nextCy = tb.y + h * 0.5 + clampedDy;
    const clampedCx = Math.max(8 + halfSpanX, Math.min(PAGE_WIDTH - 8 - halfSpanX, nextCx));
    const clampedCy = Math.max(8 + halfSpanY, Math.min(PAGE_HEIGHT - 8 - halfSpanY, nextCy));
    tb.x = Math.round(clampedCx - tb.width * 0.5);
    tb.y = Math.round(clampedCy - h * 0.5);
    pageData.textBoxes.push(tb);
  }

  const activeChanged = state.activePageIndex !== pageData.index;
  if (activeChanged) {
    state.activePageIndex = pageData.index;
    emit('editor:page-count-changed');
    syncHistoryToPage();
    window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
      detail: { index: pageData.index, pageId: pageData.pageId }
    }));
  }

  state.selectedStrokes = clonedStrokes;
  state.selectedTextBoxes = clonedTexts;
  _selectionPageId = pageData.pageId || null;

  if (pageData.canvas) {
    redrawPageCanvas(pageData, state.isDarkMode);
    redrawSelectionOverlay(pageData);
  }
  showSelectionMenu();
  markPageDirty(pageData.pageId);
  scheduleSave();
  pushHistory();
  _notifySelectionChanged(state.activeTool !== 'lasso');
  return true;
}

export function pasteSelection(targetPage = null, { atPoint = null } = {}) {
  if (!hasLassoClipboard()) return false;
  const pageData = targetPage || state.pages[state.activePageIndex];
  if (!pageData) return false;

  if (atPoint && Number.isFinite(atPoint.x) && Number.isFinite(atPoint.y)) {
    _clipboard.lastTargetPageId = pageData.pageId || null;
    _clipboard.targetPasteCount = 1;
    return _pasteItemsIntoPage(pageData, _clipboard, 0, 0, { atPoint });
  }

  const offset = resolveClipboardPasteOffset({
    sourcePageId: _clipboard.sourcePageId,
    lastTargetPageId: _clipboard.lastTargetPageId,
    targetPageId: pageData.pageId || null,
    targetPasteCount: _clipboard.targetPasteCount || 0,
    wasCut: !!_clipboard.wasCut
  });
  _clipboard.lastTargetPageId = offset.nextLastTargetPageId;
  _clipboard.targetPasteCount = offset.nextTargetPasteCount;

  return _pasteItemsIntoPage(pageData, _clipboard, offset.dx, offset.dy);
}

export function duplicateSelection() {
  if (!hasLassoSelection()) return false;
  const current = _resolveSelectionPage();
  if (!current) return false;
  const snapshot = {
    strokes: packStrokes(state.selectedStrokes),
    textBoxes: state.selectedTextBoxes.map(tb => _cloneTextBoxData(tb, false))
  };
  return _pasteItemsIntoPage(current, snapshot, 20, 20);
}

function _positionPinnedPasteMenu() {
  const menu = document.getElementById('selectionMenu');
  if (!menu) return;
  const pos = clampPinnedPasteBarPosition({
    anchor: _pinnedBarAnchor,
    menuWidth: menu.offsetWidth || 128,
    menuHeight: menu.offsetHeight || 46,
    viewportRect: getVisualViewportRect(),
    minTop: getEditorTopObstructionBottom(),
    margin: 12
  });
  menu.dataset.placement = 'pinned';
  menu.style.transform = `translate3d(${pos.left}px, ${pos.top}px, 0)`;
}

function showPinnedPasteMenu({ prevMenuRect = null } = {}) {
  const menu = document.getElementById('selectionMenu');
  if (!menu || !hasLassoClipboard()) return false;
  _pinnedPasteMode = true;
  _menuActive = true;
  _menuInteractingHidden = false;
  hideSelectionStylePopover();

  menu.dataset.selectionMode = 'paste-pinned';
  menu.querySelectorAll('[data-selection-active-only]').forEach(el => el.classList.add('hidden'));
  menu.querySelectorAll('[data-selection-ink-only], [data-selection-text-only], [data-selection-single-text-only]')
    .forEach(el => el.classList.add('hidden'));
  menu.querySelectorAll('[data-selection-paste-only]').forEach(el => el.classList.remove('hidden'));

  const clearBtn = document.getElementById('clearSelectionBtn');
  if (clearBtn) {
    clearBtn.title = 'Chiudi barra incolla (Esc)';
    clearBtn.setAttribute('aria-label', 'Chiudi barra incolla');
  }

  menu.classList.remove('hidden');
  _pinnedBarAnchor = resolvePinnedPasteBarAnchor({
    prevMenuRect,
    menuWidth: menu.offsetWidth || 128,
    menuHeight: menu.offsetHeight || 46,
    viewportRect: getVisualViewportRect(),
    minTop: getEditorTopObstructionBottom(),
    margin: 12
  });
  _positionPinnedPasteMenu();
  return true;
}

function showSelectionMenu() {
  const menu = document.getElementById('selectionMenu');
  if (!menu) return;
  _pinnedPasteMode = false;
  _pinnedBarAnchor = null;
  _menuActive = true;
  _menuInteractingHidden = false;
  menu.classList.remove('hidden');

  menu.querySelectorAll('[data-selection-active-only]').forEach(el => el.classList.remove('hidden'));
  menu.querySelectorAll('[data-selection-paste-only]').forEach(el => el.classList.add('hidden'));

  const clearBtn = document.getElementById('clearSelectionBtn');
  if (clearBtn) {
    clearBtn.title = 'Deseleziona';
    clearBtn.setAttribute('aria-label', 'Deseleziona');
  }

  const menuState = resolveSelectionMenuMode(state.selectedStrokes, state.selectedTextBoxes);
  menu.dataset.selectionMode = menuState.mode;

  menu.querySelectorAll('[data-selection-ink-only]').forEach(el => {
    el.classList.toggle('hidden', !menuState.showInkControls);
  });
  menu.querySelectorAll('[data-selection-text-only]').forEach(el => {
    el.classList.toggle('hidden', !menuState.showTextControls);
  });
  menu.querySelectorAll('[data-selection-single-text-only]').forEach(el => {
    el.classList.toggle('hidden', !menuState.showSingleTextEdit);
  });

  if (!menuState.showInkControls) {
    hideSelectionStylePopover();
  }

  const colorInfo = resolveSelectionColor(state.selectedStrokes, state.selectedTextBoxes);
  const colorControl = document.getElementById('selectionColorControl');
  const colorPicker = document.getElementById('selectionColorPicker');
  const colorTitle = menuState.mode === 'text'
    ? 'Colore testo selezionato'
    : (menuState.mode === 'mixed' ? 'Colore selezione' : 'Colore tratti selezionati');
  if (colorControl) colorControl.title = colorTitle;
  if (colorPicker) {
    colorPicker.value = colorInfo.color;
    colorPicker.setAttribute('aria-label', colorTitle);
  }

  if (menuState.showInkControls) {
    const first = state.selectedStrokes[0];
    const widthSlider = document.getElementById('selectionWidthSlider');
    const widthValue = document.getElementById('selectionWidthValue');
    if (widthSlider) widthSlider.value = first.size || 3;
    if (widthValue) widthValue.innerText = first.size || 3;
    _syncSelectionStyleUI();
  } else if (menuState.showTextControls) {
    _syncSelectionFontSizeUI();
  }

  updateSelectionMenuPosition();
}

function _setSelectionMenuInteracting(interacting, { skipMenuReveal = false } = {}) {
  const menu = document.getElementById('selectionMenu');
  if (!menu) return;
  if (interacting) {
    _menuInteractingHidden = true;
    hideSelectionStylePopover();
    menu.classList.add('hidden');
  } else {
    _menuInteractingHidden = false;
    if (!skipMenuReveal && _menuActive && (hasLassoSelection() || isPinnedPasteMode())) {
      updateSelectionMenuPosition();
    }
  }
}

function hideSelectionMenu() {
  _menuActive = false;
  _menuInteractingHidden = false;
  _pinnedPasteMode = false;
  _pinnedBarAnchor = null;
  hideSelectionStylePopover();
  document.getElementById('selectionMenu')?.classList.add('hidden');
}

export function updateSelectionMenuPosition() {
  const menu = document.getElementById('selectionMenu');
  if (!menu || !_menuActive || _menuInteractingHidden) return;

  const barMode = resolveFloatingSelectionBarMode({
    hasSelection: hasLassoSelection(),
    pinnedPaste: _pinnedPasteMode,
    hasClipboard: hasLassoClipboard()
  });

  if (barMode === 'hidden') {
    hideSelectionStylePopover();
    menu.classList.add('hidden');
    return;
  }

  if (barMode === 'paste-pinned') {
    menu.classList.remove('hidden');
    _positionPinnedPasteMenu();
    return;
  }

  const bbox = getVisualBoundingBox();
  const current = _resolveSelectionPage();
  if (!bbox || !current || !current.canvas) {
    hideSelectionStylePopover();
    menu.classList.add('hidden');
    return;
  }
  const rect = getCanvasRect(current.canvas);
  if (!rect || rect.width <= 0) return;
  const scaleRatio = rect.width / PAGE_WIDTH;
  const selectionRect = {
    left: rect.left + bbox.minX * scaleRatio,
    right: rect.left + bbox.maxX * scaleRatio,
    top: rect.top + bbox.minY * scaleRatio,
    bottom: rect.top + bbox.maxY * scaleRatio
  };
  const viewportRect = getVisualViewportRect();
  const minTop = getEditorTopObstructionBottom();
  if (!isRectVisibleInViewport({ rect: selectionRect, viewportRect, minTop })) {
    hideSelectionStylePopover();
    menu.classList.add('hidden');
    return;
  }

  menu.classList.remove('hidden');
  const pos = computeSelectionMenuPosition({
    selectionRect,
    menuWidth: menu.offsetWidth || 360,
    menuHeight: menu.offsetHeight || 46,
    viewportRect,
    minTop,
    gap: 18,
    bottomGap: 48
  });
  menu.dataset.placement = pos.placement;
  menu.style.transform = `translate3d(${pos.left}px, ${pos.top}px, 0)`;
  if (isSelectionStylePopoverOpen()) {
    repositionSelectionStylePopover();
  }
}

function _ensurePasteContextMenuBindings() {
  if (_pasteContextBindingsDone) return;
  const menu = document.getElementById('pasteContextMenu');
  const btn = document.getElementById('contextPasteHereBtn');
  if (!menu || !btn) return;
  _pasteContextBindingsDone = true;

  menu.addEventListener('pointerdown', (e) => e.stopPropagation());
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const target = _pasteContextTarget;
    hidePasteContextMenu();
    if (!target || !hasLassoClipboard()) return;
    const targetPage =
      state.pages.find(p => p && p.pageId === target.pageId) ||
      target.pageData ||
      state.pages[state.activePageIndex];
    if (!targetPage) return;
    pasteSelection(targetPage, { atPoint: target.point });
  });
}

export function isPasteContextMenuOpen() {
  const menu = document.getElementById('pasteContextMenu');
  return Boolean(menu && !menu.classList.contains('hidden'));
}

export function hidePasteContextMenu() {
  const menu = document.getElementById('pasteContextMenu');
  if (menu) menu.classList.add('hidden');
  _pasteContextTarget = null;
}

export function showPasteContextMenu({ clientX, clientY, pageData, canvasPoint = null } = {}) {
  if (!hasLassoClipboard() || !pageData) return false;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;

  _ensurePasteContextMenuBindings();
  const menu = document.getElementById('pasteContextMenu');
  if (!menu) return false;

  if (isSelectionStylePopoverOpen()) hideSelectionStylePopover();

  let pt = canvasPoint;
  if (!pt) {
    const refEl = pageData.canvas || pageData.wrapper;
    if (refEl) {
      pt = getCanvasCoords({ clientX, clientY }, refEl);
    }
  }
  if (!pt) return false;

  _pasteContextTarget = {
    pageData,
    pageId: pageData.pageId || null,
    point: pt
  };

  menu.classList.remove('hidden');
  const pos = computeAnchoredPosition({
    triggerRect: {
      left: clientX,
      right: clientX,
      top: clientY,
      bottom: clientY,
      width: 0
    },
    menuWidth: menu.offsetWidth || 132,
    menuHeight: menu.offsetHeight || 42,
    viewportRect: getVisualViewportRect(),
    align: 'center',
    preferAbove: true,
    gap: 10,
    bottomGap: 10,
    margin: 12,
    minTop: getEditorTopObstructionBottom()
  });
  menu.dataset.placement = pos.placement;
  menu.style.transform = `translate3d(${pos.left}px, ${pos.top}px, 0)`;
  return true;
}

export function canStartLassoDragOnTouch(e) {
  if (state.activeTool !== 'lasso' || !hasLassoSelection()) return false;
  const current = _resolveSelectionPage();
  if (!current || !current.canvas) return false;
  const shapeGeo = getActiveEditableShapeGeometry();
  const visualBBox = getVisualBoundingBox(null, shapeGeo);
  if (!visualBBox && !shapeGeo) return false;
  const rect = getCanvasRect(current.canvas);
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    return false;
  }
  const pt = getCanvasCoords(e, current.canvas);
  return !!hitTestHandle(pt, visualBBox, shapeGeo) ||
    isPointInActiveSelectionBody(pt, visualBBox, shapeGeo);
}

export function updateCursorForSelection(e, pageData) {
  if (!pageData || !pageData.canvas) return;
  const fallbackCursor = getDefaultCanvasCursorForTool(state.activeTool, {
    penEraserActive: !!state._penEraserActive
  });
  if (state.activeTool !== 'lasso' || !hasLassoSelection()) {
    _setCanvasCursor(pageData, fallbackCursor);
    return;
  }
  const rect = getCanvasRect(pageData.canvas);
  const point = {
    x: (e.clientX - rect.left) * (PAGE_WIDTH / rect.width),
    y: (e.clientY - rect.top) * (PAGE_HEIGHT / rect.height)
  };
  const shapeGeo = getActiveEditableShapeGeometry();
  const visualBBox = getVisualBoundingBox(null, shapeGeo);
  const handle = hitTestHandle(point, visualBBox, shapeGeo);
  if (handle) _setCanvasCursor(pageData, _getSelectionCursorForHandle(handle, false));
  else if (isPointInActiveSelectionBody(point, visualBBox, shapeGeo)) _setCanvasCursor(pageData, 'move');
  else _setCanvasCursor(pageData, fallbackCursor);
}

// ============================================================
// TOOL LAZO (begin / move / end)
// ============================================================

function _cancelLassoFrame() {
  if (_lassoRaf !== null) {
    cancelAnimationFrame(_lassoRaf);
    _lassoRaf = null;
  }
  _lassoRafPage = null;
}

export function flushLassoFrame(pageData = null) {
  if (_lassoRaf === null) return;
  cancelAnimationFrame(_lassoRaf);
  _lassoRaf = null;
  const target = pageData || _lassoRafPage;
  _lassoRafPage = null;
  if (target && target.canvas && state.lassoPath.length >= 2) {
    drawLassoIncrementalOnOverlay(target);
  }
}

export function beginLasso(pageData, point) {
  const shapeGeo = getActiveEditableShapeGeometry();
  const visualBBox = getVisualBoundingBox(null, shapeGeo);
  if (visualBBox || shapeGeo) {
    const handle = hitTestHandle(point, visualBBox, shapeGeo);
    if (handle) {
      startResizeSelection(handle, point);
      return 'resize';
    }
    if (isPointInActiveSelectionBody(point, visualBBox, shapeGeo)) {
      beginSelectionDrag(point, pageData);
      return 'drag';
    }
  }
  clearSelection();
  state.isDrawing = true;
  state.lassoPath = [{ x: point.x, y: point.y, pressure: point.pressure }];
  clearOverlay(pageData);
  return 'lasso';
}

export function moveLasso(pageData, e) {
  if (!pageData || !pageData.canvas) return;
  const lp = getCanvasCoords(e, pageData.canvas);
  if (state.lassoMode === 'rect') {
    if (state.lassoPath.length >= 2) {
      state.lassoPath[1] = { x: lp.x, y: lp.y, pressure: lp.pressure };
    } else {
      state.lassoPath.push({ x: lp.x, y: lp.y, pressure: lp.pressure });
    }
    _lassoRafPage = pageData;
    if (_lassoRaf === null) {
      _lassoRaf = requestAnimationFrame(() => {
        _lassoRaf = null;
        const target = _lassoRafPage;
        _lassoRafPage = null;
        if (target && target.canvas) drawLassoIncrementalOnOverlay(target);
      });
    }
  } else {
    state.lassoPath.push({ x: lp.x, y: lp.y, pressure: lp.pressure });
    drawLassoIncrementalOnOverlay(pageData);
  }
}

export function endLasso(pageData) {
  flushLassoFrame(pageData);
  if (state.lassoMode === 'rect') {
    if (state.lassoPath.length >= 2) {
      const dx = Math.abs(state.lassoPath[1].x - state.lassoPath[0].x);
      const dy = Math.abs(state.lassoPath[1].y - state.lassoPath[0].y);
      if (dx >= 6 || dy >= 6) {
        selectStrokesInsideLasso(pageData);
        return;
      }
    }
    state.lassoPath = [];
    clearOverlay(pageData);
    return;
  }

  if (state.lassoPath.length > 5) selectStrokesInsideLasso(pageData);
  else { state.lassoPath = []; clearOverlay(pageData); }
}

// ============================================================
// SELECTION DRAG (delegato a lasso-drag.js)
// ============================================================

const _dragCtrl = createLassoDragController({
  setSelectionMenuInteracting: _setSelectionMenuInteracting,
  setCanvasCursor: _setCanvasCursor
});

export function resetSelectionDragState() {
  _dragCtrl.reset();
}

export function beginSelectionDrag(point, pageData) {
  _dragCtrl.begin(point, pageData);
}

export function moveSelectionDrag(pageData, rawPoint) {
  _dragCtrl.move(pageData, rawPoint);
}

export function endSelectionDrag(pageData, wasMoved, opts = {}) {
  _dragCtrl.end(pageData, wasMoved, opts);
}