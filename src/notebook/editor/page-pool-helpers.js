/**
 * @module features/editor/page-pool-helpers
 *
 * Logica pura per il dimensionamento adattivo della risoluzione canvas (zoom-in / zoom-out)
 * e per l'espansione dinamica del pool sulle pagine visibili a schermo intero durante zoom-out spinto.
 */

export const ZOOM_OUT_DPR_THRESHOLD = 0.85;
export const ZOOM_OUT_MIN_DPR = 0.45;
export const ZOOM_OUT_MAX_POOL_SLOTS = 12;

/**
 * Calcola il DPR target di una pagina in base allo zoom e alla visibilità nel viewport.
 * Sotto `scale < 0.85` (zoom-out spinto) riduce progressivamente il DPR bitmap per
 * alleggerire la memoria GPU/VRAM ed evitare il blackout dei layer su Chromium/Intel HD.
 */
export function computePoolTargetDpr({
  deviceDpr = 1,
  scale = 1,
  visible = true,
  maxZoomDprBoost = 1.3,
  maxRenderDpr = 4,
  isIOS = false,
  pageWidth = 794,
  pageHeight = 1123,
  maxCanvasPixels = 13_500_000
} = {}) {
  const safeDeviceDpr = Math.max(1, Number.isFinite(deviceDpr) ? deviceDpr : 1);
  const safeScale = (Number.isFinite(scale) && scale > 0) ? scale : 1;

  if (safeScale < ZOOM_OUT_DPR_THRESHOLD) {
    const zoomOutFactor = Math.max(0.42, Math.min(1, safeScale * 1.35));
    const rawZoomOutDpr = Math.max(
      ZOOM_OUT_MIN_DPR,
      Math.min(safeDeviceDpr, safeDeviceDpr * zoomOutFactor)
    );
    return Math.round(rawZoomOutDpr * 20) / 20;
  }

  const zoom = Math.max(1, safeScale);
  const extra = Math.min(zoom, maxZoomDprBoost);
  let highDpr = Math.min(safeDeviceDpr * extra, maxRenderDpr);
  if (isIOS && pageWidth > 0 && pageHeight > 0 && maxCanvasPixels > 0) {
    const safeMaxDpr = Math.sqrt(maxCanvasPixels / (pageWidth * pageHeight));
    highDpr = Math.min(highDpr, safeMaxDpr);
  }
  return visible ? highDpr : safeDeviceDpr;
}

/**
 * Calcola il DPR dell'overlay temporaneo della slot.
 * Durante zoom-out spinto limita l'overlay a max 1.0x per dimezzare i buffer GPU inattivi.
 */
export function computePoolOverlayDpr({
  pageDpr = 1,
  maxOverlayDpr = 1.5,
  scale = 1
} = {}) {
  const safePageDpr = Math.max(ZOOM_OUT_MIN_DPR, Number.isFinite(pageDpr) ? pageDpr : 1);
  const safeMax = Math.max(ZOOM_OUT_MIN_DPR, Number.isFinite(maxOverlayDpr) ? maxOverlayDpr : 1.5);
  const safeScale = (Number.isFinite(scale) && scale > 0) ? scale : 1;
  const cap = safeScale < ZOOM_OUT_DPR_THRESHOLD ? Math.min(safeMax, 1.0) : safeMax;
  return Math.min(safePageDpr, cap);
}

/**
 * Determina gli indici pagina da mantenere nel pool e la dimensione target degli slot.
 * Include sempre l'intorno `[activeIndex - poolRadius .. activeIndex + poolRadius]`
 * più tutte le pagine attualmente visibili nel viewport (fino a `maxSlots`), riducendo
 * poi nuovamente gli slot a `minSlots` quando si torna allo zoom normale.
 */
export function computeNeededPoolPages({
  totalPages = 0,
  activeIndex = 0,
  visibleIndices = [],
  poolRadius = 2,
  minSlots = 5,
  maxSlots = ZOOM_OUT_MAX_POOL_SLOTS
} = {}) {
  if (!(totalPages > 0)) {
    return { neededIndices: [], targetSlotCount: minSlots };
  }

  const safeActive = Math.max(0, Math.min(totalPages - 1, activeIndex | 0));
  const lo = Math.max(0, safeActive - poolRadius);
  const hi = Math.min(totalPages - 1, safeActive + poolRadius);

  const visibleSet = new Set();
  if (Array.isArray(visibleIndices)) {
    for (let i = 0; i < visibleIndices.length; i++) {
      const idx = visibleIndices[i] | 0;
      if (idx >= 0 && idx < totalPages) visibleSet.add(idx);
    }
  }

  const candidateSet = new Set(visibleSet);
  for (let i = lo; i <= hi; i++) {
    candidateSet.add(i);
  }

  const sorted = Array.from(candidateSet).sort((a, b) => {
    const aVis = visibleSet.has(a) ? 0 : 1;
    const bVis = visibleSet.has(b) ? 0 : 1;
    if (aVis !== bVis) return aVis - bVis;
    const da = Math.abs(a - safeActive);
    const db = Math.abs(b - safeActive);
    if (da !== db) return da - db;
    return a - b;
  });

  const cap = Math.max(minSlots, maxSlots);
  const neededIndices = sorted.slice(0, cap);
  const targetSlotCount = Math.min(cap, Math.max(minSlots, neededIndices.length));

  return {
    neededIndices,
    targetSlotCount
  };
}
