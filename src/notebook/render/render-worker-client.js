/**
 * @module notebook/render/render-worker-client
 *
 * Dispatcher asincrono verso `render.worker.js` (`?worker&inline`) con:
 *   - Coda seriale a priorità per non saturare la CPU dual-core di Surface Go 1
 *   - Pausa e cancellazione immediata durante la scrittura live (`state.isDrawing`)
 *   - Pre-warm a micro-batch dei tratti per pagine adiacenti e post-zoom
 *   - Rilascio sicuro degli `ImageBitmap` scartati + fallback trasparente su main thread
 */

import RenderWorker from './render.worker.js?worker&inline';
import { state } from '../../shared/core/state.js';
import { getPenCapabilities } from '../platform/profiles/index.js';
import { isPaperDark } from './canvas-helpers.js';
import {
  isWorkerOffscreenSupported,
  createCanvasSurface,
  releaseCanvasSurface
} from './canvas-factory.js';
import {
  computeStrokeBitmapSpec,
  serializeStrokeForRenderWorker,
  renderStrokeOntoSurface
} from './stroke-bitmap-core.js';
import {
  installStrokeBitmapEntry,
  shouldPrewarmStrokeInWorker
} from './stroke-cache.js';

export { shouldPrewarmStrokeInWorker };
import { normalizeSmoothingAlgorithm, DEFAULT_SMOOTHING_ALGORITHM } from '../tools/filters/post-smoothing.js';
import { paintLibraryThumbnailOntoSurface } from '../../library/library-thumbnail-core.js';

function _getStrokeSmoothness(stroke, fallback = 0) {
  return (stroke && Number.isFinite(stroke.smoothing)) ? stroke.smoothing : fallback;
}

// Micro-batch piccoli: su Surface Go 1 permette di interrompere il background
// nel giro di pochi millisecondi se l'utente tocca il foglio con la stilo.
const PREWARM_BATCH_SIZE = 6;
const RESUME_DELAY_MS = 180;

let _worker = null;
let _workerFailed = false;
let _nextId = 1;
const _pending = new Map();

let _pausedForDrawing = false;
let _resumeTimer = null;
let _prewarmGen = 0;
let _cancelGen = 0;

/** @type {Array<object>} */
const _prewarmQueue = [];
let _prewarmActive = false;

function _getWorker(requireOffscreen = true) {
  if (_workerFailed) return null;
  if (typeof Worker === 'undefined') {
    _workerFailed = true;
    return null;
  }
  if (requireOffscreen && !isWorkerOffscreenSupported()) {
    return null;
  }
  if (_worker) return _worker;
  try {
    _worker = new RenderWorker();
    _worker.onmessage = (e) => {
      const { id, ok, result, error } = e.data || {};
      const entry = _pending.get(id);
      if (!entry) {
        _releaseResultBitmaps(result);
        return;
      }
      _pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || 'render worker error'));
    };
    _worker.onerror = (e) => {
      console.warn('[render-worker] Worker error, fallback main thread:', e.message || e);
      const err = new Error(e.message || 'render worker fatal error');
      for (const p of _pending.values()) p.reject(err);
      _pending.clear();
      _worker = null;
      _workerFailed = true;
    };
    return _worker;
  } catch (err) {
    console.warn('[render-worker] Worker non disponibile, fallback main thread:', err);
    _workerFailed = true;
    return null;
  }
}

export function isSmoothWorkerAvailable() {
  return !_workerFailed && typeof Worker !== 'undefined';
}

function _releaseResultBitmaps(result) {
  if (!Array.isArray(result)) return;
  for (let i = 0; i < result.length; i++) {
    if (result[i] && result[i].bitmap) {
      releaseCanvasSurface(result[i].bitmap);
    }
  }
}

function _callWorker(type, payload, requireOffscreen = true) {
  const worker = _getWorker(requireOffscreen);
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const id = _nextId++;
    _pending.set(id, { resolve, reject });
    try {
      worker.postMessage({ id, type, ...payload });
    } catch (err) {
      _pending.delete(id);
      reject(err);
    }
  });
}

function _getRenderContextSnapshot() {
  return {
    platformFamily: state.platform?.family || 'desktop',
    defaultSmoothing: state.smoothing,
    defaultSmoothingAlgorithm: state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM,
    caps: getPenCapabilities()
  };
}

/**
 * Calcola in background nel Web Worker i punti smussati post-tratto
 * (Ibrido Bézier, Gaussiana OneNote o Polinomio di Chebyshev) senza bloccare il main thread.
 */
