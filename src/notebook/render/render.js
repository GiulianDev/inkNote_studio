/**
 * @module features/render/render
 *
 * RENDERING CANVAS — core di disegno stroke (full/incremental/dashed/dot),
 * cache bitmap per-stroke, compositing pagina e blit/clear bbox.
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
 * @see render/ink-ribbon.js
 * @see render/paper-background.js
 */

import { getStrokeBitmap, buildStrokeBitmap } from './stroke-cache.js';
import {
  setNonEnumerable, getRawStrokeBBox,
  computePlatformSegmentSteps,
  prepareSegmentCurve, evalSegmentCurveInto,
  buildGaussianSmoothedPoints,
  bboxesOverlap, clampDirtyRect
} from './stroke-geometry.js';
import { state } from '../../shared/core/state.js';
import {
  PAGE_WIDTH, PAGE_HEIGHT, hexToRgbA, getEffectiveColor, isPaperDark,
  sliderToBaseSize
} from '../../shared/core/canvas-helpers.js';
import { fastHypot } from '../../shared/core/helpers.js';
import {
  getPressureParams,
  computeInkStrokeWidth,
  computeDirectionalNibFactor,
  computeTiltNorm,
  LEGACY_PRESSURE_PARAMS
} from '../tools/ink-calibration.js';
import { getDeviceProfile } from '../platform/profiles/index.js';
import { drawPaperBackground } from './paper-background.js';
import {
  getInkCircleBuffer,
  acquireClearedStrokeScratch,
  addTaperedSegmentPolygon,
  addTaperedSegmentCircle,
  drawTaperedSegment,
  fillContinuousInkRibbon
} from './ink-ribbon.js';
import {
  computeStrokeSeed as _strokeSeed,
  renderPencilDot as _renderPencilDot,
  renderPencilIncrementalSegment as _renderPencilIncrementalSegment,
  renderPencilGraphiteStroke as _renderPencilGraphiteStroke
} from './pencil-grain.js';
import { drawTextBoxOnCanvas } from './text-box-render.js';

const SCRIBBLE_TARGET_COLOR = 'rgba(239, 68, 68, 0.75)';
const HL_JITTER_MAG = 1.2;

const _ptA = { x: 0, y: 0 };
const _ptB = { x: 0, y: 0 };
const _segCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };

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

function _getStrokeSmoothness(stroke) {
  return (stroke && Number.isFinite(stroke.smoothing)) ? stroke.smoothing : state.smoothing;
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

export function drawStrokeWithCache(ctx, stroke, drawDpr, inkDark, isTarget = false, buildDpr = drawDpr) {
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
        fillContinuousInkRibbon(targetCtx, renderPts, widths, smoothness, state.platform?.family, minRenderWidth);
        return;
      }
      let cIdx = 0;
      let buf = getInkCircleBuffer();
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
          buf = getInkCircleBuffer(cIdx + steps * 3 + 3);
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
      if (cIdx + 3 > buf.length) buf = getInkCircleBuffer(cIdx + 3);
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
      const scratch = acquireClearedStrokeScratch(pxW + 4, pxH + 4, scratchMax);
      if (scratch) {
        const sctx = scratch.ctx;
        sctx.save();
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
      batchWidths[i] = computeStrokeWidth(stroke.tool, stroke.size, pt.pressure,
        getTiltNorm(pt), getSpeedNorm(pt), 1.0, baseSize, inkParams);
    }
    const resolved = getEffectiveColor(stroke.color, inkDark);
    _renderPencilIncrementalSegment(ctx, stroke, pts, batchWidths, firstSegEnd, n, smoothness, resolved);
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
    let buf = getInkCircleBuffer();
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
        buf = getInkCircleBuffer(cIdx + steps * 3);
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
// DASHED STROKE RENDERING
// ============================================================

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