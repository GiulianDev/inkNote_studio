/**
 * @module notebook/render/canvas-factory
 *
 * Astrazione pura per superfici canvas compatibile sia con il DOM (`HTMLCanvasElement`)
 * sia con Web Worker (`OffscreenCanvas` + `ImageBitmap`).
 */

export function isWorkerOffscreenSupported() {
  return (
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof ImageBitmap !== 'undefined'
  );
}

/**
 * Crea una superficie 2D utilizzabile sia su main thread che dentro un Web Worker.
 * Di default su DOM usa `<canvas>` per massima compatibilità; dentro un Worker
 * (assenza di `document`) usa `OffscreenCanvas`.
 */
export function createCanvasSurface(width, height, { preferOffscreen = false } = {}) {
  const w = Math.max(1, Math.floor(Number(width) || 1));
  const h = Math.max(1, Math.floor(Number(height) || 1));

  if ((preferOffscreen || typeof document === 'undefined') && typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }
  return null;
}

/**
 * Rilascia in modo sicuro la memoria GPU/RAM di un `HTMLCanvasElement`, `OffscreenCanvas`
 * o `ImageBitmap`.
 */
export function releaseCanvasSurface(surface) {
  if (!surface) return;
  if (typeof surface.close === 'function') {
    try { surface.close(); } catch {}
    return;
  }
  if (typeof surface.width === 'number' && typeof surface.height === 'number') {
    try {
      surface.width = 0;
      surface.height = 0;
    } catch {}
  }
}

/**
 * Converte un `OffscreenCanvas` o `HTMLCanvasElement` in byte PNG.
 *
 * @param {OffscreenCanvas|HTMLCanvasElement} canvas
 * @returns {Promise<Uint8Array>}
 */
export async function canvasSurfaceToPngBytes(canvas) {
  if (!canvas) {
    throw new Error('Superficie canvas mancante');
  }
  if (typeof canvas.convertToBlob === 'function') {
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const buf = await blob.arrayBuffer();
    return new Uint8Array(buf);
  }
  if (typeof canvas.toBlob === 'function') {
    return new Promise((resolve, reject) => {
      canvas.toBlob(async (blob) => {
        if (!blob) {
          reject(new Error('Impossibile convertire la pagina in PNG'));
          return;
        }
        try {
          const buf = await blob.arrayBuffer();
          resolve(new Uint8Array(buf));
        } catch (err) {
          reject(err);
        }
      }, 'image/png');
    });
  }
  throw new Error('Export PNG non supportato su questa superficie canvas');
}