export async function schedulePostSmoothStrokeInWorker(stroke, renderContext = null) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length < 4) return null;
  const smoothness = _getStrokeSmoothness(stroke, state.smoothing);
  if (!(smoothness > 0.005)) return null;

  const ctxSnap = renderContext || _getRenderContextSnapshot();
  const platform = ctxSnap.platformFamily || 'desktop';
  const algo = normalizeSmoothingAlgorithm(
    stroke.smoothingAlgorithm || ctxSnap.defaultSmoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM
  );
  const captureScale = (Number.isFinite(stroke.captureScale) && stroke.captureScale > 0)
    ? stroke.captureScale
    : 1.0;
  const cacheKey = `${pts.length}|${Math.round(smoothness * 100)}|${algo}|${platform}|${Math.round(captureScale * 100)}`;

  const serializedPts = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    serializedPts[i] = {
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

  try {
    const points = await _callWorker('smoothStroke', {
      points: serializedPts,
      smoothness,
      algorithm: algo,
      platform,
      captureScale
    }, false);
    if (!Array.isArray(points)) return null;
    return { cacheKey, points };
  } catch {
    return null;
  }
}

/**
 * Sospende immediatamente il pre-warm in background mentre l'utente disegna,
 * incrementando il generation token per scartare batch obsoleti al ritorno.
 */
export function setRenderWorkerDrawingPaused(paused) {
  if (_resumeTimer !== null) {
    clearTimeout(_resumeTimer);
    _resumeTimer = null;
  }
  if (paused) {
    _pausedForDrawing = true;
    _prewarmGen++;
    return;
  }
  _resumeTimer = setTimeout(() => {
    _resumeTimer = null;
    if (state.isDrawing || state.currentStroke) return;
    _pausedForDrawing = false;
    _drainPrewarmQueue();
  }, RESUME_DELAY_MS);
}

/**
 * Svuota la coda di pre-warm (es. al cambio quaderno o reset pool).
 */
export function cancelBackgroundPagePrewarm() {
  _prewarmGen++;
  _cancelGen++;
  if (_resumeTimer !== null) {
    clearTimeout(_resumeTimer);
    _resumeTimer = null;
  }
  _prewarmQueue.length = 0;
}

/**
 * Accoda il pre-warm dei tratti pesanti di una pagina (o post-zoom) nel Worker.
 * Quando tutti i batch della pagina sono pronti (e la pagina non è diventata visibile
 * nel frattempo con invalidazione), invoca `onComplete(page, appliedCount)`.
 */
export function schedulePagePrewarmInWorker(page, {
  dpr = page?.dpr || 1,
  inkDark = isPaperDark(state.isDarkMode, state.paperColor),
  onComplete = null,
  delayMs = 0
} = {}) {
  if (!page || !Array.isArray(page.strokes) || page.strokes.length === 0) {
    if (onComplete) onComplete(page, 0);
    return;
  }

  // Rimuovi eventuale job già in coda per la stessa pagina
  for (let i = _prewarmQueue.length - 1; i >= 0; i--) {
    if (_prewarmQueue[i].page === page) {
      _prewarmQueue.splice(i, 1);
    }
  }

  _prewarmQueue.push({
    page,
    dpr,
    inkDark: !!inkDark,
    cancelGen: _cancelGen,
    onComplete,
    renderContext: _getRenderContextSnapshot()
  });

  if (!_pausedForDrawing && !state.isDrawing) {
    const safeDelay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
    if (safeDelay > 0) {
      if (_resumeTimer !== null) {
        clearTimeout(_resumeTimer);
      }
      _resumeTimer = setTimeout(() => {
        _resumeTimer = null;
        if (_pausedForDrawing || state.isDrawing) return;
        _drainPrewarmQueue();
      }, safeDelay);
    } else {
      _drainPrewarmQueue();
    }
  }
}

