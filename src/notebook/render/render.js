/**
 * @module features/render/render
 *
 * RENDERING CANVAS — stili stroke, tapered path, selection overlay,
 * background patterns, pending shape, bbox-based blit/clear.
 *
 * Highlighter unificato a pen/marker:
 *   - jitter perpendicolare ±1.2px (bordo "ruvido")
 *   - width variation con pressione/velocità
 *   - rendering OPACO su overlay (alpha + multiply/screen al blit)
 *   - nessun campo `_lastHighlighterBBox` (era per-page, causava bleed)
 *
 * Pencil:
 *   - alpha interna 0.55 (grana grafite) × opacity utente
 *   - rende su main canvas (drawIncrementalBatch → drawFullStroke)
 *
 * Opacity:
 *   - applicata al BLIT (non al disegno) per evitare accumulo alpha
 *     tra segmenti adiacenti
 *
 * @see core/types.js  — Stroke, PageData, BBox
 * @see render/stroke-cache.js
 * @see render/prediction.js
 */

import { getStrokeBitmap, buildStrokeBitmap } from './stroke-cache.js';
import {
  setNonEnumerable, getRawStrokeBBox,
  getSelectionBBoxFromItems, computePlatformSegmentSteps,
  prepareSegmentCurve, evalSegmentCurveInto,
  buildGaussianSmoothedPoints,
  bboxesOverlap, clampDirtyRect
} from './stroke-geometry.js';
import { state, viewport } from '../../shared/core/state.js';
import {
  PAGE_WIDTH, PAGE_HEIGHT, hexToRgbA, getEffectiveColor, isPaperDark,
  roundRect, sliderToBaseSize, fastHypot
} from '../../shared/core/utils.js';
import {
  getPressureParams,
  computeInkStrokeWidth,
  computeDirectionalNibFactor,
  computeTiltNorm,
  LEGACY_PRESSURE_PARAMS
} from '../tools/ink-calibration.js';
import { computeLineAngleDegrees } from '../tools/line-snap.js';
import { getDeviceProfile } from '../platform/profiles/index.js';
import { clearOverlay, clearOverlayBBox } from './canvas-overlay.js';
import {
  computeStrokeSeed as _strokeSeed,
  renderPencilDot as _renderPencilDot,
  renderPencilGraphiteStroke as _renderPencilGraphiteStroke,
  renderPencilPreviewStroke
} from './pencil-grain.js';
import {
  TEXT_FONTS,
  TEXT_LINE_HEIGHT_MULT,
  TEXT_PAD_X,
  TEXT_PAD_Y,
  buildTextCanvasFont,
  layoutTextBox,
  drawTextBoxOnCanvas,
  drawTextBoxSelectionOnOverlay
} from './text-box-render.js';

export {
  clearOverlay,
  clearOverlayBBox,
  renderPencilPreviewStroke,
  TEXT_FONTS,
  TEXT_LINE_HEIGHT_MULT,
  TEXT_PAD_X,
  TEXT_PAD_Y,
  buildTextCanvasFont,
  layoutTextBox,
  drawTextBoxOnCanvas,
  drawTextBoxSelectionOnOverlay
};

const SCRIBBLE_ERASE_COLOR  = 'rgba(220, 38, 38, 0.6)';
const SCRIBBLE_TARGET_COLOR = 'rgba(239, 68, 68, 0.75)';
const HL_JITTER_MAG = 1.2;

let _bgCache = { key: null, canvas: null };
const BACKGROUND_DPR = 2;

const _ptA = { x: 0, y: 0 };
const _ptB = { x: 0, y: 0 };
const _segCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };

let _circleBuf = new Float32Array(6144); // 2048 * (x, y, r)
function _ensureCircleBuf(neededFloats) {
  if (neededFloats <= _circleBuf.length) return _circleBuf;
  let nextLen = _circleBuf.length * 2;
  while (nextLen < neededFloats) nextLen *= 2;
  _circleBuf = new Float32Array(nextLen);
  return _circleBuf;
}

let _strokeScratchCanvas = null;
let _strokeScratchCtx = null;
let _scratchDirtyW = 0;
let _scratchDirtyH = 0;
function _getStrokeScratch(reqW, reqH, maxDim = 2048) {
  if (typeof document === 'undefined') return null;
  if (reqW <= 0 || reqH <= 0 || reqW > maxDim || reqH > maxDim) return null;
  if (reqW * reqH > 10_000_000) return null;
  if (!_strokeScratchCanvas) {
    _strokeScratchCanvas = document.createElement('canvas');
    _strokeScratchCanvas.width = Math.max(256, reqW);
    _strokeScratchCanvas.height = Math.max(256, reqH);
    _strokeScratchCtx = _strokeScratchCanvas.getContext('2d');
    _scratchDirtyW = 0;
    _scratchDirtyH = 0;
  } else if (_strokeScratchCanvas.width < reqW || _strokeScratchCanvas.height < reqH) {
    _strokeScratchCanvas.width = Math.max(_strokeScratchCanvas.width, reqW);
    _strokeScratchCanvas.height = Math.max(_strokeScratchCanvas.height, reqH);
    _strokeScratchCtx = _strokeScratchCanvas.getContext('2d');
    _scratchDirtyW = 0;
    _scratchDirtyH = 0;
  }
  return _strokeScratchCtx ? { canvas: _strokeScratchCanvas, ctx: _strokeScratchCtx } : null;
}

// ============================================================
// GEOMETRY (usata da render e lazo)
// ============================================================

export function getSelectionBoundingBox(includePad = true) {
  const pad = includePad ? 12 / viewport.scale : 0;
  return getSelectionBBoxFromItems(state.selectedStrokes, state.selectedTextBoxes, pad);
}

