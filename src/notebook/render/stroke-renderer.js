/**
 * @module features/render/stroke-renderer
 *
 * Motore di disegno per singolo tratto (pen, pencil, marker, highlighter):
 * rendering completo, incrementale, tratteggiato e punto singolo.
 *
 * Modulo estratto da render.js per disaccoppiare `stroke-cache.js` e `render.js`
 * senza dipendenze circolari.
 */

import {
  setNonEnumerable,
  computePlatformSegmentSteps,
  prepareSegmentCurve,
  evalSegmentCurveInto
} from './stroke-geometry.js';
import {
  getPostSmoothedStrokePoints,
  normalizeSmoothingAlgorithm,
  DEFAULT_SMOOTHING_ALGORITHM
} from '../tools/filters/post-smoothing.js';
import { state } from '../../shared/core/state.js';
import {
  hexToRgbA,
  getEffectiveColor,
  isPaperDark,
  sliderToBaseSize
} from './canvas-helpers.js';
import { fastHypot } from '../../shared/core/helpers.js';
import {
  getPressureParams,
  computeInkStrokeWidth,
  computeDirectionalNibFactor,
  computeTiltNorm,
  LEGACY_PRESSURE_PARAMS
} from '../tools/ink/pen-style.js';
import { getDeviceProfile, getPenCapabilities } from '../platform/profiles/index.js';
import {
  getInkCircleBuffer,
  acquireClearedStrokeScratch,
  addTaperedSegmentPolygon,
  addTaperedSegmentCircle,
  drawTaperedSegment
} from './ink-ribbon.js';
import {
  computeStrokeSeed as _strokeSeed,
  renderPencilDot as _renderPencilDot,
  renderPencilIncrementalSegment as _renderPencilIncrementalSegment,
  renderPencilGraphiteStroke as _renderPencilGraphiteStroke
} from './pencil-grain.js';

const HL_JITTER_MAG = 1.2;

const _ptA = { x: 0, y: 0 };
const _ptB = { x: 0, y: 0 };
const _segCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };

function getTiltNorm(pt) {
  return computeTiltNorm(pt);
}

function getSpeedNorm(pt) {
  if (!pt || !pt.speed) return 0;
  return Math.min(1, pt.speed / 8);
}

export function computeDynamicExitTaper(pts, idx, tool, includeExit = true, nOverride = null) {
  const n = Array.isArray(pts) ? pts.length : (nOverride || 0);
  if (tool !== 'pen' || n < 5) return 1.0;
  if (idx === 0) return 0.86;
  if (idx === 1) return 0.94;
  if (!includeExit || idx < n - 3) return 1.0;

  if (!Array.isArray(pts)) {
    if (idx === n - 1) return 0.84;
    if (idx === n - 2) return 0.94;
    return 1.0;
  }

  const pLast = pts[n - 1];
  const pPrev = pts[n - 2];
  const sLast = Number.isFinite(pLast?.speed) ? pLast.speed : 0;
  const sPrev = Number.isFinite(pPrev?.speed) ? pPrev.speed : 0;
  const peakSpeed = Math.max(sLast, sPrev * 0.9);

  let speedFactor;
  if (peakSpeed > 0) {
    speedFactor = Math.min(1, peakSpeed / 9.0);
  } else {
    const endDist = fastHypot((pLast?.x || 0) - (pPrev?.x || 0), (pLast?.y || 0) - (pPrev?.y || 0));
    speedFactor = endDist > 2.0 ? Math.min(1, (endDist - 1.5) / 14.0) : 0;
  }

  const pRefA = Number.isFinite(pts[n - 4]?.pressure) ? pts[n - 4].pressure : 0.5;
  const pRefB = Number.isFinite(pts[n - 3]?.pressure) ? pts[n - 3].pressure : pRefA;
  const pAnchor = Math.max(pRefA, pRefB);
  const pTip = Number.isFinite(pLast?.pressure) ? pLast.pressure : pAnchor;
  const pPreTip = Number.isFinite(pPrev?.pressure) ? pPrev.pressure : pTip;
  const pEndMin = Math.min(pTip, pPreTip);
  const relDrop = pAnchor > pEndMin
    ? Math.min(1, (pAnchor - pEndMin) / Math.max(0.12, pAnchor))
    : 0;

  const intensity = Math.min(1, Math.max(0, speedFactor * 0.62 + relDrop * 0.52));

  if (idx === n - 1) return 0.96 - 0.58 * intensity;
  if (idx === n - 2) return 0.98 - 0.32 * intensity;
  if (idx === n - 3) return 1.00 - 0.12 * intensity;
  return 1.0;
}

