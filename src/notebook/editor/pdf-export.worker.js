/**
 * @module notebook/editor/pdf-export.worker
 *
 * Web Worker dedicato all'esportazione PDF A4 fuori dal thread UI.
 */

import { buildPdfDocumentCore } from './pdf-export-core.js';

self.onmessage = async (e) => {
  const { id, type, payload } = e.data || {};
  if (type !== 'buildPdf') {
    self.postMessage({ id, ok: false, error: `Unknown pdf worker message type: ${type}` });
    return;
  }

  try {
    const pdfBytes = await buildPdfDocumentCore(payload, (done, total) => {
      self.postMessage({ id, progress: { done, total } });
    });
    const out = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
    const buffer = out.byteOffset === 0 && out.byteLength === out.buffer.byteLength
      ? out.buffer
      : out.slice().buffer;
    self.postMessage({ id, ok: true, buffer }, [buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