export function getVisualBoundingBox(realBBox = null) {
  const real = realBBox || getSelectionBoundingBox(false);
  if (!real) return null;
  const minSize = 40 / viewport.scale;
  const cx = (real.minX + real.maxX) / 2;
  const cy = (real.minY + real.maxY) / 2;
  let { minX, maxX, minY, maxY } = real;
  if (real.width < minSize)  { minX = cx - minSize / 2; maxX = cx + minSize / 2; }
  if (real.height < minSize) { minY = cy - minSize / 2; maxY = cy + minSize / 2; }
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

export function isPointInBBox(pt, bbox) {
  if (!bbox) return false;
  return pt.x >= bbox.minX && pt.x <= bbox.maxX && pt.y >= bbox.minY && pt.y <= bbox.maxY;
}

export function getHandlePositions(bbox) {
  return {
    nw: { x: bbox.minX, y: bbox.minY },
    se: { x: bbox.maxX, y: bbox.maxY }
  };
}

export function hitTestHandle(point, visualBBox) {
  if (!visualBBox) return null;
  const handles = getHandlePositions(visualBBox);
  const hitRadius = 16 / viewport.scale;
  for (const name of ['nw', 'se']) {
    const h = handles[name];
    if (Math.hypot(point.x - h.x, point.y - h.y) < hitRadius) return name;
  }
  return null;
}

export function findClosestPointInSelection(target) {
  let closest = null;
  let minDist = Infinity;
  state.selectedStrokes.forEach(stroke => {
    stroke.points.forEach(p => {
      const d = Math.hypot(p.x - target.x, p.y - target.y);
      if (d < minDist) { minDist = d; closest = { x: p.x, y: p.y }; }
    });
  });
  if (Array.isArray(state.selectedTextBoxes)) {
    state.selectedTextBoxes.forEach(tb => {
      if (!tb) return;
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
    });
  }
  return closest;
}

// ============================================================
// STYLE HELPERS
// ============================================================

function getTiltNorm(pt) {
  return computeTiltNorm(pt);
}
function getSpeedNorm(pt) {
  if (!pt || !pt.speed) return 0;
  return Math.min(1, pt.speed / 8);
}
function getTaper(idx, n, tool, includeExit = true) {
  if (tool !== 'pen' || n < 5) return 1.0;
  if (idx === 0) return 0.58;
  if (idx === 1) return 0.82;
  if (includeExit) {
    if (idx === n - 1) return 0.54;
    if (idx === n - 2) return 0.82;
  }
  return 1.0;
}
function getPointNibFactor(pts, idx, tool, minSpanPx = 0) {
  if (tool !== 'pen' || !pts || pts.length < 2) return 1.0;
  const n = pts.length;
  let i0 = idx > 0 ? idx - 1 : 0;
  let i1 = idx < n - 1 ? idx + 1 : n - 1;
  if (minSpanPx > 0) {
    const minSpanSq = minSpanPx * minSpanPx;
    let steps = 0;
    while (steps < 3 && (i0 > 0 || i1 < n - 1)) {
      const dx = pts[i1].x - pts[i0].x;
      const dy = pts[i1].y - pts[i0].y;
      if (dx * dx + dy * dy >= minSpanSq) break;
      if (i0 > 0) i0--;
      if (i1 < n - 1) i1++;
      steps++;
    }
  }
  return computeDirectionalNibFactor(pts[i1].x - pts[i0].x, pts[i1].y - pts[i0].y, tool);
}

// ============================================================
// HIGHLIGHTER HELPERS (jitter perpendicolare + width)
// ============================================================

function _jitterAt(seed, i) {
  let s = (seed + i * 2654435761) >>> 0;
  s = (s * 1664525 + 1013904223) >>> 0;
  return (s / 0xFFFFFFFF) * 2 - 1; // [-1, 1]
}

function _ensureJitterCache(stroke) {
  const n = stroke.points.length;
  if (!stroke._jitterOffsets || stroke._jitterOffsets.length < n) {
    const old = stroke._jitterOffsets || new Float32Array(0);
    const size = Math.max(n, old.length * 2 || 64);
    const next = new Float32Array(size);
    next.set(old);
    const seed = _strokeSeed(stroke);
    for (let i = old.length; i < size; i++) {
      next[i] = _jitterAt(seed, i);
    }
    setNonEnumerable(stroke, '_jitterOffsets', next);
  }
  return stroke._jitterOffsets;
}

/**
 * Ritorna array di {x, y} con jitter perpendicolare applicato per
 * highlighter. Per gli altri tool ritorna i punti originali.
 * Il jitter è deterministico per stroke (stesso stroke → stesso pattern)
 * e memorizzato in cache incrementale non-enumerabile `_hlPts`.
 */
export function getDisplayPoints(stroke) {
  const pts = stroke.points;
  if (stroke.tool !== 'highlighter' || pts.length < 2) return pts;
  const n = pts.length;
  const prevLen = stroke._hlPtsLen || 0;
  let out = stroke._hlPts;
  if (Array.isArray(out) && prevLen === n && out.length === n) {
    return out;
  }

  const jitter = _ensureJitterCache(stroke);
  let startIdx = 0;
  if (Array.isArray(out) && prevLen >= 2 && n > prevLen && out.length === prevLen) {
    // Ricalcola solo l'ultimo punto precedente (la sua tangente diventa centrale) e i nuovi
    startIdx = prevLen - 1;
    out.length = n;
  } else {
    out = new Array(n);
    setNonEnumerable(stroke, '_hlPts', out);
  }

  for (let i = startIdx; i < n; i++) {
    const p = pts[i];
    let dx, dy;
    if (i === 0) { dx = pts[1].x - p.x; dy = pts[1].y - p.y; }
    else if (i === n - 1) { dx = p.x - pts[i - 1].x; dy = p.y - pts[i - 1].y; }
    else { dx = pts[i + 1].x - pts[i - 1].x; dy = pts[i + 1].y - pts[i - 1].y; }
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 0.001) {
      if (out[i]) { out[i].x = p.x; out[i].y = p.y; }
      else out[i] = { x: p.x, y: p.y };
      continue;
    }
    const nx = -dy / len, ny = dx / len;
    const mag = jitter[i] * HL_JITTER_MAG;
    if (out[i]) {
      out[i].x = p.x + nx * mag;
      out[i].y = p.y + ny * mag;
    } else {
      out[i] = { x: p.x + nx * mag, y: p.y + ny * mag };
    }
  }
  setNonEnumerable(stroke, '_hlPtsLen', n);
  return out;
}

function _computeHighlighterWidth(baseSize, pressure, speedNorm) {
  const p = Math.max(0, Math.min(1, pressure == null ? 0.5 : pressure));
  const w = baseSize * 4.0;
  const pressureMul = 0.85 + p * 0.30;
  const speedMul = 1 - Math.min(1, (speedNorm || 0)) * 0.15;
  return w * pressureMul * speedMul;
}

// ============================================================
// COMPUTE STROKE WIDTH
// ============================================================

export function computeStrokeWidth(
  tool,
  rawSize,
  pressure,
  tiltNorm = 0,
  speedNorm = 0,
  taper = 1.0,
  precomputedBaseSize = null,
  inkParams = null
) {
  const baseSize = precomputedBaseSize !== null ? precomputedBaseSize : sliderToBaseSize(rawSize);
  return computeInkStrokeWidth(
    tool,
    baseSize,
    pressure,
    tiltNorm,
    speedNorm,
    taper,
    inkParams || getPressureParams()
  );
}

// ============================================================
// STROKE STYLE (con cache)
// ============================================================

function getStrokeStyle(stroke, isDark) {
  const key = isDark ? 'dark' : 'light';
  const cache = stroke._styleCache;
  if (cache && cache.key === key) return cache;

  let strokeStyle, fillStyle, gco;
  if (stroke.tool === 'highlighter') {
    gco = 'source-over';
    strokeStyle = stroke.color;
    fillStyle = stroke.color;
  } else if (stroke.tool === 'pencil') {
    gco = 'source-over';
    const c = hexToRgbA(getEffectiveColor(stroke.color, isDark), 0.55);
    strokeStyle = c; fillStyle = c;
  } else {
    gco = 'source-over';
    const c = getEffectiveColor(stroke.color, isDark);
    strokeStyle = c; fillStyle = c;
  }

  // lineDash per lo stile del tratto (calcolato sulla size dello stroke)
  const lineDash = _buildLineDash(stroke.style, sliderToBaseSize(stroke.size));

  const result = { key, strokeStyle, fillStyle, gco, lineDash };
  setNonEnumerable(stroke, '_styleCache', result);
  return result;
}

export function _buildLineDash(style, baseSize) {
  if (!style || style === 'solid') return null;
  const s = Math.max(0.8, baseSize);
  if (style === 'dashed')        return [s * 4, s * 3];
  if (style === 'dashed-large')  return [s * 9, s * 6];   // ← nuovo
  if (style === 'dotted')        return [0.1, s * 3];
  if (style === 'dash-dot')      return [s * 4, s * 2, 0.1, s * 2];
  return null;
}

function setupStrokeStyle(ctx, stroke, forceTargetDark) {
  const s = getStrokeStyle(stroke, forceTargetDark);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = s.gco;
  ctx.strokeStyle = s.strokeStyle;
  ctx.fillStyle = s.fillStyle;
}

function canUnifyFill(tool) { return tool === 'pen' || tool === 'marker'; }
function canUnifyFillIncremental(tool) { return tool === 'pen' || tool === 'marker' || tool === 'pencil'; }

function addTaperedSegmentPolygon(ctx, p0, p1, w0, w1) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  const len = fastHypot(dx, dy);
  if (len < 0.01) return;
  const nx = -dy / len, ny = dx / len;
  const hw0 = Math.max(w0, 0.5) / 2, hw1 = Math.max(w1, 0.5) / 2;
  ctx.moveTo(p0.x + nx * hw0, p0.y + ny * hw0);
  ctx.lineTo(p1.x + nx * hw1, p1.y + ny * hw1);
  ctx.lineTo(p1.x - nx * hw1, p1.y - ny * hw1);
  ctx.lineTo(p0.x - nx * hw0, p0.y - ny * hw0);
  ctx.closePath();
}

function addTaperedSegmentCircle(ctx, p0, w0) {
  const hw0 = Math.max(w0, 0.5) / 2;
  ctx.moveTo(p0.x + hw0, p0.y);
  ctx.arc(p0.x, p0.y, hw0, 0, Math.PI * 2);
}

function _getStrokeSmoothness(stroke) {
  return (stroke && Number.isFinite(stroke.smoothing)) ? stroke.smoothing : state.smoothing;
}

