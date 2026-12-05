/**
 * @module library/library-thumbnail
 *
 * Rendering progressivo e cached delle miniature reali della Pagina 1
 * per le card della libreria (griglia e vista lista), con rasterizzazione
 * off-thread via `render.worker.js` (`OffscreenCanvas` -> `ImageBitmap`)
 * e fallback trasparente su main thread.
 */

import { resolvePaperColors } from '../notebook/render/paper-pattern-spec.js';
import { releaseCanvasSurface } from '../notebook/render/canvas-factory.js';
import { renderLibraryThumbnailsOffThread } from '../notebook/render/render-worker-client.js';
import {
  resolveNotebookThumbnailAppearance,
  buildNotebookThumbnailCacheKey
} from './library-helpers.js';
import {
  LIBRARY_THUMB_W,
  LIBRARY_THUMB_H,
  prepareThumbnailPagePayload
} from './library-thumbnail-core.js';

export { LIBRARY_THUMB_W, LIBRARY_THUMB_H };

const MAX_CACHE_ENTRIES = 120;
const BATCH_SIZE = 4;

/** @type {Map<string, ImageBitmap|HTMLCanvasElement|OffscreenCanvas>} */
const _cache = new Map();

let _queue = [];
let _rafId = null;
let _renderToken = 0;

function _trimCacheIfNeeded() {
  while (_cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = _cache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = _cache.get(oldestKey);
    _cache.delete(oldestKey);
    releaseCanvasSurface(evicted);
  }
}

export function clearNotebookThumbnailCache() {
  for (const val of _cache.values()) {
    releaseCanvasSurface(val);
  }
  _cache.clear();
}

export function invalidateNotebookThumbnailCache(notebookId) {
  if (!notebookId) return;
  const prefix = `${notebookId}|`;
  for (const key of Array.from(_cache.keys())) {
    if (key.startsWith(prefix)) {
      const val = _cache.get(key);
      _cache.delete(key);
      releaseCanvasSurface(val);
    }
  }
}

export function cancelPendingLibraryThumbnails() {
  _renderToken++;
  if (_rafId !== null) {
    cancelAnimationFrame(_rafId);
    _rafId = null;
  }
  _queue = [];
}

function _blitCanvas(sourceSurface, targetCanvas) {
  if (!sourceSurface || !targetCanvas) return;
  if (typeof sourceSurface.width === 'number' && sourceSurface.width === 0) return;
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.drawImage(sourceSurface, 0, 0, targetCanvas.width, targetCanvas.height);
}

/**
 * Disegna in cache + su tutti i canvas target visibili in libreria le miniature
 * della pagina 1, sfruttando cache in memoria e batch off-thread in Worker.
 */
export function scheduleNotebookFirstPageThumbnails({
  items = [],
  firstPagesMap = new Map(),
  isDarkMode = false
} = {}) {
  cancelPendingLibraryThumbnails();
  if (!Array.isArray(items) || items.length === 0) return;

  const missing = [];

  for (const item of items) {
    if (!item || !item.nb || !item.canvas) continue;
    const key = buildNotebookThumbnailCacheKey(item.nb, isDarkMode);
    const cached = _cache.get(key);
    if (cached) {
      _cache.delete(key);
      _cache.set(key, cached);
      _blitCanvas(cached, item.canvas);
    } else {
      missing.push({ nb: item.nb, canvas: item.canvas, key });
    }
  }

  if (missing.length === 0) return;

  const myToken = ++_renderToken;
  _queue = missing;

  const processBatch = async () => {
    if (myToken !== _renderToken || _queue.length === 0) return;

    const batch = _queue.splice(0, BATCH_SIZE);
    const toRenderByKey = new Map();
    const targetsByKey = new Map();

    for (let i = 0; i < batch.length; i++) {
      const entry = batch[i];
      const existing = _cache.get(entry.key);
      if (existing) {
        _blitCanvas(existing, entry.canvas);
        continue;
      }
      if (!targetsByKey.has(entry.key)) {
        targetsByKey.set(entry.key, []);
      }
      targetsByKey.get(entry.key).push(entry.canvas);

      if (!toRenderByKey.has(entry.key)) {
        const pageData = firstPagesMap.get(entry.nb.id) || null;
        toRenderByKey.set(entry.key, {
          key: entry.key,
          nb: {
            id: entry.nb.id,
            pattern: entry.nb.pattern,
            toolbarSettings: entry.nb.toolbarSettings || null
          },
          pageData: prepareThumbnailPagePayload(pageData),
          isDarkMode: !!isDarkMode,
          width: LIBRARY_THUMB_W,
          height: LIBRARY_THUMB_H
        });
      }
    }

    const workerItems = Array.from(toRenderByKey.values());
    if (workerItems.length > 0) {
      const rendered = await renderLibraryThumbnailsOffThread(workerItems);
      if (myToken !== _renderToken) {
        for (let i = 0; i < rendered.length; i++) {
          releaseCanvasSurface(rendered[i]?.bitmap);
        }
        return;
      }

      for (let i = 0; i < rendered.length; i++) {
        const res = rendered[i];
        if (!res || !res.key || !res.bitmap) continue;

        let cachedSurface = _cache.get(res.key);
        if (cachedSurface) {
          releaseCanvasSurface(res.bitmap);
        } else {
          _cache.set(res.key, res.bitmap);
          _trimCacheIfNeeded();
          cachedSurface = res.bitmap;
        }

        const targets = targetsByKey.get(res.key) || [];
        for (let t = 0; t < targets.length; t++) {
          const targetCanvas = targets[t];
          if (targetCanvas && targetCanvas.isConnected !== false) {
            _blitCanvas(cachedSurface, targetCanvas);
          }
        }
      }
    }

    if (myToken !== _renderToken || _queue.length === 0) return;
    _rafId = requestAnimationFrame(() => {
      _rafId = null;
      processBatch();
    });
  };

  processBatch();
}

/**
 * Restituisce i colori di fallback immediato dello sfondo pagina prima che il canvas completi.
 */
export function getNotebookPagePreviewBgColor(nb, isDarkMode = false) {
  const appearance = resolveNotebookThumbnailAppearance(nb, isDarkMode);
  return resolvePaperColors({
    isDark: appearance.isDarkMode,
    paperColor: appearance.paperColor,
    patternColor: appearance.patternColor
  }).bgFill;
}
