// ============================================================
// CACHE BITMAP PER STROKE (pen, pencil, marker, highlighter)
// Supporta tratti solidi e tratteggiati >= 10 punti su `<canvas>` o `ImageBitmap`.
// Eviction LRU O(1) basata su Set con cap su entry e pixel totali.
// ============================================================

import { state } from '../../shared/core/state.js';
import { setNonEnumerable } from './stroke-geometry.js';
import { getPenCapabilities } from '../platform/profiles/index.js';
import {
  createCanvasSurface,
  releaseCanvasSurface
} from './canvas-factory.js';
import {
  MAX_CACHE_ENTRIES,
  MAX_CACHE_PIXELS,
  isStrokeCacheable,
  computeStrokeBitmapSpec,
  renderStrokeOntoSurface
} from './stroke-bitmap-core.js';
import { normalizeSmoothingAlgorithm, DEFAULT_SMOOTHING_ALGORITHM } from '../tools/filters/post-smoothing.js';

export { isStrokeCacheable, computeStrokeBitmapSpec };

const _lruSet = new Set();
let _totalPixels = 0;

function _releaseCanvasBacking(entry) {
  if (!entry) return;
  if (entry.pixels) {
    _totalPixels = Math.max(0, _totalPixels - entry.pixels);
    entry.pixels = 0;
  }
  if (entry.canvas) {
    releaseCanvasSurface(entry.canvas);
    entry.canvas = null;
  }
}

function _evictWhileNeeded(incomingPixels) {
  while (_lruSet.size > 0 && (_lruSet.size >= MAX_CACHE_ENTRIES || _totalPixels + incomingPixels > MAX_CACHE_PIXELS)) {
    const evicted = _lruSet.values().next().value;
    _lruSet.delete(evicted);
    const oldEntry = evicted._cacheCanvas;
    if (oldEntry) _releaseCanvasBacking(oldEntry);
    setNonEnumerable(evicted, '_cacheCanvas', null);
    setNonEnumerable(evicted, '_cacheKey', null);
  }
}

export function getStrokeBitmap(
  stroke,
  dpr,
  isDark,
  smoothness = state.smoothing,
  defaultAlgorithm = state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM
) {
  if (!isStrokeCacheable(stroke)) return null;
  const entry = stroke._cacheCanvas;
  if (!entry || !entry.canvas) return null;
  if (entry.canvas.width === 0 || entry.canvas.height === 0) return null;

  const n = stroke.points.length;
  if (entry.len !== n) return null;
  if (entry.dpr < dpr * 0.9) return null;

  if (stroke.tool !== 'highlighter') {
    const smoothKey = Math.round((smoothness != null ? smoothness : state.smoothing) * 100);
    const algo = normalizeSmoothingAlgorithm(stroke.smoothingAlgorithm || defaultAlgorithm);
    if (entry.isDark !== !!isDark || entry.smoothKey !== smoothKey || (entry.algo && entry.algo !== algo)) {
      return null;
    }
  }

  // LRU touch O(1)
  if (_lruSet.has(stroke)) {
    _lruSet.delete(stroke);
  } else {
    _totalPixels += entry.pixels || 0;
  }
  _lruSet.add(stroke);
  return entry;
}

/**
 * Stabilisce se uno stroke deve essere rasterizzato dal worker in background:
 * salta tratti non cachabili, tratti ancora in post-smoothing asincrono e tratti già in cache.
 */
export function shouldPrewarmStrokeInWorker(
  stroke,
  dpr,
  isDark,
  smoothness = state.smoothing,
  defaultAlgorithm = state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM
) {
  if (!isStrokeCacheable(stroke) || stroke._postSmoothPending) return false;
  return !getStrokeBitmap(stroke, dpr, isDark, smoothness, defaultAlgorithm);
}

export function installStrokeBitmapEntry(stroke, surface, spec) {
  if (!stroke || !surface || !spec || !isStrokeCacheable(stroke) || stroke.points.length !== spec.len) {
    releaseCanvasSurface(surface);
    return null;
  }

  if (stroke._cacheCanvas) {
    invalidateStrokeBitmap(stroke);
  }

  _evictWhileNeeded(spec.pixels);

  const entry = {
    canvas: surface,
    bbox: spec.bbox,
    key: spec.key,
    dpr: spec.dpr,
    isDark: !!spec.isDark,
    smoothKey: spec.smoothKey,
    algo: spec.algo || DEFAULT_SMOOTHING_ALGORITHM,
    len: spec.len,
    pixels: spec.pixels,
    opaqueAlpha: !!spec.opaqueAlpha
  };

  setNonEnumerable(stroke, '_cacheCanvas', entry);
  setNonEnumerable(stroke, '_cacheKey', spec.key);
  _lruSet.add(stroke);
  _totalPixels += spec.pixels;
  return entry;
}

export function buildStrokeBitmap(stroke, dpr, isDark, smoothness = state.smoothing, renderContext = null) {
  const effectiveSmooth = smoothness != null ? smoothness : state.smoothing;
  const defaultAlgo = renderContext?.defaultSmoothingAlgorithm || state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM;
  const spec = computeStrokeBitmapSpec(stroke, dpr, isDark, effectiveSmooth, defaultAlgo);
  if (!spec) return null;

  const canvas = createCanvasSurface(spec.pxW, spec.pxH);
  if (!canvas) return null;

  const ok = renderStrokeOntoSurface(canvas, stroke, spec, renderContext || {
    platformFamily: state.platform?.family || 'desktop',
    defaultSmoothing: state.smoothing,
    defaultSmoothingAlgorithm: defaultAlgo,
    caps: getPenCapabilities()
  });
  if (!ok) {
    releaseCanvasSurface(canvas);
    return null;
  }

  return installStrokeBitmapEntry(stroke, canvas, spec);
}

export function invalidateStrokeBitmap(stroke) {
  if (!stroke || typeof stroke !== 'object') return;
  _lruSet.delete(stroke);
  const entry = stroke._cacheCanvas;
  if (entry) {
    _releaseCanvasBacking(entry);
    setNonEnumerable(stroke, '_cacheCanvas', null);
  }
  if (stroke._cacheKey !== undefined && stroke._cacheKey !== null) {
    setNonEnumerable(stroke, '_cacheKey', null);
  }
}

export function clearStrokeCache() {
  for (const stroke of _lruSet) {
    const entry = stroke._cacheCanvas;
    if (entry) _releaseCanvasBacking(entry);
    setNonEnumerable(stroke, '_cacheCanvas', null);
    setNonEnumerable(stroke, '_cacheKey', null);
  }
  _lruSet.clear();
  _totalPixels = 0;
}

export function getStrokeCacheStats() {
  return {
    entries: _lruSet.size,
    totalPixels: _totalPixels
  };
}