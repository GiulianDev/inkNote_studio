/**
 * @module features/viewport/viewport-bounds
 *
 * Calcolo puro dei limiti orizzontali del viewport (#canvasContainer in #viewport).
 *
 * Comportamento:
 * - `horizontalScrollLock === false` (opzione disattivata):
 *   comportamento libero originale `[min(0, vw - contentW), max(0, vw - contentW)]`.
 * - `horizontalScrollLock === true` (default):
 *   - Se la larghezza scalata del foglio (`pageW`) rientra nello spazio disponibile
 *     (`pageW <= vw`, es. 100% su desktop/tablet largo o qualsiasi zoom-out),
 *     blocca X al centro esatto `(vw - contentW) / 2` in stile GoodNotes.
 *   - Se `pageW > vw` (es. zoom-in oltre la larghezza viewport, oppure su mobile stretto),
 *     consente lo scorrimento orizzontale con transizione continua a partire dal centro
 *     fino ai bordi completi del contenitore `[vw - contentW, 0]`.
 */

/**
 * Calcola i limiti orizzontali `[minX, maxX]` e se lo scorrimento X è bloccato al centro.
 *
 * @param {object} params
 * @param {number} params.vw                    Larghezza utile del viewport (px)
 * @param {number} params.contentW              Larghezza scalata di `#canvasContainer` (px)
 * @param {number} [params.pageW]               Larghezza scalata del foglio `.page-wrapper` (px)
 * @param {boolean} [params.horizontalScrollLock=true]
 * @returns {{ minX: number, maxX: number, centeredX: number, isLockedCentered: boolean }}
 */
export function computeHorizontalBounds({
  vw,
  contentW,
  pageW = contentW,
  horizontalScrollLock = true
}) {
  const safeVw = Number.isFinite(vw) && vw > 0 ? vw : 0;
  const safeContentW = Number.isFinite(contentW) && contentW > 0 ? contentW : 0;
  const safePageW = Number.isFinite(pageW) && pageW > 0 ? pageW : safeContentW;
  const centeredX = (safeVw - safeContentW) / 2;

  if (!horizontalScrollLock) {
    const deltaX = safeVw - safeContentW;
    return {
      minX: Math.min(0, deltaX),
      maxX: Math.max(0, deltaX),
      centeredX,
      isLockedCentered: false
    };
  }

  // Tolleranza sub-pixel per evitare tremolii quando pageW === vw per arrotondamento float.
  const pageOverflow = safePageW - safeVw;
  if (pageOverflow <= 0.5) {
    return {
      minX: centeredX,
      maxX: centeredX,
      centeredX,
      isLockedCentered: true
    };
  }

  const containerOverflow = Math.max(pageOverflow, safeContentW - safeVw);
  const halfSpan = Math.min(containerOverflow / 2, pageOverflow);

  return {
    minX: centeredX - halfSpan,
    maxX: centeredX + halfSpan,
    centeredX,
    isLockedCentered: false
  };
}