function getTaper(idx, n, tool, includeExit = true, pts = null) {
  return computeDynamicExitTaper(pts, idx, tool, includeExit, n);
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

function _jitterAt(seed, i) {
  let s = (seed + i * 2654435761) >>> 0;
  s = (s * 1664525 + 1013904223) >>> 0;
  return (s / 0xFFFFFFFF) * 2 - 1;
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

export function _buildLineDash(style, baseSize) {
  if (!style || style === 'solid') return null;
  const s = Math.max(0.8, baseSize);
  if (style === 'dashed')        return [s * 4, s * 3];
  if (style === 'dashed-large')  return [s * 9, s * 6];
  if (style === 'dotted')        return [0.1, s * 3];
  if (style === 'dash-dot')      return [s * 4, s * 2, 0.1, s * 2];
  return null;
}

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

  const lineDash = _buildLineDash(stroke.style, sliderToBaseSize(stroke.size));

  const result = { key, strokeStyle, fillStyle, gco, lineDash };
  setNonEnumerable(stroke, '_styleCache', result);
  return result;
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

export function getStrokeSmoothness(stroke) {
  return (stroke && Number.isFinite(stroke.smoothing)) ? stroke.smoothing : state.smoothing;
}

export function renderStrokeDot(ctx, dpr, stroke, inkDark, {
  applyHighlighterComposite = true,
  applyOpacity = true,
  offsetX = 0,
  offsetY = 0
} = {}) {
  const pts = stroke?.points;
  if (!ctx || !pts || pts.length === 0) return;
  const pt = pts[0];
  const opacity = applyOpacity && stroke.opacity != null ? stroke.opacity : 1.0;

  ctx.save();
  ctx.setTransform(dpr || 1, 0, 0, dpr || 1, -(offsetX || 0) * (dpr || 1), -(offsetY || 0) * (dpr || 1));

  if (stroke.tool === 'highlighter') {
    if (applyHighlighterComposite) {
      ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
      ctx.globalAlpha = opacity;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1.0;
    }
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
    const minRenderWidth = getDeviceProfile(state.platform?.family).pressure.minRenderWidthPx;
    const minDotWidth = Math.max(minRenderWidth, 0.72);
    const w = Math.max(minDotWidth, computeStrokeWidth(stroke.tool, stroke.size, pt.pressure, getTiltNorm(pt), getSpeedNorm(pt), 1.0, baseSize, inkParams));
    ctx.beginPath(); ctx.arc(pt.x, pt.y, w / 2, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

export function drawDotOnly(pageData, stroke) {
  if (!pageData || !pageData.ctx) return;
  const dpr = pageData.dpr || 1;
  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
  renderStrokeDot(pageData.ctx, dpr, stroke, inkDark, { applyHighlighterComposite: true });
}

export function computeStrokePointWidth(stroke, pt) {
  const baseSize = sliderToBaseSize(stroke.size);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
  return computeStrokeWidth(
    stroke.tool,
    stroke.size,
    pt.pressure,
    getTiltNorm(pt),
    getSpeedNorm(pt),
    1.0,
    baseSize,
    inkParams
  );
}

export function computeAverageStrokeWidth(stroke) {
  const pts = stroke?.points || [];
  const n = pts.length;
  if (n === 0) return 0.6;
  const baseSize = sliderToBaseSize(stroke.size);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
  let sumW = 0;
  for (let i = 0; i < n; i++) {
    const pt = pts[i];
    sumW += computeStrokeWidth(
      stroke.tool,
      stroke.size,
      pt.pressure,
      getTiltNorm(pt),
      getSpeedNorm(pt),
      1.0,
      baseSize,
      inkParams
    );
  }
  return Math.max(0.6, sumW / n);
}

export function invalidateStrokeLiveWidths(stroke) {
  if (!stroke || typeof stroke !== 'object') return;
  if (stroke._liveWidths !== undefined && stroke._liveWidths !== null) {
    setNonEnumerable(stroke, '_liveWidths', null);
  }
  if (stroke._renderVectorsCache !== undefined && stroke._renderVectorsCache !== null) {
    setNonEnumerable(stroke, '_renderVectorsCache', null);
  }
}

export function invalidateStrokeRenderVectors(stroke) {
  if (!stroke || typeof stroke !== 'object') return;
  if (stroke._renderVectorsCache !== undefined && stroke._renderVectorsCache !== null) {
    setNonEnumerable(stroke, '_renderVectorsCache', null);
  }
}

function _ensureLiveBaseWidths(stroke, baseSize, inkParams) {
  const pts = stroke?.points;
  const n = pts ? pts.length : 0;
  let cache = stroke?._liveWidths;
  if (
    !cache ||
    cache.ptsRef !== pts ||
    cache.tool !== stroke.tool ||
    cache.size !== stroke.size ||
    cache.inkParamsRef !== inkParams ||
    cache.len > n
  ) {
    const reuseBuf = (cache && Array.isArray(cache.baseWidths)) ? cache.baseWidths : [];
    reuseBuf.length = 0;
    cache = {
      ptsRef: pts,
      tool: stroke.tool,
      size: stroke.size,
      inkParamsRef: inkParams,
      len: 0,
      baseWidths: reuseBuf
    };
    if (stroke && typeof stroke === 'object') {
      setNonEnumerable(stroke, '_liveWidths', cache);
    }
  }
  const baseWidths = cache.baseWidths;
  if (cache.len < n) {
    if (baseWidths.length < n) baseWidths.length = n;
    for (let i = cache.len; i < n; i++) {
      const pt = pts[i];
      baseWidths[i] = computeStrokeWidth(
        stroke.tool,
        stroke.size,
        pt.pressure,
        getTiltNorm(pt),
        getSpeedNorm(pt),
        1.0,
        baseSize,
        inkParams
      );
    }
    cache.len = n;
  }
  return baseWidths;
}

export function computeFullStrokePointsAndWidths(
  stroke,
  platformFamily = state.platform?.family,
  defaultSmoothing = state.smoothing,
  opts = null
) {
  const pts = stroke?.points || [];
  const profile = getDeviceProfile(platformFamily);
  const resolvedPlatform = profile.family;
  const minRenderWidth = profile.pressure.minRenderWidthPx;
  const nibMinSpan = profile.rendering.nibTangentMinSpanPx || 0;
  const smoothness = (stroke && Number.isFinite(stroke.smoothing)) ? stroke.smoothing : defaultSmoothing;
  const defaultAlgo = normalizeSmoothingAlgorithm(
    opts?.defaultSmoothingAlgorithm || state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM
  );
  const algo = normalizeSmoothingAlgorithm(stroke?.smoothingAlgorithm || defaultAlgo);
  const skipPostSmooth = Boolean(opts?.skipPostSmooth || stroke?._postSmoothPending);
  const renderPts = skipPostSmooth
    ? pts
    : getPostSmoothedStrokePoints(stroke, smoothness, resolvedPlatform, algo);
  const rn = renderPts.length;
  const baseSize = sliderToBaseSize(stroke.size);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;

  const smoothKey = Math.round((Number.isFinite(smoothness) ? smoothness : 0) * 100);
  const vecKey = `${resolvedPlatform}|${smoothKey}|${algo}|${skipPostSmooth ? 1 : 0}|${stroke.tool}|${stroke.size}|${pts.length}|${rn}`;
  const cachedVec = stroke?._renderVectorsCache;
  if (
    cachedVec &&
    cachedVec.key === vecKey &&
    cachedVec.ptsRef === pts &&
    cachedVec.renderPtsRef === renderPts &&
    cachedVec.inkParamsRef === inkParams &&
    cachedVec.widths.length === rn
  ) {
    return {
      profile,
      minRenderWidth,
      nibMinSpan,
      smoothness,
      renderPts,
      widths: cachedVec.widths,
      baseSize,
      inkParams
    };
  }

  const liveCache = stroke?._liveWidths;
  const canReuseLiveBase = (
    renderPts === pts &&
    liveCache &&
    liveCache.ptsRef === pts &&
    liveCache.tool === stroke.tool &&
    liveCache.size === stroke.size &&
    liveCache.inkParamsRef === inkParams &&
    liveCache.len >= rn
  );
  const liveBaseWidths = canReuseLiveBase ? liveCache.baseWidths : null;

  const widths = new Array(rn);
  const isPen = stroke.tool === 'pen';
  if (liveBaseWidths && !isPen) {
    for (let i = 0; i < rn; i++) {
      widths[i] = Math.max(minRenderWidth, liveBaseWidths[i]);
    }
  } else if (liveBaseWidths && isPen) {
    for (let i = 0; i < rn; i++) {
      const taper = getTaper(i, rn, 'pen', true, renderPts);
      let wRaw;
      if (taper === 1.0) {
        wRaw = liveBaseWidths[i];
      } else {
        const pt = renderPts[i];
        wRaw = computeStrokeWidth(
          'pen',
          stroke.size,
          pt.pressure,
          getTiltNorm(pt),
          getSpeedNorm(pt),
          taper,
          baseSize,
          inkParams
        );
      }
      widths[i] = Math.max(minRenderWidth, wRaw * getPointNibFactor(renderPts, i, 'pen', nibMinSpan));
    }
  } else {
    for (let i = 0; i < rn; i++) {
      const pt = renderPts[i];
      const wRaw = computeStrokeWidth(
        stroke.tool,
        stroke.size,
        pt.pressure,
        getTiltNorm(pt),
        getSpeedNorm(pt),
        getTaper(i, rn, stroke.tool, true, renderPts),
        baseSize,
        inkParams
      );
      widths[i] = Math.max(minRenderWidth, wRaw * getPointNibFactor(renderPts, i, stroke.tool, nibMinSpan));
    }
  }

  if (stroke && typeof stroke === 'object') {
    setNonEnumerable(stroke, '_renderVectorsCache', {
      key: vecKey,
      ptsRef: pts,
      renderPtsRef: renderPts,
      inkParamsRef: inkParams,
      widths
    });
  }

  return {
    profile,
    minRenderWidth,
    nibMinSpan,
    smoothness,
    renderPts,
    widths,
    baseSize,
    inkParams
  };
}

export function renderFullStroke(ctx, stroke, forceTargetDark, overrideColor = null, opts = null) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 1) return;

  const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
  const styleInfo = getStrokeStyle(stroke, forceTargetDark);
  if (styleInfo.lineDash && stroke.tool !== 'highlighter' && !overrideColor) {
    _renderDashedStroke(ctx, stroke, styleInfo, forceTargetDark, opacity);
    return;
  }

  if (stroke.tool === 'highlighter' && !overrideColor) {
    const jittered = getDisplayPoints(stroke);
    const baseSize = sliderToBaseSize(stroke.size);
    const lineWidth = Math.max(1, baseSize * 4.0);
    const opaqueHL = !!(opts && opts.opaqueHighlighter);
    ctx.save();
    ctx.globalCompositeOperation = opaqueHL ? 'source-over' : (forceTargetDark ? 'screen' : 'multiply');
    ctx.globalAlpha = opaqueHL ? ((opts && opts.opaqueAlpha != null) ? opts.opaqueAlpha : 1.0) : opacity;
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
    const pt = pts[0];
    const minRenderWidth = getDeviceProfile(opts?.platformFamily || state.platform?.family).pressure.minRenderWidthPx;
    const minDotWidth = Math.max(minRenderWidth, 0.72);
    const w = Math.max(minDotWidth, computeStrokePointWidth(stroke, pt));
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
    ctx.beginPath(); ctx.arc(pt.x, pt.y, w / 2, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    return;
  }

  const platformFamily = opts?.platformFamily || state.platform?.family;
  const defaultSmoothing = opts?.defaultSmoothing != null ? opts.defaultSmoothing : state.smoothing;
  const renderCaps = opts?.caps || getPenCapabilities();

  const {
    profile,
    minRenderWidth,
    smoothness,
    renderPts,
    widths
  } = computeFullStrokePointsAndWidths(stroke, platformFamily, defaultSmoothing, opts);
  const rn = renderPts.length;
  const alwaysJoinThin = Boolean(profile.rendering.alwaysJoinThinSegments);
  const jointThreshold = profile.rendering.jointMinWidthThresholdPx;

  if (stroke.tool === 'pencil' && !overrideColor) {
    _renderPencilGraphiteStroke(
      ctx,
      stroke,
      renderPts,
      widths,
      smoothness,
      getEffectiveColor(stroke.color, forceTargetDark),
      opacity,
      { platformFamily, caps: renderCaps }
    );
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
      let cIdx = 0;
      let buf = getInkCircleBuffer();
      let prevDx = 0, prevDy = 0, prevLen = 0;

      targetCtx.beginPath();
      for (let i = 1; i < rn; i++) {
        const p0 = renderPts[i >= 2 ? i - 2 : 0];
        const p1 = renderPts[i - 1];
        const p2 = renderPts[i];
        const p3 = renderPts[i + 1 < rn ? i + 1 : rn - 1];
        const w1 = widths[i - 1], w2 = widths[i];
        const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
        const steps = computePlatformSegmentSteps(segLen, smoothness, platformFamily, renderCaps);
        if (cIdx + steps * 3 + 3 > buf.length) {
          buf = getInkCircleBuffer(cIdx + steps * 3 + 3);
        }

        _ptA.x = p1.x;
        _ptA.y = p1.y;
        let wa = w1;
        if (steps === 1) {
          addTaperedSegmentPolygon(targetCtx, _ptA, p2, wa, w2, minRenderWidth);
          buf[cIdx++] = _ptA.x;
          buf[cIdx++] = _ptA.y;
          buf[cIdx++] = Math.max(wa, minRenderWidth) * 0.5;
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
          addTaperedSegmentPolygon(targetCtx, _ptA, _ptB, wa, wb, minRenderWidth);
          const needJoint = s === 0 || alwaysJoinThin || (wa > jointThreshold && prevLen > 0.01 && sLen > 0.01 &&
            ((prevDx * sdx + prevDy * sdy) / (prevLen * sLen) < 0.99));
          if (needJoint) {
            buf[cIdx++] = _ptA.x;
            buf[cIdx++] = _ptA.y;
            buf[cIdx++] = Math.max(wa, minRenderWidth) * 0.5;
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

      if (cIdx + 3 > buf.length) buf = getInkCircleBuffer(cIdx + 3);
      buf[cIdx++] = renderPts[rn - 1].x;
      buf[cIdx++] = renderPts[rn - 1].y;
      buf[cIdx++] = Math.max(widths[rn - 1], 0.5) * 0.5;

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

    if (!overrideColor && !opaqueStroke && opacity < 0.999) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxW = 1;
      for (let i = 0; i < rn; i++) {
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

  for (let i = 1; i < rn; i++) {
    const p0 = renderPts[i >= 2 ? i - 2 : 0];
    const p1 = renderPts[i - 1];
    const p2 = renderPts[i];
    const p3 = renderPts[i + 1 < rn ? i + 1 : rn - 1];
    const w1 = widths[i - 1], w2 = widths[i];
    const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
    const steps = computePlatformSegmentSteps(segLen, smoothness, platformFamily, renderCaps);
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

  const lastW = Math.max(widths[rn - 1], 0.5);
  ctx.beginPath(); ctx.arc(renderPts[rn - 1].x, renderPts[rn - 1].y, lastW / 2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

export function drawIncrementalBatch(ctx, stroke, fromIdx, dpr = 1, offsetX = 0, offsetY = 0) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 2) return;
  const firstSegEnd = Math.max(fromIdx || 0, 1);
  if (firstSegEnd >= n) return;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, -(offsetX || 0) * dpr, -(offsetY || 0) * dpr);

  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
  const styleInfo = getStrokeStyle(stroke, inkDark);

  if (styleInfo.lineDash && stroke.tool !== 'highlighter') {
    const baseSize = sliderToBaseSize(stroke.size);
    const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
    const baseWidths = _ensureLiveBaseWidths(stroke, baseSize, inkParams);
    let sumW = 0;
    for (let i = 0; i < n; i++) {
      sumW += baseWidths[i];
    }
    const avgW = Math.max(0.6, sumW / n);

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

    for (let i = firstSegEnd; i < n; i++) {
      stroke._dashOffset += fastHypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }

    ctx.restore();
    return;
  }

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

  const baseSize = sliderToBaseSize(stroke.size);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;

  if (stroke.tool === 'pencil') {
    const baseWidths = _ensureLiveBaseWidths(stroke, baseSize, inkParams);
    const resolved = getEffectiveColor(stroke.color, inkDark);
    _renderPencilIncrementalSegment(ctx, stroke, pts, baseWidths, firstSegEnd, n, 0, resolved);
    ctx.restore();
    return;
  }

  const profile = getDeviceProfile(state.platform?.family);
  const minRenderWidth = profile.pressure.minRenderWidthPx;
  const nibMinSpan = profile.rendering.nibTangentMinSpanPx || 0;

  setupStrokeStyle(ctx, stroke, inkDark);
  const unified = canUnifyFillIncremental(stroke.tool);
  const baseWidths = _ensureLiveBaseWidths(stroke, baseSize, inkParams);
  const isPen = stroke.tool === 'pen';
  const computeLiveWidthAt = (idx) => {
    const rawW = baseWidths[idx];
    if (!isPen) return Math.max(minRenderWidth, rawW);
    const taper = getTaper(idx, n, stroke.tool, false);
    const nib = getPointNibFactor(pts, idx, stroke.tool, nibMinSpan);
    return Math.max(minRenderWidth, rawW * taper * nib);
  };

  // Scrittura live: rendering incrementale puro (nessuna suddivisione/curva di post-smoothing)
  if (unified) {
    let cIdx = 0;
    const buf = getInkCircleBuffer(Math.max(3, (n - firstSegEnd) * 3));

    let w1 = computeLiveWidthAt(firstSegEnd - 1);
    ctx.beginPath();
    for (let i = firstSegEnd; i < n; i++) {
      const p1 = pts[i - 1];
      const p2 = pts[i];
      const w2 = computeLiveWidthAt(i);

      addTaperedSegmentPolygon(ctx, p1, p2, w1, w2, minRenderWidth);
      buf[cIdx++] = p1.x;
      buf[cIdx++] = p1.y;
      buf[cIdx++] = Math.max(w1, minRenderWidth) * 0.5;
      w1 = w2;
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
      ctx.beginPath();
      addTaperedSegmentCircle(ctx, tipP2, w1, minRenderWidth);
      ctx.fill();
    }
  } else {
    let w1 = computeLiveWidthAt(firstSegEnd - 1);
    for (let i = firstSegEnd; i < n; i++) {
      const p1 = pts[i - 1];
      const p2 = pts[i];
      const w2 = computeLiveWidthAt(i);
      drawTaperedSegment(ctx, p1, p2, w1, w2, minRenderWidth);
      w1 = w2;
    }
  }

  ctx.restore();
}

function _renderDashedStroke(ctx, stroke, styleInfo, _isDark, opacity) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 2) return;

  const baseSize = sliderToBaseSize(stroke.size);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
  const baseWidths = _ensureLiveBaseWidths(stroke, baseSize, inkParams);

  let sumW = 0;
  for (let i = 0; i < n; i++) {
    sumW += baseWidths[i];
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
