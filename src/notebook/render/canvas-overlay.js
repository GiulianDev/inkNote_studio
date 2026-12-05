/**
 * @module features/render/canvas-overlay
 *
 * Helper condivisi di pulizia per il canvas overlay della pagina.
 */

import { releaseHdLiveSurface } from './hd-zoom.js';

export function clearOverlayBBox(pageData, bbox) {
  if (!pageData || !pageData.overlayCtx || !bbox) return;
  const dpr = pageData.overlayDpr || pageData.dpr || 1;
  const octx = pageData.overlayCtx;
  const x = Math.max(0, Math.floor(bbox.minX * dpr));
  const y = Math.max(0, Math.floor(bbox.minY * dpr));
  const right = Math.ceil(bbox.maxX * dpr);
  const bottom = Math.ceil(bbox.maxY * dpr);
  const w = Math.max(0, right - x);
  const h = Math.max(0, bottom - y);
  if (w > 0 && h > 0) {
    octx.save();
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(x, y, w, h);
    octx.restore();
  }
  if (pageData.overlayCanvas) {
    pageData.overlayCanvas.style.opacity = '';
    pageData.overlayCanvas.style.mixBlendMode = '';
  }
}

/**
 * Svuota completamente l'overlay della pagina e resetta eventuale anteprima CSS.
 */
export function clearOverlay(pageData) {
  if (!pageData || !pageData.overlayCtx) return;
  const octx = pageData.overlayCtx;
  octx.save();
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, pageData.overlayCanvas.width, pageData.overlayCanvas.height);
  octx.restore();
  if (pageData.overlayCanvas) {
    pageData.overlayCanvas.style.opacity = '';
    pageData.overlayCanvas.style.mixBlendMode = '';
  }
  releaseHdLiveSurface(pageData);
}
