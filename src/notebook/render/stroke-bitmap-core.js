/**
 * @module notebook/render/stroke-bitmap-core
 *
 * Logica pura (zero DOM) condivisa fra main thread (`stroke-cache.js`) e
 * `render.worker.js` per dimensionamento, chiavi cache, serializzazione
 * e rasterizzazione di singoli tratti su `OffscreenCanvas` o `<canvas>`.
 */

import { renderFullStroke } from './stroke-renderer.js';
import { sliderToBaseSize } from './canvas-helpers.js';
import { getStrokeBBoxRect, setNonEnumerable } from './stroke-geometry.js';
import { normalizeSmoothingAlgorithm, DEFAULT_SMOOTHING_ALGORITHM } from '../tools/filters/post-smoothing.js';

export const MAX_CACHE_ENTRIES = 900;
export const MAX_CACHE_PIXELS = 36_000_000;
export const MAX_SINGLE_STROKE_PIXELS = 4_000_000;
export const MIN_CACHE_POINTS = 10;
export const CACHEABLE_TOOLS = new Set(['pen', 'pencil', 'marker', 'highlighter']);

export function isStrokeCacheable(stroke) {
  return Boolean(
    stroke &&
    CACHEABLE_TOOLS.has(stroke.tool) &&
    Array.isArray(stroke.points) &&
    stroke.points.length >= MIN_CACHE_POINTS
  );
}

export function buildStrokeCacheKey(stroke, dpr, isDark, smoothKey, algo = DEFAULT_SMOOTHING_ALGORITHM) {
  const dprKey = Math.round(dpr * 100);
  if (stroke.tool === 'highlighter') {
    return `hl|${dprKey}`;
  }
  return `${stroke.tool}|${dprKey}|${isDark ? 'd' : 'l'}|${smoothKey}|${normalizeSmoothingAlgorithm(algo)}`;
}

export function computeStrokeBitmapSpec(
  stroke,
  dpr,
  isDark,
  smoothness = 0,
  defaultAlgorithm = DEFAULT_SMOOTHING_ALGORITHM
) {
  if (!isStrokeCacheable(stroke)) return null;

  const pad = Math.max(28, Math.ceil(sliderToBaseSize(stroke.size) * 4 + 12));
  const bbox = getStrokeBBoxRect(stroke, pad);
  if (!bbox || bbox.w <= 0 || bbox.h <= 0) return null;

  const pxW = Math.max(1, Math.ceil(bbox.w * dpr));
  const pxH = Math.max(1, Math.ceil(bbox.h * dpr));
  const pixels = pxW * pxH;
  if (pixels > MAX_SINGLE_STROKE_PIXELS) return null;

  const smoothKey = Math.round((Number.isFinite(smoothness) ? smoothness : 0) * 100);
  const algo = normalizeSmoothingAlgorithm(stroke.smoothingAlgorithm || defaultAlgorithm);
  const key = buildStrokeCacheKey(stroke, dpr, isDark, smoothKey, algo);
  const isOpaqueUnified = (stroke.tool === 'pen' || stroke.tool === 'marker') && (!stroke.style || stroke.style === 'solid');

  return {
    bbox,
    pxW,
    pxH,
    pixels,
    dpr,
    isDark: !!isDark,
    smoothKey,
    algo,
    key,
    len: stroke.points.length,
    opaqueAlpha: isOpaqueUnified
  };
}

export function serializeStrokeForRenderWorker(stroke) {
  if (!stroke || !Array.isArray(stroke.points)) return null;
  const pts = stroke.points;
  const points = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    points[i] = {
      x: p.x,
      y: p.y,
      pressure: p.pressure != null ? p.pressure : 0.5,
      tiltX: p.tiltX || 0,
      tiltY: p.tiltY || 0,
      speed: p.speed || 0,
      pointerType: p.pointerType || 'pen',
      timeStamp: p.timeStamp || 0
    };
  }
  let postSmoothCache = null;
  const cachedSmooth = stroke._postSmoothCache;
  if (cachedSmooth && typeof cachedSmooth.key === 'string' && Array.isArray(cachedSmooth.points)) {
    const sPts = cachedSmooth.points;
    const copied = new Array(sPts.length);
    for (let i = 0; i < sPts.length; i++) {
      const sp = sPts[i];
      copied[i] = {
        x: sp.x,
        y: sp.y,
        pressure: sp.pressure != null ? sp.pressure : 0.5,
        tiltX: sp.tiltX || 0,
        tiltY: sp.tiltY || 0,
        speed: sp.speed || 0,
        pointerType: sp.pointerType || 'pen',
        timeStamp: sp.timeStamp || 0
      };
    }
    postSmoothCache = {
      key: cachedSmooth.key,
      points: copied
    };
  }
  return {
    tool: stroke.tool,
    color: stroke.color,
    size: stroke.size,
    opacity: stroke.opacity,
    style: stroke.style || 'solid',
    smoothing: stroke.smoothing,
    smoothingAlgorithm: stroke.smoothingAlgorithm || null,
    captureScale: stroke.captureScale || 1.0,
    inkParams: stroke.inkParams ? { ...stroke.inkParams } : null,
    postSmoothCache,
    points
  };
}

export function renderStrokeOntoSurface(canvas, stroke, spec, renderContext = null) {
  if (!canvas || !stroke || !spec) return false;
  if (canvas.width !== spec.pxW) canvas.width = spec.pxW;
  if (canvas.height !== spec.pxH) canvas.height = spec.pxH;

  if (!stroke._postSmoothCache && stroke.postSmoothCache && typeof stroke.postSmoothCache.key === 'string' && Array.isArray(stroke.postSmoothCache.points)) {
    setNonEnumerable(stroke, '_postSmoothCache', stroke.postSmoothCache);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, spec.pxW, spec.pxH);
  ctx.scale(spec.pxW / spec.bbox.w, spec.pxH / spec.bbox.h);
  ctx.translate(-spec.bbox.x, -spec.bbox.y);

  const baseOpts = {
    platformFamily: renderContext?.platformFamily || 'desktop',
    defaultSmoothing: renderContext?.defaultSmoothing != null ? renderContext.defaultSmoothing : 0,
    defaultSmoothingAlgorithm: renderContext?.defaultSmoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM,
    caps: renderContext?.caps || null
  };

  if (stroke.tool === 'highlighter') {
    renderFullStroke(ctx, stroke, spec.isDark, null, { ...baseOpts, opaqueHighlighter: true });
  } else if (spec.opaqueAlpha) {
    renderFullStroke(ctx, stroke, spec.isDark, null, { ...baseOpts, opaqueStroke: true });
  } else {
    renderFullStroke(ctx, stroke, spec.isDark, null, baseOpts);
  }
  return true;
}
