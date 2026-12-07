/**
 * @module notebook/render/render.worker
 *
 * Web Worker per rasterizzazione OffscreenCanvas in background:
 *   - Cache bitmap per tratti (`ImageBitmap` zero-copy verso main thread)
 *   - Pre-warm pagine adiacenti dopo zoom o cambio pagina
 *   - Miniature Pagina 1 per la libreria
 */

import { renderStrokeOntoSurface } from './stroke-bitmap-core.js';
import { computePostSmoothedPoints, normalizeSmoothingAlgorithm } from '../tools/filters/post-smoothing.js';
import {
  LIBRARY_THUMB_W,
  LIBRARY_THUMB_H,
  paintLibraryThumbnailOntoSurface
} from '../../library/library-thumbnail-core.js';

let _scratch = null;

function _ensureOffscreen(w, h) {
  const safeW = Math.max(1, Math.floor(Number(w) || 1));
  const safeH = Math.max(1, Math.floor(Number(h) || 1));
  if (!_scratch) {
    _scratch = new OffscreenCanvas(safeW, safeH);
  } else {
    if (_scratch.width !== safeW) _scratch.width = safeW;
    if (_scratch.height !== safeH) _scratch.height = safeH;
  }
  return _scratch;
}

async function _exportBitmap(offscreen) {
  if (typeof offscreen.transferToImageBitmap === 'function') {
    return offscreen.transferToImageBitmap();
  }
  return createImageBitmap(offscreen);
}

self.onmessage = async (e) => {
  const { id, type } = e.data || {};
  try {
    if (type === 'smoothStroke') {
      const {
        points = [],
        smoothness = 0,
        algorithm = 'auto',
        platform = 'desktop',
        captureScale = 1.0
      } = e.data;
      const algo = normalizeSmoothingAlgorithm(algorithm);
      const result = computePostSmoothedPoints(points, {
        smoothness,
        algorithm: algo,
        platform,
        captureScale
      });
      self.postMessage({ id, ok: true, result });
      return;
    }

    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('OffscreenCanvas non supportato nel worker');
    }

    if (type === 'renderStrokeBitmaps') {
      const { tasks = [], renderContext = null } = e.data;
      const results = [];
      const transfer = [];

      for (let i = 0; i < tasks.length; i++) {
        const task = tasks[i];
        if (!task || !task.stroke || !task.spec) continue;
        const surface = _ensureOffscreen(task.spec.pxW, task.spec.pxH);
        const ok = renderStrokeOntoSurface(surface, task.stroke, task.spec, renderContext);
        if (!ok) continue;
        const bitmap = await _exportBitmap(surface);
        results.push({
          idx: task.idx,
          spec: task.spec,
          bitmap
        });
        transfer.push(bitmap);
      }

      self.postMessage({ id, ok: true, result: results }, transfer);
      return;
    }

    if (type === 'renderLibraryThumbnails') {
      const { items = [] } = e.data;
      const results = [];
      const transfer = [];

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item || !item.key) continue;
        const w = item.width || LIBRARY_THUMB_W;
        const h = item.height || LIBRARY_THUMB_H;
        const surface = _ensureOffscreen(w, h);
        const ok = paintLibraryThumbnailOntoSurface(surface, {
          nb: item.nb,
          pageData: item.pageData,
          isDarkMode: !!item.isDarkMode
        });
        if (!ok) continue;
        const bitmap = await _exportBitmap(surface);
        results.push({ key: item.key, bitmap });
        transfer.push(bitmap);
      }

      self.postMessage({ id, ok: true, result: results }, transfer);
      return;
    }

    throw new Error(`Unknown render worker message type: ${type}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
