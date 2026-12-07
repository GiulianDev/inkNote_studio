/**
 * @module notebook/tools/filters/dedup
 *
 * Logica pura (zero DOM / zero mutazioni sui punti già catturati) per la sola
 * deduplicazione dei punti coalesced/ripetuti troppo vicini al segnale grezzo
 * (es. campionamento 120/240Hz o eventi sub-pixel ridondanti), adattiva allo zoom.
 *
 * Non applica mai alterazioni XY, media dei centroidi o smoothing: con i filtri a 0%
 * le coordinate originali dello stilo restano identiche 1:1.
 */

/**
 * Calcola la distanza minima di deduplica in coordinate pagina, scalata con lo
 * zoom corrente e con il refresh tier del digitizer (`promotion` vs standard).
 */
export function getZoomAwareDedupMinDistPx(profile, { refreshTier = 'unknown', scale = 1.0 } = {}) {
  const baseMin = Number.isFinite(profile?.input?.dedupCoalescedMinDistPx)
    ? profile.input.dedupCoalescedMinDistPx
    : 0;
  if (!(baseMin > 0)) return 0;
  const tierFactor = refreshTier === 'promotion' ? 0.54 : 0.66;
  const vpScale = Math.max(1.0, Number.isFinite(scale) ? scale : 1.0);
  const invScale = Math.max(0.25, Math.min(1.0, 1 / vpScale));
  return Math.round(Math.min(0.68, Math.max(0.12, baseMin * tierFactor * invScale)) * 1000) / 1000;
}

/**
 * Scarto puro di distanza + variazione pressione: restituisce `true` se `nextPt`
 * è un campione duplicato/sub-risoluzione rispetto a `prevPt` e va ignorato senza
 * alterare né `prevPt` né `nextPt`.
 */
export function shouldDiscardDedupPoint(prevPt, nextPt, minDist, maxPressureDelta = 0.004) {
  if (!prevPt || !nextPt || !(minDist > 0)) return false;
  const d = Math.hypot(nextPt.x - prevPt.x, nextPt.y - prevPt.y);
  const dp = Math.abs((nextPt.pressure || 0) - (prevPt.pressure || 0));
  return d < minDist && dp < maxPressureDelta;
}
