/**
 * @module features/tools/lasso-overlay
 *
 * Geometria bounding box / maniglie della selezione lazo e rendering
 * dell'overlay selezione (percorso lazo, cornici, 4 angoli di scala,
 * maniglia di rotazione dedicata, vertici forme geometriche, badge e preview).
 */

import { state, viewport } from '../../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, isPaperDark, roundRect } from '../../render/canvas-helpers.js';
import { getSelectionBBoxFromItems, getTextBoxCorners } from '../../render/stroke-geometry.js';
import { clearOverlay, markOverlayDirty } from '../../render/canvas-overlay.js';
import { drawTextBoxOnCanvas } from '../../render/text-box-render.js';
import { drawStrokeWithCache } from '../../render/render.js';
import { computeLineAngleDegrees } from '../shapes/line-snap.js';
import {
  CORNER_HANDLES,
  EDGE_HANDLES,
  detectEditableShapeGeometry,
  getShapeSelectionFrameBox,
  getSelectionControlsLayout,
  hitTestSelectionControlAtScale,
  isPointInSelectionDragArea,
  getBBoxCenter
} from './selection-shape-edit.js';

export function getSelectionBoundingBox(includePad = true) {
  const pad = includePad ? 12 / viewport.scale : 0;
  return getSelectionBBoxFromItems(state.selectedStrokes, state.selectedTextBoxes, pad);
}

export function hasLassoSelectionItems() {
  return (state.selectedStrokes.length > 0) ||
    (Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0);
}

export function getActiveEditableShapeGeometry() {
  if (state.isResizingSelection &&
      state.resizeMode === 'vertex' &&
      state.vertexEditKind &&
      Array.isArray(state.vertexEditCurrentVertices)) {
    return {
      kind: state.vertexEditKind,
      closed: state.vertexEditKind !== 'line',
      vertices: state.vertexEditCurrentVertices
    };
  }
  return detectEditableShapeGeometry(state.selectedStrokes, state.selectedTextBoxes);
}