function drawTaperedSegment(ctx, p0, p1, w0, w1) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  const len = fastHypot(dx, dy);
  if (len < 0.01) {
    const w = Math.max((w0 + w1) / 2, 0.5);
    ctx.beginPath(); ctx.arc(p0.x, p0.y, w / 2, 0, Math.PI * 2); ctx.fill();
    return;
  }
  const nx = -dy / len, ny = dx / len;
  const hw0 = Math.max(w0, 0.5) / 2, hw1 = Math.max(w1, 0.5) / 2;
  ctx.beginPath();
  ctx.moveTo(p0.x + nx * hw0, p0.y + ny * hw0);
  ctx.lineTo(p1.x + nx * hw1, p1.y + ny * hw1);
  ctx.lineTo(p1.x - nx * hw1, p1.y - ny * hw1);
  ctx.lineTo(p0.x - nx * hw0, p0.y - ny * hw0);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath(); ctx.arc(p0.x, p0.y, hw0, 0, Math.PI * 2); ctx.fill();
}

// ============================================================
// BBOX HELPERS (used by ink.js, dispatcher.js)
// ============================================================

export function getStrokeBBoxCanvas(stroke, pad = 24) {
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return null;
  return {
    minX: raw.minX - pad, maxX: raw.maxX + pad,
    minY: raw.minY - pad, maxY: raw.maxY + pad
  };
}

/**
 * Copia il bbox dell'overlay sulla main canvas, poi pulisce la stessa
 * area dall'overlay e RESETTA lo stile CSS di preview (mixBlendMode +
 * opacity). Il reset CSS è necessario perché durante lo stroke
 * highlighter l'overlay ha `mix-blend-mode: multiply; opacity: X` via
 * CSS, e va pulito per evitare bleed visivo sulla main.
 *
 * opts.alpha        — globalAlpha al blit (default 1.0)
 * opts.compositeOp  — globalCompositeOperation al blit (default 'source-over')
 */
export function blitAndClearBBox(pageData, bbox, opts = {}) {
  if (!pageData || !bbox) return;
  const pctx = pageData.ctx;
  const octx = pageData.overlayCtx;
  if (!pctx || !octx) return;
  const pDpr = pageData.dpr || 1;
  const oDpr = pageData.overlayDpr || pDpr;

  const px = Math.max(0, Math.floor(bbox.minX * pDpr));
  const py = Math.max(0, Math.floor(bbox.minY * pDpr));
  const pRight = Math.ceil(bbox.maxX * pDpr);
  const pBottom = Math.ceil(bbox.maxY * pDpr);
  const pw = Math.max(0, pRight - px);
  const ph = Math.max(0, pBottom - py);

  const ox = Math.max(0, Math.floor(bbox.minX * oDpr));
  const oy = Math.max(0, Math.floor(bbox.minY * oDpr));
  const oRight = Math.ceil(bbox.maxX * oDpr);
  const oBottom = Math.ceil(bbox.maxY * oDpr);
  const ow = Math.max(0, oRight - ox);
  const oh = Math.max(0, oBottom - oy);

  if (pw > 0 && ph > 0 && ow > 0 && oh > 0) {
    const alpha = opts.alpha != null ? opts.alpha : 1;
    const compositeOp = opts.compositeOp || 'source-over';

    pctx.save();
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.globalCompositeOperation = compositeOp;
    pctx.globalAlpha = alpha;
    pctx.drawImage(pageData.overlayCanvas, ox, oy, ow, oh, px, py, pw, ph);
    pctx.restore();

    octx.save();
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(ox, oy, ow, oh);
    octx.restore();
  }

  // Reset CSS preview (mixBlendMode + opacity) sull'overlay.
  if (pageData.overlayCanvas) {
    pageData.overlayCanvas.style.opacity = '';
    pageData.overlayCanvas.style.mixBlendMode = '';
  }
}

// ============================================================
// REDRAW PAGE
// ============================================================

function drawStrokeWithCache(ctx, stroke, drawDpr, inkDark, isTarget = false, buildDpr = drawDpr) {
  if (!isTarget) {
    const strokeSmooth = _getStrokeSmoothness(stroke);
    let cached = getStrokeBitmap(stroke, drawDpr, inkDark, strokeSmooth);
    if (!cached) {
      cached = buildStrokeBitmap(stroke, buildDpr, inkDark, strokeSmooth);
    }
    if (cached) {
      if (stroke.tool === 'highlighter') {
        const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
        ctx.save();
        ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
        ctx.globalAlpha = opacity;
        ctx.drawImage(
          cached.canvas,
          cached.bbox.x, cached.bbox.y,
          cached.bbox.w, cached.bbox.h
        );
        ctx.restore();
      } else if (cached.opaqueAlpha) {
        const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
        if (opacity < 0.999) {
          ctx.save();
          ctx.globalAlpha = opacity;
          ctx.drawImage(
            cached.canvas,
            cached.bbox.x, cached.bbox.y,
            cached.bbox.w, cached.bbox.h
          );
          ctx.restore();
        } else {
          ctx.drawImage(
            cached.canvas,
            cached.bbox.x, cached.bbox.y,
            cached.bbox.w, cached.bbox.h
          );
        }
      } else {
        ctx.drawImage(
          cached.canvas,
          cached.bbox.x, cached.bbox.y,
          cached.bbox.w, cached.bbox.h
        );
      }
      return;
    }
  }
  renderFullStroke(ctx, stroke, inkDark, isTarget ? SCRIBBLE_TARGET_COLOR : null);
}

export function redrawPageCanvas(pageData, forceTargetDark = state.isDarkMode, opts = {}) {
  const ctx = pageData.ctx;
  if (!ctx || !pageData.canvas) return;
  const dpr = pageData.dpr || 1;
  const skipBackground = !!opts.skipBackground;
  const skipTextBoxes = !!opts.skipTextBoxes;
  const textBoxFilter = typeof opts.textBoxFilter === 'function' ? opts.textBoxFilter : null;
  const inkDark = opts.inkDark != null
    ? !!opts.inkDark
    : isPaperDark(forceTargetDark, skipBackground ? null : state.paperColor);

  const dirtyRect = opts.dirtyRect
    ? clampDirtyRect(opts.dirtyRect, PAGE_WIDTH, PAGE_HEIGHT)
    : null;
  if (opts.dirtyRect && !dirtyRect) return;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  if (dirtyRect) {
    const px = Math.max(0, Math.floor(dirtyRect.minX * dpr));
    const py = Math.max(0, Math.floor(dirtyRect.minY * dpr));
    const pw = Math.min(pageData.canvas.width - px, Math.ceil(dirtyRect.maxX * dpr) - px);
    const ph = Math.min(pageData.canvas.height - py, Math.ceil(dirtyRect.maxY * dpr) - py);
    if (pw <= 0 || ph <= 0) {
      ctx.restore();
      return;
    }
    ctx.clearRect(px, py, pw, ph);
    ctx.beginPath();
    ctx.rect(px, py, pw, ph);
    ctx.clip();
  } else {
    ctx.clearRect(0, 0, pageData.canvas.width, pageData.canvas.height);
  }
  ctx.scale(dpr, dpr);

  if (!skipBackground) {
    drawPaperBackground(ctx, forceTargetDark);
  }

  const isExport = !!pageData._isExport;
  const targetSet = (!isExport && state.scribbleMode && state.scribbleTargets)
    ? new Set(state.scribbleTargets) : null;
  const selectedSet = (!isExport && state.selectedStrokes && state.selectedStrokes.length > 0)
    ? new Set(state.selectedStrokes) : null;

  for (let i = 0; i < pageData.strokes.length; i++) {
    const stroke = pageData.strokes[i];
    if (selectedSet && selectedSet.has(stroke)) continue;
    if (dirtyRect) {
      const raw = getRawStrokeBBox(stroke);
      if (!raw) continue;
      const baseSize = sliderToBaseSize(stroke.size);
      const pad = stroke.tool === 'highlighter'
        ? Math.max(24, baseSize * 2.5 + 10)
        : Math.max(20, baseSize * 2 + 12);
      if (!bboxesOverlap(raw, dirtyRect, pad)) continue;
    }
    const isTarget = !!(targetSet && targetSet.has(stroke));
    if (isExport) {
      renderFullStroke(ctx, stroke, inkDark, null);
    } else {
      drawStrokeWithCache(ctx, stroke, dpr, inkDark, isTarget, dpr);
    }
  }

  if (!skipTextBoxes && Array.isArray(pageData.textBoxes) && pageData.textBoxes.length > 0) {
    const selectedTextSet = (!isExport && Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0)
      ? new Set(state.selectedTextBoxes) : null;
    for (let i = 0; i < pageData.textBoxes.length; i++) {
      const tb = pageData.textBoxes[i];
      if (!tb) continue;
      if (textBoxFilter && !textBoxFilter(tb)) continue;
      if (selectedTextSet && selectedTextSet.has(tb)) continue;
      if (!isExport && (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId)) {
        continue;
      }
      if (dirtyRect) {
        const w = Math.max(80, tb.width || 240);
        const hEst = Math.max(48, tb.height || (tb._layoutCache && tb._layoutCache.height) || 400);
        const tbBox = { minX: tb.x - 8, maxX: tb.x + w + 8, minY: tb.y - 8, maxY: tb.y + hEst + 12 };
        if (!bboxesOverlap(tbBox, dirtyRect, 0)) continue;
      }
      drawTextBoxOnCanvas(ctx, tb, inkDark);
    }
  }

  ctx.restore();
}