async function _drainPrewarmQueue() {
  if (_prewarmActive || _pausedForDrawing || state.isDrawing) return;
  const worker = _getWorker();
  if (!worker) {
    // Nessun Worker OffscreenCanvas: svuota notificando così il caller non resta appeso
    while (_prewarmQueue.length > 0) {
      const job = _prewarmQueue.shift();
      if (job?.onComplete) job.onComplete(job.page, 0);
    }
    return;
  }

  _prewarmActive = true;
  try {
    while (_prewarmQueue.length > 0) {
      if (_pausedForDrawing || state.isDrawing) break;

      const job = _prewarmQueue[0];
      if (!job || job.cancelGen !== _cancelGen || !job.page || !Array.isArray(job.page.strokes)) {
        _prewarmQueue.shift();
        continue;
      }

      const { page, dpr, inkDark, renderContext } = job;
      const defaultSmooth = renderContext.defaultSmoothing;
      const defaultAlgo = renderContext.defaultSmoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM;
      const batchTasks = [];
      const strokeRefs = [];

      for (let i = 0; i < page.strokes.length && batchTasks.length < PREWARM_BATCH_SIZE; i++) {
        const stroke = page.strokes[i];
        const smooth = _getStrokeSmoothness(stroke, defaultSmooth);
        if (!shouldPrewarmStrokeInWorker(stroke, dpr, inkDark, smooth, defaultAlgo)) continue;
        const spec = computeStrokeBitmapSpec(stroke, dpr, inkDark, smooth, defaultAlgo);
        if (!spec) continue;
        const serialized = serializeStrokeForRenderWorker(stroke);
        if (!serialized) continue;
        batchTasks.push({ idx: batchTasks.length, stroke: serialized, spec });
        strokeRefs.push(stroke);
      }

      if (batchTasks.length === 0) {
        _prewarmQueue.shift();
        if (job.onComplete) job.onComplete(page, job._applied || 0);
        continue;
      }

      const expectedGen = _prewarmGen;
      const results = await _callWorker('renderStrokeBitmaps', {
        tasks: batchTasks,
        renderContext
      });

      if (!Array.isArray(results)) {
        // Fallback o worker disabilitato
        _prewarmQueue.shift();
        if (job.onComplete) job.onComplete(page, job._applied || 0);
        continue;
      }

      if (_pausedForDrawing || expectedGen !== _prewarmGen) {
        _releaseResultBitmaps(results);
        break;
      }

      let applied = 0;
      for (let r = 0; r < results.length; r++) {
        const res = results[r];
        const targetStroke = res && strokeRefs[res.idx];
        if (!targetStroke || !res.bitmap || !res.spec) {
          if (res?.bitmap) releaseCanvasSurface(res.bitmap);
          continue;
        }
        const installed = installStrokeBitmapEntry(targetStroke, res.bitmap, res.spec);
        if (installed) applied++;
      }
      job._applied = (job._applied || 0) + applied;

      // Se tutti i tratti di questa pagina sono ora cachati (o nulla più resta), chiudi il job
      if (applied === 0) {
        _prewarmQueue.shift();
        if (job.onComplete) job.onComplete(page, job._applied);
      }
    }
  } catch {
    // Silenzioso: se il worker fallisce, le callback vengono drenate e il main thread renderizza comunque
    while (_prewarmQueue.length > 0) {
      const job = _prewarmQueue.shift();
      if (job?.onComplete) job.onComplete(job.page, job._applied || 0);
    }
  } finally {
    _prewarmActive = false;
  }
}

/**
 * Renderizza un batch di miniature Pagina 1 nel Worker (`OffscreenCanvas` -> `ImageBitmap`)
 * con fallback automatico al main thread se il Worker non è disponibile.
 */
export async function renderLibraryThumbnailsOffThread(items = []) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const worker = _getWorker();
  if (worker) {
    try {
      const results = await _callWorker('renderLibraryThumbnails', { items });
      if (Array.isArray(results)) {
        return results;
      }
    } catch {
      // Fallback trasparente su main thread sotto
    }
  }

  const out = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || !item.key) continue;
    const surface = createCanvasSurface(item.width || 240, item.height || 339);
    if (!surface) continue;
    paintLibraryThumbnailOntoSurface(surface, {
      nb: item.nb,
      pageData: item.pageData,
      isDarkMode: !!item.isDarkMode
    });
    out.push({ key: item.key, bitmap: surface });
  }
  return out;
}

/**
 * Termina il Render Worker e libera risorse (cleanup al `pagehide`/`beforeunload`).
 */
export function terminateRenderWorker() {
  cancelBackgroundPagePrewarm();
  if (_resumeTimer !== null) {
    clearTimeout(_resumeTimer);
    _resumeTimer = null;
  }
  _pausedForDrawing = false;
  if (_worker) {
    try { _worker.terminate(); } catch {}
    _worker = null;
    for (const p of _pending.values()) p.reject(new Error('render worker terminated'));
    _pending.clear();
  }
}

/**
 * Helper puro utile anche nei test per verificare se un singolo tratto può essere rasterizzato
 * con lo stesso renderer su una superficie qualsiasi.
 */
export function buildSingleStrokeSurfaceFallback(stroke, dpr, isDark, smoothness, renderContext = null) {
  const spec = computeStrokeBitmapSpec(stroke, dpr, isDark, smoothness);
  if (!spec) return null;
  const surface = createCanvasSurface(spec.pxW, spec.pxH);
  if (!surface) return null;
  const ok = renderStrokeOntoSurface(surface, stroke, spec, renderContext);
  if (!ok) {
    releaseCanvasSurface(surface);
    return null;
  }
  return { surface, spec };
}
