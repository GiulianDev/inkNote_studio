/**
 * @module notebook/render/hd-zoom-helpers
 *
 * Logica pura per il calcolo della regione HD (ROI) visibile ad alto zoom
 * in stile OneNote: evita di allocare canvas giganti dell'intera pagina A4
 * oltre il 150%, ri-vettorializzando solo la porzione inquadrata con buffer pan.
 */

export const DEFAULT_HD_MAX_DPR = 6.0;
export const DEFAULT_HD_MAX_PIXELS = 4_500_000;
export const DEFAULT_HD_MAX_DIM = 2800;
export const DEFAULT_HD_BUFFER_RATIO = 0.22;
export const DEFAULT_HD_TRIGGER_RATIO = 1.12;

/**
 * Calcola il rettangolo visibile di una pagina in coordinate pagina [0..pageWidth, 0..pageHeight].
 */
export function computeVisiblePageRect({
  pageRect,
  vpRect,
  pageWidth,
  pageHeight
}) {
  if (!pageRect || !vpRect || !pageRect.width || !pageRect.height) return null;
  if (!(pageWidth > 0) || !(pageHeight > 0)) return null;

  const interLeft = Math.max(pageRect.left, vpRect.left);
  const interRight = Math.min(pageRect.right, vpRect.right);
  const interTop = Math.max(pageRect.top, vpRect.top);
  const interBottom = Math.min(pageRect.bottom, vpRect.bottom);

  if (interRight <= interLeft || interBottom <= interTop) return null;

  const minX = Math.max(0, ((interLeft - pageRect.left) / pageRect.width) * pageWidth);
  const maxX = Math.min(pageWidth, ((interRight - pageRect.left) / pageRect.width) * pageWidth);
  const minY = Math.max(0, ((interTop - pageRect.top) / pageRect.height) * pageHeight);
  const maxY = Math.min(pageHeight, ((interBottom - pageRect.top) / pageRect.height) * pageHeight);

  if (maxX <= minX || maxY <= minY) return null;

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY
  };
}

/**
 * Calcola le specifiche del canvas HD ritagliato sulla regione visibile + buffer pan.
 * Ritorna `null` quando la risoluzione base della pagina (`basePageDpr`) è già sufficiente
 * o quando la pagina non è visibile nel viewport.
 */
export function computeHdZoomSpec({
  pageRect,
  vpRect,
  pageWidth,
  pageHeight,
  scale = 1,
  deviceDpr = 1,
  basePageDpr = 1,
  maxHdDpr = DEFAULT_HD_MAX_DPR,
  maxPixels = DEFAULT_HD_MAX_PIXELS,
  maxDim = DEFAULT_HD_MAX_DIM,
  bufferRatio = DEFAULT_HD_BUFFER_RATIO,
  triggerRatio = DEFAULT_HD_TRIGGER_RATIO
}) {
  if (!(scale > 1.05)) return null;
  const effDeviceDpr = Math.max(1, Number.isFinite(deviceDpr) ? deviceDpr : 1);
  const effBaseDpr = Math.max(1, Number.isFinite(basePageDpr) ? basePageDpr : effDeviceDpr);
  const idealDpr = effDeviceDpr * scale;

  if (idealDpr <= effBaseDpr * triggerRatio) return null;

  const vis = computeVisiblePageRect({ pageRect, vpRect, pageWidth, pageHeight });
  if (!vis) return null;

  const padX = Math.max(40, vis.width * bufferRatio);
  const padY = Math.max(40, vis.height * bufferRatio);

  const x = Math.max(0, Math.floor(vis.minX - padX));
  const y = Math.max(0, Math.floor(vis.minY - padY));
  const maxX = Math.min(pageWidth, Math.ceil(vis.maxX + padX));
  const maxY = Math.min(pageHeight, Math.ceil(vis.maxY + padY));
  const w = Math.max(1, maxX - x);
  const h = Math.max(1, maxY - y);

  let dpr = Math.min(idealDpr, maxHdDpr);
  const dimCap = maxDim / Math.max(w, h);
  const areaCap = Math.sqrt(maxPixels / (w * h));
  dpr = Math.min(dpr, dimCap, areaCap);
  dpr = Math.floor(dpr * 100) / 100;

  if (!(dpr > effBaseDpr * 1.08)) return null;

  const pxW = Math.max(1, Math.round(w * dpr));
  const pxH = Math.max(1, Math.round(h * dpr));

  return {
    x,
    y,
    w,
    h,
    dpr,
    pxW,
    pxH
  };
}

/**
 * Verifica se una regione HD esistente copre ancora interamente il rettangolo visibile
 * corrente con una densità DPR adeguata (evita ridisegni durante piccoli pan/scroll).
 */
export function shouldReuseHdRegion(existingSpec, visibleRect, {
  idealDpr,
  maxHdDpr = DEFAULT_HD_MAX_DPR
} = {}) {
  if (!existingSpec || !visibleRect) return false;
  if (!(existingSpec.w > 0) || !(existingSpec.h > 0) || !(existingSpec.dpr > 0)) return false;

  const eps = 1;
  const coversX = visibleRect.minX >= existingSpec.x - eps &&
    visibleRect.maxX <= existingSpec.x + existingSpec.w + eps;
  const coversY = visibleRect.minY >= existingSpec.y - eps &&
    visibleRect.maxY <= existingSpec.y + existingSpec.h + eps;
  if (!coversX || !coversY) return false;

  const targetDpr = Math.min(Math.max(1, idealDpr || 1), maxHdDpr);
  if (existingSpec.dpr < targetDpr * 0.84) return false;
  if (existingSpec.dpr > targetDpr * 1.40) return false;

  return true;
}

/**
 * Verifica se un punto (coordinate pagina) o un BBox cade dentro la regione HD.
 */
export function isPointInsideHdRegion(point, region, margin = 0) {
  if (!point || !region) return false;
  return point.x >= region.x - margin &&
    point.x <= region.x + region.w + margin &&
    point.y >= region.y - margin &&
    point.y <= region.y + region.h + margin;
}

export function doesBBoxOverlapHdRegion(bbox, region, pad = 0) {
  if (!bbox || !region) return false;
  return !(bbox.maxX + pad < region.x ||
    bbox.minX - pad > region.x + region.w ||
    bbox.maxY + pad < region.y ||
    bbox.minY - pad > region.y + region.h);
}