// ============================================================
// DOT (single point)
// ============================================================

export function drawDotOnly(pageData, stroke) {
  const pts = stroke.points;
  if (pts.length === 0) return;
  const pt = pts[0];
  const ctx = pageData.ctx;
  const dpr = pageData.dpr || 1;
  const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (stroke.tool === 'highlighter') {
    ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
    ctx.globalAlpha = opacity;
    ctx.fillStyle = stroke.color;
    const baseSize = sliderToBaseSize(stroke.size);
    const w = baseSize * 4.0;
    ctx.beginPath(); ctx.arc(pt.x, pt.y, Math.max(w / 2, 0.6), 0, Math.PI * 2); ctx.fill();
  } else if (stroke.tool === 'pencil') {
    const baseSize = sliderToBaseSize(stroke.size);
    const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
    const w = computeStrokeWidth('pencil', stroke.size, pt.pressure, getTiltNorm(pt), getSpeedNorm(pt), 1.0, baseSize, inkParams);
    _renderPencilDot(ctx, pt, w, getEffectiveColor(stroke.color, inkDark), opacity, _strokeSeed(stroke));
  } else {
    setupStrokeStyle(ctx, stroke, inkDark);
    ctx.globalAlpha = opacity;
    const baseSize = sliderToBaseSize(stroke.size);
    const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
    const w = computeStrokeWidth(stroke.tool, stroke.size, pt.pressure, getTiltNorm(pt), getSpeedNorm(pt), 1.0, baseSize, inkParams);
    ctx.beginPath(); ctx.arc(pt.x, pt.y, Math.max(w / 2, 0.6), 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

// ============================================================
// RENDER FULL STROKE
// ============================================================

export function renderFullStroke(ctx, stroke, forceTargetDark, overrideColor = null, opts = null) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 1) return;

  const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
  // Tratteggio: bypassa il path poligonale (fill) e usa ctx.stroke()
  // con setLineDash. Perde la taper della pressione ma rende il pattern.
  const styleInfo = getStrokeStyle(stroke, forceTargetDark);
  if (styleInfo.lineDash && stroke.tool !== 'highlighter' && !overrideColor) {
    _renderDashedStroke(ctx, stroke, styleInfo, forceTargetDark, opacity);
    return;
  }

  // Highlighter: jitter + alpha + multiply/screen (path unico, branch separato).
  if (stroke.tool === 'highlighter' && !overrideColor) {
    const jittered = getDisplayPoints(stroke);
    const baseSize = sliderToBaseSize(stroke.size);
    const lineWidth = Math.max(1, baseSize * 4.0);
    const opaqueHL = !!(opts && opts.opaqueHighlighter);
    ctx.save();
    ctx.globalCompositeOperation = opaqueHL ? 'source-over' : (forceTargetDark ? 'screen' : 'multiply');
    ctx.globalAlpha = opaqueHL ? 1.0 : opacity;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;
    if (n === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(jittered[0].x, jittered[0].y);
      for (let i = 1; i < n; i++) ctx.lineTo(jittered[i].x, jittered[i].y);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (n === 1) {
    const baseSize = sliderToBaseSize(stroke.size);
    const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
    const pt = pts[0];
    const w = computeStrokeWidth(stroke.tool, stroke.size, pt.pressure, getTiltNorm(pt), getSpeedNorm(pt), 1.0, baseSize, inkParams);
    if (stroke.tool === 'pencil' && !overrideColor) {
      _renderPencilDot(ctx, pt, w, getEffectiveColor(stroke.color, forceTargetDark), opacity, _strokeSeed(stroke));
      return;
    }
    ctx.save();
    if (overrideColor) {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = overrideColor; ctx.fillStyle = overrideColor;
    } else {
      setupStrokeStyle(ctx, stroke, forceTargetDark);
      ctx.globalAlpha = opacity;
    }
    ctx.beginPath(); ctx.arc(pt.x, pt.y, Math.max(w / 2, 0.6), 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    return;
  }

  const profile = getDeviceProfile(state.platform?.family);
  const minRenderWidth = profile.pressure.minRenderWidthPx;
  const alwaysJoinThin = Boolean(profile.rendering.alwaysJoinThinSegments);
  const jointThreshold = profile.rendering.jointMinWidthThresholdPx;
  const useContinuousRibbon = Boolean(profile.rendering.useContinuousRibbon);
  const nibMinSpan = profile.rendering.nibTangentMinSpanPx || 0;
  const smoothness = _getStrokeSmoothness(stroke);
  const renderPts = buildGaussianSmoothedPoints(pts, smoothness, state.platform?.family);
  const baseSize = sliderToBaseSize(stroke.size);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
  const widths = new Array(n);
  for (let i = 0; i < n; i++) {
    const pt = renderPts[i];
    const wRaw = computeStrokeWidth(stroke.tool, stroke.size, pt.pressure,
      getTiltNorm(pt), getSpeedNorm(pt), getTaper(i, n, stroke.tool, true), baseSize, inkParams);
    widths[i] = Math.max(minRenderWidth, wRaw * getPointNibFactor(renderPts, i, stroke.tool, nibMinSpan));
  }

  if (stroke.tool === 'pencil' && !overrideColor) {
    _renderPencilGraphiteStroke(ctx, stroke, renderPts, widths, smoothness, getEffectiveColor(stroke.color, forceTargetDark), opacity);
    return;
  }

  const opaqueStroke = !!(opts && opts.opaqueStroke);

  ctx.save();
  if (overrideColor) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = overrideColor; ctx.fillStyle = overrideColor;
  } else {
    setupStrokeStyle(ctx, stroke, forceTargetDark);
    ctx.globalAlpha = opaqueStroke ? 1.0 : opacity;
  }

  const unified = overrideColor != null || canUnifyFill(stroke.tool);
  if (unified) {
    const _fillUnifiedPath = (targetCtx) => {
      if (useContinuousRibbon) {
        _fillContinuousInkRibbon(targetCtx, renderPts, widths, smoothness, state.platform?.family, minRenderWidth);
        return;
      }
      let cIdx = 0;
      let buf = _circleBuf;
      let prevDx = 0, prevDy = 0, prevLen = 0;

      targetCtx.beginPath();
      for (let i = 1; i < n; i++) {
        const p0 = renderPts[i >= 2 ? i - 2 : 0];
        const p1 = renderPts[i - 1];
        const p2 = renderPts[i];
        const p3 = renderPts[i + 1 < n ? i + 1 : n - 1];
        const w1 = widths[i - 1], w2 = widths[i];
        const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
        const steps = computePlatformSegmentSteps(segLen, smoothness, state.platform.family);
        if (cIdx + steps * 3 + 3 > buf.length) {
          buf = _ensureCircleBuf(cIdx + steps * 3 + 3);
        }

        _ptA.x = p1.x;
        _ptA.y = p1.y;
        let wa = w1;
        if (steps === 1) {
          addTaperedSegmentPolygon(targetCtx, _ptA, p2, wa, w2);
          buf[cIdx++] = _ptA.x;
          buf[cIdx++] = _ptA.y;
          buf[cIdx++] = Math.max(wa, 0.5) * 0.5;
          prevDx = p2.x - _ptA.x;
          prevDy = p2.y - _ptA.y;
          prevLen = segLen;
          continue;
        }
        prepareSegmentCurve(_segCurve, p0, p1, p2, p3, segLen, smoothness);
        for (let s = 0; s < steps; s++) {
          const t1 = (s + 1) / steps;
          const wb = w1 + (w2 - w1) * t1;
          evalSegmentCurveInto(_ptB, p1, p2, _segCurve, t1);
          const sdx = _ptB.x - _ptA.x;
          const sdy = _ptB.y - _ptA.y;
          const sLen = fastHypot(sdx, sdy);
          addTaperedSegmentPolygon(targetCtx, _ptA, _ptB, wa, wb);
          const needJoint = s === 0 || alwaysJoinThin || (wa > jointThreshold && prevLen > 0.01 && sLen > 0.01 &&
            ((prevDx * sdx + prevDy * sdy) / (prevLen * sLen) < 0.99));
          if (needJoint) {
            buf[cIdx++] = _ptA.x;
            buf[cIdx++] = _ptA.y;
            buf[cIdx++] = Math.max(wa, 0.5) * 0.5;
          }
          prevDx = sdx;
          prevDy = sdy;
          prevLen = sLen;
          _ptA.x = _ptB.x;
          _ptA.y = _ptB.y;
          wa = wb;
        }
      }
      targetCtx.fill();

      // Include last tip cap in single arc fill pass
      if (cIdx + 3 > buf.length) buf = _ensureCircleBuf(cIdx + 3);
      buf[cIdx++] = renderPts[n - 1].x;
      buf[cIdx++] = renderPts[n - 1].y;
      buf[cIdx++] = Math.max(widths[n - 1], 0.5) * 0.5;

      targetCtx.beginPath();
      for (let k = 0; k < cIdx; k += 3) {
        const cx = buf[k];
        const cy = buf[k + 1];
        const r = buf[k + 2];
        targetCtx.moveTo(cx + r, cy);
        targetCtx.arc(cx, cy, r, 0, Math.PI * 2);
      }
      targetCtx.fill();
    };

    // Per tratti semi-trasparenti (es. marker opaco 0.9) evita doppio accumulo alpha sui giunti
    if (!overrideColor && !opaqueStroke && opacity < 0.999) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxW = 1;
      for (let i = 0; i < n; i++) {
        const p = renderPts[i];
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        if (widths[i] > maxW) maxW = widths[i];
      }
      const pad = Math.ceil(maxW * 0.85 + 6);
      const tr = typeof ctx.getTransform === 'function' ? ctx.getTransform() : { a: 1, b: 0 };
      const scale = Math.max(1, Math.min(4, fastHypot(tr.a || 1, tr.b || 0) || 1));
      const pxMinX = Math.floor((minX - pad) * scale);
      const pxMinY = Math.floor((minY - pad) * scale);
      const pxMaxX = Math.ceil((maxX + pad) * scale);
      const pxMaxY = Math.ceil((maxY + pad) * scale);
      const pxW = Math.max(1, pxMaxX - pxMinX);
      const pxH = Math.max(1, pxMaxY - pxMinY);
      const bx = pxMinX / scale;
      const by = pxMinY / scale;
      const bw = pxW / scale;
      const bh = pxH / scale;
      const scratchMax = profile.rendering.scratchMaxDim || 2048;
      const scratch = _getStrokeScratch(pxW + 4, pxH + 4, scratchMax);
      if (scratch) {
        const sctx = scratch.ctx;
        const clearW = Math.min(scratch.canvas.width, Math.max(_scratchDirtyW, pxW + 4));
        const clearH = Math.min(scratch.canvas.height, Math.max(_scratchDirtyH, pxH + 4));
        sctx.save();
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.clearRect(0, 0, clearW, clearH);
        _scratchDirtyW = pxW + 4;
        _scratchDirtyH = pxH + 4;
        sctx.setTransform(scale, 0, 0, scale, -pxMinX, -pxMinY);
        setupStrokeStyle(sctx, stroke, forceTargetDark);
        sctx.globalAlpha = 1.0;
        _fillUnifiedPath(sctx);
        sctx.restore();

        ctx.globalAlpha = opacity;
        ctx.drawImage(scratch.canvas, 0, 0, pxW, pxH, bx, by, bw, bh);
        ctx.restore();
        return;
      }
    }

    _fillUnifiedPath(ctx);
    ctx.restore();
    return;
  }

  for (let i = 1; i < n; i++) {
    const p0 = renderPts[i >= 2 ? i - 2 : 0];
    const p1 = renderPts[i - 1];
    const p2 = renderPts[i];
    const p3 = renderPts[i + 1 < n ? i + 1 : n - 1];
    const w1 = widths[i - 1], w2 = widths[i];
    const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
    const steps = computePlatformSegmentSteps(segLen, smoothness, state.platform.family);
    _ptA.x = p1.x;
    _ptA.y = p1.y;
    let wa = w1;
    if (steps === 1) {
      drawTaperedSegment(ctx, _ptA, p2, wa, w2);
      continue;
    }
    prepareSegmentCurve(_segCurve, p0, p1, p2, p3, segLen, smoothness);
    for (let s = 0; s < steps; s++) {
      const t1 = (s + 1) / steps;
      const wb = w1 + (w2 - w1) * t1;
      evalSegmentCurveInto(_ptB, p1, p2, _segCurve, t1);
      drawTaperedSegment(ctx, _ptA, _ptB, wa, wb);
      _ptA.x = _ptB.x;
      _ptA.y = _ptB.y;
      wa = wb;
    }
  }

  const lastW = Math.max(widths[n - 1], 0.5);
  ctx.beginPath(); ctx.arc(renderPts[n - 1].x, renderPts[n - 1].y, lastW / 2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function _fillContinuousInkRibbon(targetCtx, renderPts, widths, smoothness, platform, minRenderWidth = 0.45) {
  const n = renderPts.length;
  const minR = Math.max(0.2, minRenderWidth * 0.5);
  const spine = [];
  const pushNode = (x, y, w) => {
    const r = Math.max(minR, w * 0.5);
    const len = spine.length;
    if (len > 0) {
      const prev = spine[len - 1];
      const dSq = (x - prev.x) * (x - prev.x) + (y - prev.y) * (y - prev.y);
      if (dSq < 0.3025) return; // < 0.55px evita inversioni micro-tangenti
    }
    spine.push({ x, y, r });
  };

  pushNode(renderPts[0].x, renderPts[0].y, widths[0]);
  for (let i = 1; i < n; i++) {
    const p0 = renderPts[i >= 2 ? i - 2 : 0];
    const p1 = renderPts[i - 1];
    const p2 = renderPts[i];
    const p3 = renderPts[i + 1 < n ? i + 1 : n - 1];
    const w1 = widths[i - 1];
    const w2 = widths[i];
    const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
    const steps = computePlatformSegmentSteps(segLen, smoothness, platform);
    if (steps === 1) {
      pushNode(p2.x, p2.y, w2);
      continue;
    }
    prepareSegmentCurve(_segCurve, p0, p1, p2, p3, segLen, smoothness);
    for (let s = 0; s < steps; s++) {
      const t1 = (s + 1) / steps;
      const wb = w1 + (w2 - w1) * t1;
      evalSegmentCurveInto(_ptB, p1, p2, _segCurve, t1);
      pushNode(_ptB.x, _ptB.y, wb);
    }
  }

  // Preserva sempre la punta finale esatta senza creare micro-segmenti degeneri
  const lastP = renderPts[n - 1];
  const lastR = Math.max(minR, widths[n - 1] * 0.5);
  if (spine.length >= 2) {
    const tail = spine[spine.length - 1];
    if (fastHypot(lastP.x - tail.x, lastP.y - tail.y) < 0.55) {
      tail.x = lastP.x;
      tail.y = lastP.y;
      tail.r = lastR;
    } else {
      spine.push({ x: lastP.x, y: lastP.y, r: lastR });
    }
  }

  const m = spine.length;
  if (m < 2) {
    const c = spine[0] || { x: renderPts[0].x, y: renderPts[0].y, r: Math.max(minR, widths[0] * 0.5) };
    targetCtx.beginPath();
    targetCtx.arc(c.x, c.y, Math.max(c.r, 0.45), 0, Math.PI * 2);
    targetCtx.fill();
    return;
  }

  const segTx = new Float64Array(m - 1);
  const segTy = new Float64Array(m - 1);
  for (let i = 0; i < m - 1; i++) {
    const dx = spine[i + 1].x - spine[i].x;
    const dy = spine[i + 1].y - spine[i].y;
    const len = fastHypot(dx, dy) || 1;
    segTx[i] = dx / len;
    segTy[i] = dy / len;
  }

  const leftPts = [];
  const rightPts = [];
  const sharpCaps = [];

  const n0x = -segTy[0];
  const n0y = segTx[0];
  leftPts.push({ x: spine[0].x + n0x * spine[0].r, y: spine[0].y + n0y * spine[0].r });
  rightPts.push({ x: spine[0].x - n0x * spine[0].r, y: spine[0].y - n0y * spine[0].r });

  for (let i = 1; i < m - 1; i++) {
    const p = spine[i];
    const r = p.r;
    const tx0 = segTx[i - 1], ty0 = segTy[i - 1];
    const tx1 = segTx[i], ty1 = segTy[i];
    const nAx = -ty0, nAy = tx0;
    const nBx = -ty1, nBy = tx1;
    const dot = tx0 * tx1 + ty0 * ty1;

    if (dot > 0.55) {
      let mx = nAx + nBx;
      let my = nAy + nBy;
      const ml = fastHypot(mx, my);
      if (ml > 1e-4) {
        mx /= ml;
        my /= ml;
        const cosHalf = Math.max(0.78, mx * nAx + my * nAy);
        const miterR = r / cosHalf;
        leftPts.push({ x: p.x + mx * miterR, y: p.y + my * miterR });
        rightPts.push({ x: p.x - mx * miterR, y: p.y - my * miterR });
        continue;
      }
    }

    const cross = tx0 * ty1 - ty0 * tx1;
    let mx = nAx + nBx;
    let my = nAy + nBy;
    const ml = fastHypot(mx, my);
    if (ml > 1e-4) { mx /= ml; my /= ml; }
    else { mx = tx0; my = ty0; }

    leftPts.push({ x: p.x + nAx * r, y: p.y + nAy * r });
    if (cross > 0 && ml > 1e-4) {
      leftPts.push({ x: p.x + mx * r, y: p.y + my * r });
    }
    leftPts.push({ x: p.x + nBx * r, y: p.y + nBy * r });

    rightPts.push({ x: p.x - nAx * r, y: p.y - nAy * r });
    if (cross <= 0 && ml > 1e-4) {
      rightPts.push({ x: p.x - mx * r, y: p.y - my * r });
    }
    rightPts.push({ x: p.x - nBx * r, y: p.y - nBy * r });

    if (dot <= 0.15 && r >= 1.5) {
      sharpCaps.push(p);
    }
  }

  const endIdx = m - 1;
  const nLx = -segTy[m - 2];
  const nLy = segTx[m - 2];
  const endTx = segTx[m - 2];
  const endTy = segTy[m - 2];
  const endP = spine[endIdx];
  leftPts.push({ x: endP.x + nLx * endP.r, y: endP.y + nLy * endP.r });
  rightPts.push({ x: endP.x - nLx * endP.r, y: endP.y - nLy * endP.r });

  targetCtx.beginPath();
  targetCtx.moveTo(leftPts[0].x, leftPts[0].y);
  for (let i = 1; i < leftPts.length; i++) {
    targetCtx.lineTo(leftPts[i].x, leftPts[i].y);
  }

  // Semicerchio finale da +nL a -nL passando per +endT
  const capSteps = 5;
  for (let k = 1; k < capSteps; k++) {
    const a = (k / capSteps) * Math.PI;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    targetCtx.lineTo(
      endP.x + (nLx * ca + endTx * sa) * endP.r,
      endP.y + (nLy * ca + endTy * sa) * endP.r
    );
  }

  for (let i = rightPts.length - 1; i >= 0; i--) {
    targetCtx.lineTo(rightPts[i].x, rightPts[i].y);
  }

  // Semicerchio iniziale da -n0 a +n0 passando per -startT
  const startP = spine[0];
  const startTx = segTx[0];
  const startTy = segTy[0];
  for (let k = 1; k < capSteps; k++) {
    const a = (k / capSteps) * Math.PI;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    targetCtx.lineTo(
      startP.x + (-n0x * ca - startTx * sa) * startP.r,
      startP.y + (-n0y * ca - startTy * sa) * startP.r
    );
  }

  targetCtx.closePath();
  targetCtx.fill();

  if (sharpCaps.length > 0) {
    targetCtx.beginPath();
    for (let i = 0; i < sharpCaps.length; i++) {
      const c = sharpCaps[i];
      targetCtx.moveTo(c.x + c.r, c.y);
      targetCtx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
    }
    targetCtx.fill();
  }
}

// ============================================================
// INCREMENTAL DRAWING
// ============================================================

export function drawIncrementalBatch(ctx, stroke, fromIdx, dpr = 1) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 2) return;
  const firstSegEnd = Math.max(fromIdx || 0, 1);
  if (firstSegEnd >= n) return;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Style info (lineDash, strokeStyle, gco). Va calcolato prima
  // dei branch tratteggio/highlighter/solido.
  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
  const styleInfo = getStrokeStyle(stroke, inkDark);

  // Tratteggio: stroke incrementale con setLineDash.
  //
  // PROBLEMA: se chiamiamo setLineDash ad ogni batch senza accumulare
  // l'offset, il pattern riparte da capo ogni volta → disegnando piano
  // (batch piccoli < periodo del pattern) si vede solo "il primo
  // trattino ripetuto". Inoltre la preview "sembra" proporzionale alla
  // velocità perché batch più grandi mostrano più trattini.
  //
  // FIX: accumuliamo la lunghezza del path già percorso in
  // `stroke._dashOffset` e impostiamo `lineDashOffset = -length`.
  // Il pattern continua esattamente da dove era rimasto.
  if (styleInfo.lineDash && stroke.tool !== 'highlighter') {
    const baseSize = sliderToBaseSize(stroke.size);
    const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
    let sumW = 0;
    for (let i = 0; i < n; i++) {
      const pt = pts[i];
      sumW += computeStrokeWidth(stroke.tool, stroke.size, pt.pressure,
        getTiltNorm(pt), getSpeedNorm(pt), 1.0, baseSize, inkParams);
    }
    const avgW = Math.max(0.6, sumW / n);

    // Init: al primo batch accumula la lunghezza fino a firstSegEnd - 1
    // (dovrebbe essere 0, ma per sicurezza). Nei batch successivi
    // _dashOffset è già aggiornato.
    if (stroke._dashOffset == null) {
      let len = 0;
      for (let i = 1; i < firstSegEnd; i++) {
        len += fastHypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      }
      stroke._dashOffset = len;
    }

    ctx.setLineDash(styleInfo.lineDash);
    ctx.lineDashOffset = -stroke._dashOffset;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = styleInfo.gco;
    ctx.strokeStyle = styleInfo.strokeStyle;
    ctx.lineWidth = avgW;
    ctx.beginPath();
    ctx.moveTo(pts[firstSegEnd - 1].x, pts[firstSegEnd - 1].y);
    for (let i = firstSegEnd; i < n; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();

    // Accumula lunghezza dei nuovi segmenti per il prossimo batch
    for (let i = firstSegEnd; i < n; i++) {
      stroke._dashOffset += fastHypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }

    ctx.restore();
    return;
  }

  // Highlighter: disegna OPACO sull'overlay (alpha al blit).
  // CSS mixBlendMode + opacity sull'overlay canvas fa l'anteprima.
  if (stroke.tool === 'highlighter') {
    const jittered = getDisplayPoints(stroke);
    const baseSize = sliderToBaseSize(stroke.size);
    const lineWidth = Math.max(1, baseSize * 4.0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(jittered[firstSegEnd - 1].x, jittered[firstSegEnd - 1].y);
    for (let i = firstSegEnd; i < n; i++) ctx.lineTo(jittered[i].x, jittered[i].y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const smoothness = _getStrokeSmoothness(stroke);
  const baseSize = sliderToBaseSize(stroke.size);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;

  if (stroke.tool === 'pencil') {
    const startIdx = Math.max(0, firstSegEnd - 1);
    const batchWidths = new Array(n);
    for (let i = startIdx; i < n; i++) {
      const pt = pts[i];
      batchWidths[i] = computeStrokeWidth('pencil', stroke.size, pt.pressure,
        getTiltNorm(pt), getSpeedNorm(pt), 1.0, baseSize, inkParams);
    }
    const spine = _buildPencilSpine(pts, batchWidths, firstSegEnd, n - 1, smoothness);
    if (spine.length > 0) {
      const resolved = getEffectiveColor(stroke.color, inkDark);
      const pattern = _graphitePatternFor(ctx, resolved);
      ctx.globalCompositeOperation = 'source-over';
      _traceSinglePassRibbon(ctx, spine);
      ctx.fillStyle = pattern || resolved;
      ctx.globalAlpha = pattern ? 0.56 : 0.42;
      ctx.fill();
      _drawPencilFlakesFromSpine(ctx, spine, resolved, 1.0, _strokeSeed(stroke), firstSegEnd * 4);
    }
    ctx.restore();
    return;
  }

  const profile = getDeviceProfile(state.platform?.family);
  const minRenderWidth = profile.pressure.minRenderWidthPx;
  const alwaysJoinThin = Boolean(profile.rendering.alwaysJoinThinSegments);
  const jointThreshold = profile.rendering.jointMinWidthThresholdPx;
  const nibMinSpan = profile.rendering.nibTangentMinSpanPx || 0;

  setupStrokeStyle(ctx, stroke, inkDark);
  const unified = canUnifyFillIncremental(stroke.tool);

  if (unified) {
    let cIdx = 0;
    let buf = _circleBuf;
    let prevDx = 0, prevDy = 0, prevLen = 0;

    ctx.beginPath();
    for (let i = firstSegEnd; i < n; i++) {
      const p0 = pts[i >= 2 ? i - 2 : 0];
      const p1 = pts[i - 1];
      const p2 = pts[i];
      const p3 = pts[i + 1 < n ? i + 1 : n - 1];
      const w1 = Math.max(minRenderWidth, computeStrokeWidth(stroke.tool, stroke.size, p1.pressure,
        getTiltNorm(p1), getSpeedNorm(p1), getTaper(i - 1, n, stroke.tool, false), baseSize, inkParams) *
        getPointNibFactor(pts, i - 1, stroke.tool, nibMinSpan));
      const w2 = Math.max(minRenderWidth, computeStrokeWidth(stroke.tool, stroke.size, p2.pressure,
        getTiltNorm(p2), getSpeedNorm(p2), getTaper(i, n, stroke.tool, false), baseSize, inkParams) *
        getPointNibFactor(pts, i, stroke.tool, nibMinSpan));
      const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
      const steps = computePlatformSegmentSteps(segLen, smoothness, state.platform.family);
      if (cIdx + steps * 3 > buf.length) {
        buf = _ensureCircleBuf(cIdx + steps * 3);
      }

      _ptA.x = p1.x;
      _ptA.y = p1.y;
      let wa = w1;
      if (steps === 1) {
        addTaperedSegmentPolygon(ctx, _ptA, p2, wa, w2);
        buf[cIdx++] = _ptA.x;
        buf[cIdx++] = _ptA.y;
        buf[cIdx++] = Math.max(wa, 0.5) * 0.5;
        prevDx = p2.x - _ptA.x;
        prevDy = p2.y - _ptA.y;
        prevLen = segLen;
        continue;
      }
      prepareSegmentCurve(_segCurve, p0, p1, p2, p3, segLen, smoothness);
      for (let s = 0; s < steps; s++) {
        const t1 = (s + 1) / steps;
        const wb = w1 + (w2 - w1) * t1;
        evalSegmentCurveInto(_ptB, p1, p2, _segCurve, t1);
        const sdx = _ptB.x - _ptA.x;
        const sdy = _ptB.y - _ptA.y;
        const sLen = fastHypot(sdx, sdy);
        addTaperedSegmentPolygon(ctx, _ptA, _ptB, wa, wb);
        const needJoint = s === 0 || alwaysJoinThin || (wa > jointThreshold && prevLen > 0.01 && sLen > 0.01 &&
          ((prevDx * sdx + prevDy * sdy) / (prevLen * sLen) < 0.99));
        if (needJoint) {
          buf[cIdx++] = _ptA.x;
          buf[cIdx++] = _ptA.y;
          buf[cIdx++] = Math.max(wa, 0.5) * 0.5;
        }
        prevDx = sdx;
        prevDy = sdy;
        prevLen = sLen;
        _ptA.x = _ptB.x;
        _ptA.y = _ptB.y;
        wa = wb;
      }
    }
    ctx.fill();

    if (cIdx > 0) {
      ctx.beginPath();
      for (let k = 0; k < cIdx; k += 3) {
        const cx = buf[k];
        const cy = buf[k + 1];
        const r = buf[k + 2];
        ctx.moveTo(cx + r, cy);
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }

    if (n >= 2) {
      const tipP2 = pts[n - 1];
      const tipW2 = Math.max(minRenderWidth, computeStrokeWidth(stroke.tool, stroke.size, tipP2.pressure,
        getTiltNorm(tipP2), getSpeedNorm(tipP2), 1.0, baseSize, inkParams) *
        getPointNibFactor(pts, n - 1, stroke.tool, nibMinSpan));
      ctx.beginPath();
      addTaperedSegmentCircle(ctx, tipP2, tipW2);
      ctx.fill();
    }
  } else {
    for (let i = firstSegEnd; i < n; i++) {
      const p0 = pts[i >= 2 ? i - 2 : 0];
      const p1 = pts[i - 1];
      const p2 = pts[i];
      const p3 = pts[i + 1 < n ? i + 1 : n - 1];
      const w1 = Math.max(minRenderWidth, computeStrokeWidth(stroke.tool, stroke.size, p1.pressure,
        getTiltNorm(p1), getSpeedNorm(p1), getTaper(i - 1, n, stroke.tool, false), baseSize, inkParams) *
        getPointNibFactor(pts, i - 1, stroke.tool, nibMinSpan));
      const w2 = Math.max(minRenderWidth, computeStrokeWidth(stroke.tool, stroke.size, p2.pressure,
        getTiltNorm(p2), getSpeedNorm(p2), getTaper(i, n, stroke.tool, false), baseSize, inkParams) *
        getPointNibFactor(pts, i, stroke.tool, nibMinSpan));
      const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
      const steps = computePlatformSegmentSteps(segLen, smoothness, state.platform.family);
      _ptA.x = p1.x;
      _ptA.y = p1.y;
      let wa = w1;
      if (steps === 1) {
        drawTaperedSegment(ctx, _ptA, p2, wa, w2);
        continue;
      }
      prepareSegmentCurve(_segCurve, p0, p1, p2, p3, segLen, smoothness);
      for (let s = 0; s < steps; s++) {
        const t1 = (s + 1) / steps;
        const wb = w1 + (w2 - w1) * t1;
        evalSegmentCurveInto(_ptB, p1, p2, _segCurve, t1);
        drawTaperedSegment(ctx, _ptA, _ptB, wa, wb);
        _ptA.x = _ptB.x;
        _ptA.y = _ptB.y;
        wa = wb;
      }
    }
  }

  ctx.restore();
}

// ============================================================
// SCRIBBLE HELPERS
// ============================================================

export function drawScribbleSegment(ctx, stroke, dpr = 1) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 2) return;
  const p1 = pts[n - 2], p2 = pts[n - 1];
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = SCRIBBLE_ERASE_COLOR;
  ctx.fillStyle = SCRIBBLE_ERASE_COLOR;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(stroke.size * 2, 4);
  ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
  ctx.restore();
}

export function drawScribbleStroke(ctx, stroke, dpr = 1) {
  const pts = stroke.points;
  if (pts.length < 2) return;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = SCRIBBLE_ERASE_COLOR;
  ctx.fillStyle = SCRIBBLE_ERASE_COLOR;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(stroke.size * 2, 4);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
  ctx.restore();
}

// ============================================================
// PENDING SHAPE
// ============================================================

export function drawPendingShape(ctx, forceTargetDark) {
  const ps = state.pendingShape;
  if (!ps) return;

  if (Array.isArray(ps.points) && ps.points.length >= 2) {
    renderFullStroke(ctx, {
      tool: ps.tool,
      color: ps.color,
      size: ps.size,
      opacity: ps.opacity != null ? ps.opacity : 1.0,
      style: ps.style || 'solid',
      inkParams: ps.inkParams,
      points: ps.points
    }, forceTargetDark);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < ps.points.length; i++) {
      const p = ps.points[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = Math.round(maxX - minX);
    const h = Math.round(maxY - minY);
    const midX = (minX + maxX) / 2;
    const label = `${(ps.label || 'Forma').replace(/^Forma:\s*/, '')} · ${w}×${h}px`;

    ctx.save();
    ctx.font = '600 12px Inter, sans-serif';
    const textW = ctx.measureText(label).width;
    const badgeW = textW + 16;
    const badgeH = 22;
    const bx = midX - badgeW / 2;
    const by = Math.max(8, minY - 30);
    ctx.fillStyle = 'rgba(79, 70, 229, 0.94)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.5;
    roundRect(ctx, bx, by, badgeW, badgeH, 11);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, midX, by + badgeH / 2 + 0.5);
    ctx.restore();
    return;
  }

  const startPt = ps.start, endPt = ps.end;
  if (!startPt || !endPt) return;
  const effectiveColor = getEffectiveColor(ps.color, forceTargetDark);

  // Opacità visiva della linea di preview:
  //   - opacity utente dal popover (0.1..1.0)
  //   - pencil: grana interna 0.55 → moltiplicata
  //   - highlighter non entra mai in pendingShape (usa trySnapHighlighter
  //     che modifica in-place), quindi non serve gestirlo qui.
  const userOpacity = ps.opacity != null ? ps.opacity : 1.0;
  const pencilFactor = ps.tool === 'pencil' ? 0.65 : 1.0;
  const lineOpacity = userOpacity * pencilFactor;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = effectiveColor;
  ctx.lineWidth = computeStrokeWidth(ps.tool, ps.size, 0.5, 0, 0, 1.0, null, ps.inkParams);
  ctx.globalAlpha = lineOpacity;

  // Mostra il pattern anche durante lo snap (prima era solo solido)
  const pendingDash = _buildLineDash(ps.style || 'solid', sliderToBaseSize(ps.size));
  if (pendingDash) {
    ctx.setLineDash(pendingDash);
    ctx.lineDashOffset = 0;
  }

  ctx.beginPath();
  ctx.moveTo(startPt.x, startPt.y);
  ctx.lineTo(endPt.x, endPt.y);
  ctx.stroke();
  ctx.globalAlpha = 1;                          // ← reset per maniglie/badge opachi

  const handleRadius = 8;
  [startPt, endPt].forEach(pt => {
    ctx.beginPath();
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#4f46e5';
    ctx.lineWidth = 2.5;
    ctx.arc(pt.x, pt.y, handleRadius, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  });

  const midX = (startPt.x + endPt.x) / 2;
  const midY = (startPt.y + endPt.y) / 2;
  const len = fastHypot(endPt.x - startPt.x, endPt.y - startPt.y);
  const angleDeg = computeLineAngleDegrees(startPt, endPt, state.lineAngleOrigin);
  const label = `${Math.round(len)}px · ${angleDeg}°`;
  ctx.font = '600 13px Inter, sans-serif';
  const textW = ctx.measureText(label).width;
  const padX = 8, badgeW = textW + padX * 2, badgeH = 22;
  const bx = midX - badgeW / 2, by = midY - 36;
  const isSnapped = ps._snapAxis != null;

  ctx.save();
  ctx.fillStyle = isSnapped ? 'rgba(16, 185, 129, 0.95)' : 'rgba(79, 70, 229, 0.95)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = 1.5;
  roundRect(ctx, bx, by, badgeW, badgeH, 11);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(label, midX, by + badgeH / 2 + 0.5);
  ctx.restore();

  ctx.restore();
}

// ============================================================
// BACKGROUND (con colori custom del foglio)
//
// Legge `state.paperColor` e `state.patternColor`:
//   - null  → default del tema (dark ? slate : white/slate)
//   - hex   → override dell'utente
//
// La cache include i colori nella key: quando cambiano, la cache
// missa e il background viene ricostruito.
// ============================================================

function getBackgroundCanvas(patternName, isDark, paperColor, patternColor) {
  const key = `${patternName}|${isDark ? 'dark' : 'light'}|${paperColor || 'auto'}|${patternColor || 'auto'}`;
  if (_bgCache.key === key) return _bgCache.canvas;

  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(PAGE_WIDTH * BACKGROUND_DPR);
  canvas.height = Math.floor(PAGE_HEIGHT * BACKGROUND_DPR);
  const bctx = canvas.getContext('2d');
  bctx.scale(BACKGROUND_DPR, BACKGROUND_DPR);

  // Colori effettivi
  const bgFill     = paperColor   || (isDark ? '#1E293B' : '#FFFFFF');
  const lineColor  = patternColor || (isDark ? '#334155' : '#E2E8F0');
  const dotColor   = patternColor || (isDark ? '#475569' : '#94A3B8');

  bctx.fillStyle = bgFill;
  bctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
  bctx.strokeStyle = lineColor;
  bctx.lineWidth = 1;

  if (patternName === 'ruled') {
    for (let y = 60; y < PAGE_HEIGHT; y += 32) {
      bctx.beginPath(); bctx.moveTo(0, y); bctx.lineTo(PAGE_WIDTH, y); bctx.stroke();
    }
  } else if (patternName === 'grid') {
    for (let x = 0; x < PAGE_WIDTH; x += 25) {
      bctx.beginPath(); bctx.moveTo(x, 0); bctx.lineTo(x, PAGE_HEIGHT); bctx.stroke();
    }
    for (let y = 0; y < PAGE_HEIGHT; y += 25) {
      bctx.beginPath(); bctx.moveTo(0, y); bctx.lineTo(PAGE_WIDTH, y); bctx.stroke();
    }
  } else if (patternName === 'dots') {
    bctx.fillStyle = dotColor;
    for (let x = 20; x < PAGE_WIDTH; x += 20) {
      for (let y = 20; y < PAGE_HEIGHT; y += 24) {
        bctx.beginPath(); bctx.arc(x, y, 1.2, 0, Math.PI * 2); bctx.fill();
      }
    }
  }

  _bgCache = { key, canvas };
  return canvas;
}

export function drawPaperBackground(ctx, isDark) {
  const bg = getBackgroundCanvas(
    state.bgPattern,
    isDark,
    state.paperColor,
    state.patternColor
  );
  ctx.drawImage(bg, 0, 0, PAGE_WIDTH, PAGE_HEIGHT);
}

// ============================================================
// SELECTION OVERLAY
// ============================================================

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

export function renderPendingShapeOnOverlay(pageData) {
  if (!pageData.overlayCtx) return;
  const octx = pageData.overlayCtx;
  const dpr = pageData.overlayDpr || pageData.dpr || 1;
  octx.save();
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawPendingShape(octx, isPaperDark(state.isDarkMode, state.paperColor));
  octx.restore();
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

function _renderDashedStroke(ctx, stroke, styleInfo, isDark, opacity) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 2) return;

  const baseSize = sliderToBaseSize(stroke.size);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;

  // Larghezza: media dei width per-punto (la taper si perde, ma il
  // pattern resta leggibile). Un minimo di 0.6 evita linee invisibili.
  let sumW = 0;
  for (let i = 0; i < n; i++) {
    const pt = pts[i];
    sumW += computeStrokeWidth(stroke.tool, stroke.size, pt.pressure,
      getTiltNorm(pt), getSpeedNorm(pt), 1.0, baseSize, inkParams);
  }
  const avgW = Math.max(0.6, sumW / n);

  ctx.save();
  ctx.setLineDash(styleInfo.lineDash);
  ctx.lineDashOffset = 0;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = styleInfo.gco;
  ctx.strokeStyle = styleInfo.strokeStyle;
  ctx.globalAlpha = opacity;
  ctx.lineWidth = avgW;

  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < n; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
  ctx.restore();
}