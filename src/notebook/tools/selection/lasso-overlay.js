/**
 * @module features/tools/lasso-overlay
 *
 * Geometria bounding box / maniglie della selezione lazo e rendering
 * dell'overlay selezione (percorso lazo, cornici, maniglie, badge e preview).
 */

import { state, viewport } from '../../../shared/core/state.js';
import { isPaperDark, roundRect } from '../../render/canvas-helpers.js';
import { getSelectionBBoxFromItems } from '../../render/stroke-geometry.js';
import { clearOverlay } from '../../render/canvas-overlay.js';
import { drawTextBoxOnCanvas } from '../../render/text-box-render.js';
import { drawStrokeWithCache } from '../../render/render.js';

export function getSelectionBoundingBox(includePad = true) {
  const pad = includePad ? 12 / viewport.scale : 0;
  return getSelectionBBoxFromItems(state.selectedStrokes, state.selectedTextBoxes, pad);
}

export function hasLassoSelectionItems() {
  return (state.selectedStrokes.length > 0) ||
    (Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0);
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

export function getVisualBoundingBox(realBBox = null) {
  const real = realBBox || getSelectionBoundingBox(false);
  return getVisualBoundingBoxFromReal(real, viewport.scale);
}

export function isPointInBBox(pt, bbox) {
  if (!pt || !bbox) return false;
  return pt.x >= bbox.minX && pt.x <= bbox.maxX && pt.y >= bbox.minY && pt.y <= bbox.maxY;
}

export function getHandlePositions(bbox) {
  return {
    nw: { x: bbox.minX, y: bbox.minY },
    se: { x: bbox.maxX, y: bbox.maxY }
  };
}

export function hitTestHandleAtScale(point, visualBBox, scale = 1) {
  if (!point || !visualBBox) return null;
  const handles = getHandlePositions(visualBBox);
  const hitRadius = 16 / Math.max(0.05, scale || 1);
  for (const name of ['nw', 'se']) {
    const h = handles[name];
    if (Math.hypot(point.x - h.x, point.y - h.y) < hitRadius) return name;
  }
  return null;
}

export function hitTestHandle(point, visualBBox) {
  return hitTestHandleAtScale(point, visualBBox, viewport.scale);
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
      const w = Math.max(80, tb.width || 240);
      const h = Math.max(24, tb.height || 32);
      const corners = [
        { x: tb.x, y: tb.y },
        { x: tb.x + w, y: tb.y },
        { x: tb.x, y: tb.y + h },
        { x: tb.x + w, y: tb.y + h }
      ];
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

export function drawSelectionHandles(ctx, visualBBox) {
  const scale = viewport.scale;
  const handles = getHandlePositions(visualBBox);
  const r = 4.5 / scale;
  const accent = state.isDarkMode ? '#818cf8' : '#4f46e5';
  ctx.save();
  ['nw', 'se'].forEach(name => {
    const p = handles[name];
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5 / scale;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  });
  if (state.isResizingSelection) {
    const realBBox = getSelectionBoundingBox(false);
    const deg = Math.round(state.resizeCurrentAngle * 180 / Math.PI);
    const dimLabel = realBBox
      ? `${Math.round(realBBox.width)} × ${Math.round(realBBox.height)} px` : '';
    const label = deg !== 0 ? `${dimLabel}  ·  ${deg}°` : dimLabel;
    drawSelectionBadge(ctx, visualBBox, label);
  }
  ctx.restore();
}

export function drawSelectionBadge(ctx, bbox, label) {
  if (!label) return;
  const scale = viewport.scale;
  const midX = bbox.minX + bbox.width / 2;
  const by = bbox.minY - 32 / scale;
  ctx.save();
  ctx.font = `600 ${12 / scale}px Inter, system-ui, sans-serif`;
  const textW = ctx.measureText(label).width;
  const padX = 8 / scale;
  const badgeW = textW + padX * 2;
  const badgeH = 22 / scale;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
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

export function drawSelectionBBoxOnOverlay(pageData, overrideVisualBBox = null) {
  if (!pageData.overlayCtx) return;
  let visualBBox = overrideVisualBBox;
  if (!visualBBox) {
    const hasStrokes = state.selectedStrokes.length > 0;
    const hasText = Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0;
    if (!hasStrokes && !hasText) return;
    visualBBox = getVisualBoundingBox();
  }
  if (!visualBBox) return;
  const octx = pageData.overlayCtx;
  const dpr = pageData.overlayDpr || pageData.dpr || 1;
  const scale = viewport.scale;
  const strokeCol = state.isDarkMode ? 'rgba(129, 140, 248, 0.78)' : 'rgba(79, 70, 229, 0.65)';
  const fillCol = state.isDarkMode ? 'rgba(129, 140, 248, 0.045)' : 'rgba(79, 70, 229, 0.03)';
  octx.save();
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.fillStyle = fillCol;
  octx.strokeStyle = strokeCol;
  octx.lineWidth = 1 / scale;
  roundRect(octx, visualBBox.minX, visualBBox.minY, visualBBox.width, visualBBox.height, 4 / scale);
  octx.fill();
  octx.stroke();
  drawSelectionHandles(octx, visualBBox);
  octx.restore();
}

export function redrawSelectionOverlay(pageData, opts = null) {
  clearOverlay(pageData);
  const hasStrokes = state.selectedStrokes.length > 0;
  const hasText = Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0;
  if (!hasStrokes && !hasText) return;
  const octx = pageData.overlayCtx;
  if (octx) {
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
