/**
 * @module notebook/editor/pdf-export-client
 *
 * Dispatcher per `pdf-export.worker.js` (`?worker&inline`) con fallback
 * automatico su main thread se i Web Worker / OffscreenCanvas non sono supportati.
 */

let _worker = null;
let _workerFailed = false;
let _nextId = 1;
const _pending = new Map();

function _supportsPdfWorker() {
  return (
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined'
  );
}

async function _getWorker() {
  if (_workerFailed) return null;
  if (!_supportsPdfWorker()) {
    _workerFailed = true;
    return null;
  }
  if (_worker) return _worker;
  try {
    const { default: PdfExportWorker } = await import('./pdf-export.worker.js?worker&inline');
    if (_workerFailed) return null;
    if (_worker) return _worker;
    _worker = new PdfExportWorker();
    _worker.onmessage = (e) => {
      const { id, ok, buffer, progress, error } = e.data || {};
      const entry = _pending.get(id);
      if (!entry) return;
      if (progress) {
        if (entry.onProgress) entry.onProgress(progress.done, progress.total);
        return;
      }
      _pending.delete(id);
      if (ok && buffer) {
        entry.resolve(new Uint8Array(buffer));
      } else {
        entry.reject(new Error(error || 'pdf worker error'));
      }
    };
    _worker.onerror = (e) => {
      console.warn('[pdf-export] Worker error, fallback main thread:', e.message || e);
      const err = new Error(e.message || 'pdf worker fatal error');
      for (const p of _pending.values()) p.reject(err);
      _pending.clear();
      _worker = null;
      _workerFailed = true;
    };
    return _worker;
  } catch (err) {
    console.warn('[pdf-export] Worker non disponibile, fallback main thread:', err);
    _workerFailed = true;
    return null;
  }
}

export async function generatePdfBytesOffThread(payload, onProgress = null) {
  const worker = await _getWorker();
  if (worker) {
    try {
      return await new Promise((resolve, reject) => {
        const id = _nextId++;
        _pending.set(id, { resolve, reject, onProgress });
        try {
          worker.postMessage({ id, type: 'buildPdf', payload });
        } catch (err) {
          _pending.delete(id);
          reject(err);
        }
      });
    } catch {
      // Fallback trasparente al main thread se il worker fallisce in runtime
    }
  }
  const { buildPdfDocumentCore } = await import('./pdf-export-core.js');
  return buildPdfDocumentCore(payload, onProgress);
}

export function terminatePdfExportWorker() {
  if (_worker) {
    try { _worker.terminate(); } catch {}
    _worker = null;
    for (const p of _pending.values()) p.reject(new Error('pdf worker terminated'));
    _pending.clear();
  }
}