export function getVisualBoundingBoxFromReal(real, scale = 1) {
  if (!real) return null;
  const safeScale = Math.max(0.05, scale || 1);
  const minSize = 40 / safeScale;
  const cx = (real.minX + real.maxX) / 2;
  const cy = (real.minY + real.maxY) / 2;
  let { minX, maxX, minY, maxY } = real;
  if (real.width < minSize)  { minX = cx - minSize / 2; maxX = cx + minSize / 2; }
  if (real.height < minSize) { minY = cy - minSize / 2; maxY = cy + minSize / 2; }
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

export function getVisualBoundingBox(realBBox = null, shapeGeo = null) {
  const real = realBBox || getSelectionBoundingBox(false);
  if (!real) return null;
  const geo = shapeGeo !== undefined ? shapeGeo : getActiveEditableShapeGeometry();
  if (geo && geo.closed) {
    return getShapeSelectionFrameBox(real, viewport.scale, geo);
  }
  return getVisualBoundingBoxFromReal(real, viewport.scale);
}

export function isPointInBBox(pt, bbox) {
  if (!pt || !bbox) return false;
  return pt.x >= bbox.minX && pt.x <= bbox.maxX && pt.y >= bbox.minY && pt.y <= bbox.maxY;
}

export function getHandlePositions(bbox) {
  if (!bbox) return {};
  return {
    nw: { x: bbox.minX, y: bbox.minY },
    ne: { x: bbox.maxX, y: bbox.minY },
    sw: { x: bbox.minX, y: bbox.maxY },
    se: { x: bbox.maxX, y: bbox.maxY }
  };
}

export function getEdgeHandlePositions(bbox) {
  if (!bbox) return {};
  const cx = (bbox.minX + bbox.maxX) * 0.5;
  const cy = (bbox.minY + bbox.maxY) * 0.5;
  return {
    n: { x: cx, y: bbox.minY },
    s: { x: cx, y: bbox.maxY },
    w: { x: bbox.minX, y: cy },
    e: { x: bbox.maxX, y: cy }
  };
}

export function hitTestHandleAtScale(point, visualBBox, scale = 1, shapeGeo = null) {
  if (!point || (!visualBBox && !shapeGeo)) return null;
  const controls = getSelectionControlsLayout({
    frameBox: visualBBox,
    scale,
    shapeGeo
  });
  return hitTestSelectionControlAtScale(point, controls, scale);
}

export function hitTestHandle(point, visualBBox, shapeGeo = undefined) {
  const geo = shapeGeo !== undefined ? shapeGeo : getActiveEditableShapeGeometry();
  return hitTestHandleAtScale(point, visualBBox, viewport.scale, geo);
}

export function isPointInActiveSelectionBody(point, visualBBox = null, shapeGeo = undefined) {
  const geo = shapeGeo !== undefined ? shapeGeo : getActiveEditableShapeGeometry();
  const frameBox = visualBBox || getVisualBoundingBox(null, geo);
  return isPointInSelectionDragArea(point, {
    frameBox,
    visualBBox: frameBox,
    shapeGeo: geo,
    scale: viewport.scale
  });
}

export function findClosestPointInItems(target, strokes = [], textBoxes = []) {
  if (!target) return null;
  let closest = null;
  let minDist = Infinity;
  if (Array.isArray(strokes)) {
    for (let sIdx = 0; sIdx < strokes.length; sIdx++) {
      const stroke = strokes[sIdx];
      if (!stroke || !Array.isArray(stroke.points)) continue;
      for (let i = 0; i < stroke.points.length; i++) {
        const p = stroke.points[i];
        const d = Math.hypot(p.x - target.x, p.y - target.y);
        if (d < minDist) { minDist = d; closest = { x: p.x, y: p.y }; }
      }
    }
  }
  if (Array.isArray(textBoxes)) {
    for (let tIdx = 0; tIdx < textBoxes.length; tIdx++) {
      const tb = textBoxes[tIdx];
      if (!tb) continue;
      const corners = getTextBoxCorners(tb);
      for (let i = 0; i < corners.length; i++) {
        const c = corners[i];
        const d = Math.hypot(c.x - target.x, c.y - target.y);
        if (d < minDist) { minDist = d; closest = c; }
      }
    }
  }
  return closest;
}

export function findClosestPointInSelection(target) {
  return findClosestPointInItems(target, state.selectedStrokes, state.selectedTextBoxes);
}

function _drawCornerGrip(ctx, p, scale, accent, isActive) {
  const half = 4.2 / scale;
  const r = 1.8 / scale;
  ctx.save();
  ctx.fillStyle = isActive ? accent : '#ffffff';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.6 / scale;
  roundRect(ctx, p.x - half, p.y - half, half * 2, half * 2, r);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function _drawEdgeGrip(ctx, p, name, scale, accent, isActive) {
  const horizontal = name === 'n' || name === 's';
  const halfW = (horizontal ? 6.2 : 2.3) / scale;
  const halfH = (horizontal ? 2.3 : 6.2) / scale;
  const r = 2.3 / scale;
  ctx.save();
  ctx.fillStyle = isActive ? accent : '#ffffff';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5 / scale;
  roundRect(ctx, p.x - halfW, p.y - halfH, halfW * 2, halfH * 2, r);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function _drawVertexGrip(ctx, p, scale, accent, isActive, isSnapped) {
  const r = (isActive ? 6.2 : 5.4) / scale;
  const fillCol = isSnapped ? '#10b981' : (isActive ? '#1d4ed8' : accent);
  ctx.save();
  ctx.fillStyle = fillCol;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2 / scale;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function _drawRotationGrip(ctx, anchor, pos, scale, accent, isActive) {
  const r = 9.5 / scale;
  ctx.save();
  if (anchor && pos) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.25 / scale;
    ctx.setLineDash([3 / scale, 2.5 / scale]);
    ctx.beginPath();
    ctx.moveTo(anchor.x, anchor.y);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.fillStyle = isActive ? accent : (state.isDarkMode ? '#1e293b' : '#ffffff');
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.6 / scale;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Curved arrow icon inside rotation knob
  const iconR = 4.6 / scale;
  const startA = -Math.PI * 0.72;
  const endA = Math.PI * 0.55;
  ctx.strokeStyle = isActive ? '#ffffff' : accent;
  ctx.fillStyle = isActive ? '#ffffff' : accent;
  ctx.lineWidth = 1.4 / scale;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, iconR, startA, endA);
  ctx.stroke();

  const ax = pos.x + Math.cos(endA) * iconR;
  const ay = pos.y + Math.sin(endA) * iconR;
  const tx = -Math.sin(endA);
  const ty = Math.cos(endA);
  const nx = Math.cos(endA);
  const ny = Math.sin(endA);
  const tipLen = 2.6 / scale;
  ctx.beginPath();
  ctx.moveTo(ax + tx * tipLen * 0.7, ay + ty * tipLen * 0.7);
  ctx.lineTo(ax - tx * tipLen * 0.6 + nx * tipLen * 0.9, ay - ty * tipLen * 0.6 + ny * tipLen * 0.9);
  ctx.lineTo(ax - tx * tipLen * 0.6 - nx * tipLen * 0.9, ay - ty * tipLen * 0.6 - ny * tipLen * 0.9);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function drawSelectionHandles(ctx, visualBBox, shapeGeo = null) {
  const scale = viewport.scale;
  const accent = state.isDarkMode ? '#818cf8' : '#2563eb';
  const controls = getSelectionControlsLayout({
    frameBox: visualBBox,
    scale,
    shapeGeo
  });
  if (!controls) return;

  ctx.save();
  if (controls.edges) {
    for (const name of EDGE_HANDLES) {
      const p = controls.edges[name];
      if (!p) continue;
      _drawEdgeGrip(ctx, p, name, scale, accent, state.isResizingSelection && state.resizeHandle === name);
    }
  }
  for (const name of CORNER_HANDLES) {
    const p = controls.corners[name];
    if (!p) continue;
    _drawCornerGrip(ctx, p, scale, accent, state.isResizingSelection && state.resizeHandle === name);
  }

  if (controls.rotate) {
    const isRotating = state.isResizingSelection && state.resizeMode === 'rotate';
    if (isRotating && state.resizePivot) {
      const center = state.resizePivot;
      ctx.save();
      ctx.strokeStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.55)' : 'rgba(37, 99, 235, 0.45)';
      ctx.lineWidth = 1.1 / scale;
      ctx.setLineDash([3 / scale, 3 / scale]);
      ctx.beginPath();
      ctx.moveTo(center.x, center.y);
      ctx.lineTo(controls.rotate.x, controls.rotate.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(center.x, center.y, 3.2 / scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    _drawRotationGrip(ctx, controls.rotateAnchor, controls.rotate, scale, accent, isRotating);
  }

  if (Array.isArray(controls.vertices) && controls.vertices.length > 0) {
    for (let i = 0; i < controls.vertices.length; i++) {
      const v = controls.vertices[i];
      const isActive = state.isResizingSelection && state.resizeMode === 'vertex' && state.vertexEditIndex === i;
      const isSnapped = isActive && shapeGeo?.kind === 'line' && state.vertexEditSnapAxis != null;
      _drawVertexGrip(ctx, v, scale, accent, isActive, isSnapped);
    }
  }

  if (state.isResizingSelection) {
    const realBBox = getSelectionBoundingBox(false);
    const badgeBox = visualBBox || realBBox;
    if (state.resizeMode === 'rotate') {
      const deg = Math.round(state.resizeCurrentAngle * 180 / Math.PI);
      const formatted = deg > 0 ? `+${deg}°` : `${deg}°`;
      if (badgeBox) drawSelectionBadge(ctx, badgeBox, formatted);
    } else if (state.resizeMode === 'vertex' && shapeGeo?.kind === 'line' && shapeGeo.vertices.length === 2) {
      const [a, b] = shapeGeo.vertices;
      const len = Math.round(Math.hypot(b.x - a.x, b.y - a.y));
      const angleDeg = computeLineAngleDegrees(a, b, state.lineAngleOrigin);
      const isSnapped = state.vertexEditSnapAxis != null;
      const label = `${len}px · ${angleDeg}°`;
      if (badgeBox) {
        drawSelectionBadge(ctx, badgeBox, label, isSnapped ? 'rgba(16, 185, 129, 0.94)' : null);
      }
    } else if (realBBox && badgeBox) {
      drawSelectionBadge(ctx, badgeBox, `${Math.round(realBBox.width)} × ${Math.round(realBBox.height)} px`);
    }
  }
  ctx.restore();
}

export function drawSelectionBadge(ctx, bbox, label, fillOverride = null) {
  if (!label || !bbox) return;
  const scale = viewport.scale;
  const midX = bbox.minX + bbox.width / 2;
  const by = Math.max(6 / scale, bbox.minY - 32 / scale);
  ctx.save();
  ctx.font = `600 ${12 / scale}px Inter, system-ui, sans-serif`;
  const textW = ctx.measureText(label).width;
  const padX = 8 / scale;
  const badgeW = textW + padX * 2;
  const badgeH = 22 / scale;
  ctx.fillStyle = fillOverride || 'rgba(15, 23, 42, 0.9)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1 / scale;
  roundRect(ctx, midX - badgeW / 2, by, badgeW, badgeH, 8 / scale);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(label, midX, by + badgeH / 2 + 0.5 / scale);
  ctx.restore();
}

export function drawLassoIncrementalOnOverlay(pageData) {
  if (!pageData.overlayCtx) return;
  if (state.activeTool !== 'lasso') return;
  const n = state.lassoPath.length;
  if (n < 2) return;
  markOverlayDirty(pageData);
  const octx = pageData.overlayCtx;
  const dpr = pageData.overlayDpr || pageData.dpr || 1;

  if (state.lassoMode === 'rect') {
    const p0 = state.lassoPath[0];
    const p1 = state.lassoPath[n - 1];
    const minX = Math.min(p0.x, p1.x);
    const minY = Math.min(p0.y, p1.y);
    const w = Math.abs(p1.x - p0.x);
    const h = Math.abs(p1.y - p0.y);
    octx.save();
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, pageData.overlayCanvas.width, pageData.overlayCanvas.height);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.fillStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.08)' : 'rgba(79, 70, 229, 0.06)';
    octx.strokeStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.9)' : 'rgba(79, 70, 229, 0.85)';
    octx.lineWidth = 1.35;
    octx.setLineDash([5, 4]);
    octx.fillRect(minX, minY, w, h);
    octx.strokeRect(minX, minY, w, h);
    octx.restore();
    return;
  }

  const p1 = state.lassoPath[n - 2];
  const p2 = state.lassoPath[n - 1];
  octx.save();
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.strokeStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.85)' : 'rgba(79, 70, 229, 0.78)';
  octx.lineWidth = 1.25;
  octx.lineCap = 'round';
  octx.setLineDash([4, 4]);
  octx.beginPath(); octx.moveTo(p1.x, p1.y); octx.lineTo(p2.x, p2.y); octx.stroke();
  octx.restore();
}

function _shiftShapeGeo(shapeGeo, dx, dy) {
  if (!shapeGeo || (!dx && !dy)) return shapeGeo;
  return {
    ...shapeGeo,
    vertices: shapeGeo.vertices.map(v => ({ x: v.x + dx, y: v.y + dy }))
  };
}

export function drawSelectionBBoxOnOverlay(pageData, overrideVisualBBox = null, dragOffset = null) {
  if (!pageData.overlayCtx) return;
  let shapeGeo = getActiveEditableShapeGeometry();
  if (dragOffset && shapeGeo) {
    shapeGeo = _shiftShapeGeo(shapeGeo, dragOffset.dx || 0, dragOffset.dy || 0);
  }
  let visualBBox = overrideVisualBBox;
  if (!visualBBox) {
    const hasStrokes = state.selectedStrokes.length > 0;
    const hasText = Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0;
    if (!hasStrokes && !hasText) return;
    visualBBox = getVisualBoundingBox(null, shapeGeo);
  }
  if (!visualBBox && !shapeGeo) return;
  markOverlayDirty(pageData);
  const octx = pageData.overlayCtx;
  const dpr = pageData.overlayDpr || pageData.dpr || 1;
  const scale = viewport.scale;
  const strokeCol = state.isDarkMode ? 'rgba(129, 140, 248, 0.78)' : 'rgba(37, 99, 235, 0.65)';
  const fillCol = state.isDarkMode ? 'rgba(129, 140, 248, 0.045)' : 'rgba(37, 99, 235, 0.03)';
  octx.save();
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (shapeGeo && shapeGeo.kind === 'line' && shapeGeo.vertices.length === 2) {
    const [a, b] = shapeGeo.vertices;
    octx.strokeStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.35)' : 'rgba(37, 99, 235, 0.25)';
    octx.lineWidth = Math.max(6 / scale, 4);
    octx.lineCap = 'round';
    octx.beginPath();
    octx.moveTo(a.x, a.y);
    octx.lineTo(b.x, b.y);
    octx.stroke();
  } else if (visualBBox) {
    octx.fillStyle = fillCol;
    octx.strokeStyle = strokeCol;
    octx.lineWidth = 1 / scale;
    roundRect(octx, visualBBox.minX, visualBBox.minY, visualBBox.width, visualBBox.height, 4 / scale);
    octx.fill();
    octx.stroke();
  }

  const realBBox = visualBBox || {
    minX: Math.min(...shapeGeo.vertices.map(v => v.x)),
    maxX: Math.max(...shapeGeo.vertices.map(v => v.x)),
    minY: Math.min(...shapeGeo.vertices.map(v => v.y)),
    maxY: Math.max(...shapeGeo.vertices.map(v => v.y)),
    width: 0,
    height: 0
  };
  if (realBBox && realBBox.width === 0 && shapeGeo?.kind === 'line') {
    realBBox.width = realBBox.maxX - realBBox.minX;
    realBBox.height = realBBox.maxY - realBBox.minY;
  }

  drawSelectionHandles(octx, visualBBox || realBBox, shapeGeo);
  octx.restore();
}

export function redrawSelectionOverlay(pageData, opts = null) {
  clearOverlay(pageData);
  const hasStrokes = state.selectedStrokes.length > 0;
  const hasText = Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0;
  if (!hasStrokes && !hasText) return;
  const octx = pageData.overlayCtx;
  if (octx) {
    markOverlayDirty(pageData);
    const dpr = pageData.overlayDpr || pageData.dpr || 1;
    const targetBuildDpr = Math.max(dpr, pageData.dpr || 1);
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    octx.save();
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (hasStrokes) {
      for (let i = 0; i < state.selectedStrokes.length; i++) {
        drawStrokeWithCache(octx, state.selectedStrokes[i], dpr, inkDark, false, targetBuildDpr);
      }
    }
    if (hasText) {
      for (let i = 0; i < state.selectedTextBoxes.length; i++) {
        const tb = state.selectedTextBoxes[i];
        if (tb) drawTextBoxOnCanvas(octx, tb, inkDark);
      }
    }
    octx.restore();
  }
  if (!opts || !opts.skipBBox) {
    drawSelectionBBoxOnOverlay(pageData);
  }
}

export { getBBoxCenter, PAGE_WIDTH, PAGE_HEIGHT };
