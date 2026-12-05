/**
 * @module notebook/editor/stroke-pdf-vector
 *
 * Conversione vettoriale pura degli stroke InkNote (`pen`, `marker`, `highlighter`)
 * in path SVG compatibili con `pdf-lib` (`drawSvgPath`), mantenendo in fallback raster
 * HD solo i tratti a effetto grafite (`pencil`) e preservando l'ordine Z relativo.
 */

import { sliderToBaseSize, getEffectiveColor } from '../render/canvas-helpers.js';
import {
  _buildLineDash,
  getDisplayPoints,
  computeStrokePointWidth,
  computeAverageStrokeWidth,
  computeFullStrokePointsAndWidths
} from '../render/stroke-renderer.js';
import { buildContinuousInkRibbonGeometry } from '../render/ink-ribbon.js';

function _fmt(n) {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function _signedPolygonAreaYDown(points) {
  let area = 0;
  const len = points.length;
  for (let i = 0; i < len; i++) {
    const a = points[i];
    const b = points[(i + 1) % len];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

export function buildSvgCirclePath(cx, cy, r, sweepFlag = 1) {
  const rr = Math.max(0.1, r);
  const s = sweepFlag ? 1 : 0;
  return `M ${_fmt(cx + rr)} ${_fmt(cy)} A ${_fmt(rr)} ${_fmt(rr)} 0 1 ${s} ${_fmt(cx - rr)} ${_fmt(cy)} A ${_fmt(rr)} ${_fmt(rr)} 0 1 ${s} ${_fmt(cx + rr)} ${_fmt(cy)} Z`;
}

export function buildSvgPolygonPath(points, sx = 1, sy = 1, sharpCaps = []) {
  if (!Array.isArray(points) || points.length < 2) return '';
  let d = `M ${_fmt(points[0].x * sx)} ${_fmt(points[0].y * sy)}`;
  for (let i = 1; i < points.length; i++) {
    d += ` L ${_fmt(points[i].x * sx)} ${_fmt(points[i].y * sy)}`;
  }
  d += ' Z';

  if (Array.isArray(sharpCaps) && sharpCaps.length > 0) {
    const sweepFlag = _signedPolygonAreaYDown(points) >= 0 ? 1 : 0;
    const scaleR = (sx + sy) * 0.5;
    for (let i = 0; i < sharpCaps.length; i++) {
      const c = sharpCaps[i];
      if (!c) continue;
      d += ` ${buildSvgCirclePath(c.x * sx, c.y * sy, Math.max(0.2, c.r * scaleR), sweepFlag)}`;
    }
  }
  return d;
}

export function buildSvgPolylinePath(points, sx = 1, sy = 1) {
  if (!Array.isArray(points) || points.length === 0) return '';
  let d = `M ${_fmt(points[0].x * sx)} ${_fmt(points[0].y * sy)}`;
  for (let i = 1; i < points.length; i++) {
    d += ` L ${_fmt(points[i].x * sx)} ${_fmt(points[i].y * sy)}`;
  }
  return d;
}

export function canExportStrokeAsVector(stroke) {
  if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) return false;
  return stroke.tool !== 'pencil';
}

export function partitionStrokesForPdfExport(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0) return [];
  const batches = [];
  for (let i = 0; i < strokes.length; i++) {
    const stroke = strokes[i];
    if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) continue;
    const type = canExportStrokeAsVector(stroke) ? 'vector' : 'raster';
    const prev = batches[batches.length - 1];
    if (prev && prev.type === type) {
      prev.strokes.push(stroke);
    } else {
      batches.push({ type, strokes: [stroke] });
    }
  }
  return batches;
}

export function computeStrokePdfVector(stroke, {
  effectiveInkDark = false,
  sx = 1,
  sy = 1,
  platformFamily = 'desktop',
  defaultSmoothing = 0.5,
  caps = null
} = {}) {
  if (!canExportStrokeAsVector(stroke)) return null;
  const pts = stroke.points;
  const n = pts.length;
  const rawOpacity = stroke.opacity != null ? Number(stroke.opacity) : 1.0;
  const opacity = Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 1.0;
  const scaleAvg = (sx + sy) * 0.5;
  const baseSize = sliderToBaseSize(stroke.size);

  if (stroke.tool === 'highlighter') {
    const lineWidth = Math.max(1, baseSize * 4.0);
    const blendMode = effectiveInkDark ? 'screen' : 'multiply';
    const colorHex = stroke.color || '#facc15';
    if (n === 1) {
      const r = Math.max(lineWidth * 0.5, 0.6) * scaleAvg;
      return {
        kind: 'fill',
        svgPath: buildSvgCirclePath(pts[0].x * sx, pts[0].y * sy, r, 1),
        colorHex,
        opacity,
        blendMode
      };
    }
    const jittered = getDisplayPoints(stroke);
    return {
      kind: 'stroke',
      svgPath: buildSvgPolylinePath(jittered, sx, sy),
      colorHex,
      opacity,
      lineWidth: lineWidth * scaleAvg,
      dashArray: null,
      blendMode
    };
  }

  const effectiveColorHex = getEffectiveColor(stroke.color || '#000000', !!effectiveInkDark);
  const lineDash = _buildLineDash(stroke.style, baseSize);
  if (lineDash && n >= 2) {
    const avgW = computeAverageStrokeWidth(stroke);
    return {
      kind: 'stroke',
      svgPath: buildSvgPolylinePath(pts, sx, sy),
      colorHex: effectiveColorHex,
      opacity,
      lineWidth: avgW * scaleAvg,
      dashArray: lineDash.map(v => Math.max(0.1, v * scaleAvg)),
      blendMode: null
    };
  }

  if (n === 1) {
    const w = computeStrokePointWidth(stroke, pts[0]);
    const r = Math.max(w * 0.5, 0.6) * scaleAvg;
    return {
      kind: 'fill',
      svgPath: buildSvgCirclePath(pts[0].x * sx, pts[0].y * sy, r, 1),
      colorHex: effectiveColorHex,
      opacity,
      blendMode: null
    };
  }

  const { minRenderWidth, smoothness, renderPts, widths } = computeFullStrokePointsAndWidths(
    stroke,
    platformFamily,
    defaultSmoothing
  );
  const geom = buildContinuousInkRibbonGeometry(renderPts, widths, smoothness, platformFamily, minRenderWidth, caps);
  if (geom.dot) {
    return {
      kind: 'fill',
      svgPath: buildSvgCirclePath(geom.dot.x * sx, geom.dot.y * sy, Math.max(geom.dot.r, 0.45) * scaleAvg, 1),
      colorHex: effectiveColorHex,
      opacity,
      blendMode: null
    };
  }

  const svgPath = buildSvgPolygonPath(geom.outline, sx, sy, geom.sharpCaps);
  if (!svgPath) return null;
  return {
    kind: 'fill',
    svgPath,
    colorHex: effectiveColorHex,
    opacity,
    blendMode: null
  };
}
