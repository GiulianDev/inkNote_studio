/**
 * @module notebook/tools/raw-pointer-helpers
 *
 * Helper puri per l'acquisizione sub-frame tramite `pointerrawupdate` senza
 * duplicare i campioni quando nello stesso frame viene emesso anche `pointermove`.
 */

/**
 * Verifica se abilitare `pointerrawupdate` per il profilo e il runtime correnti.
 */
export function shouldUseRawPointerUpdate(profile, win = typeof window !== 'undefined' ? window : null) {
  if (!profile || !profile.input || profile.input.useRawPointerUpdate !== true) return false;
  if (!win) return false;
  return 'onpointerrawupdate' in win;
}

/**
 * Estrae i sotto-eventi coalesced se disponibili, altrimenti ritorna `[e]`.
 */
export function extractPointerEventsBatch(e) {
  if (!e) return [];
  const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
  return (Array.isArray(coalesced) && coalesced.length > 0) ? coalesced : [e];
}

/**
 * Aggiorna lo stato dello stroke corrente dopo aver processato un batch `pointerrawupdate`.
 */
export function markRawPointerUpdateProcessed(stroke, events, fallbackEvent = null) {
  if (!stroke) return 0;
  stroke._sawRawPointerUpdate = true;
  let maxTs = Number.isFinite(stroke._lastRawTimeStamp) ? stroke._lastRawTimeStamp : 0;
  if (Array.isArray(events)) {
    for (let i = 0; i < events.length; i++) {
      const ts = events[i]?.timeStamp;
      if (Number.isFinite(ts) && ts > maxTs) maxTs = ts;
    }
  }
  const fbTs = fallbackEvent?.timeStamp;
  if (Number.isFinite(fbTs) && fbTs > maxTs) maxTs = fbTs;
  stroke._lastRawTimeStamp = maxTs;
  return maxTs;
}

/**
 * Filtra i campioni di `pointermove` già acquisiti via `pointerrawupdate`
 * sullo stesso tratto (`timeStamp <= _lastRawTimeStamp`), preservando eventuali
 * eventi più recenti o i browser in cui `pointerrawupdate` non è mai arrivato.
 */
export function filterUnseenPointerMoveEvents(events, stroke) {
  if (!Array.isArray(events) || events.length === 0) return [];
  if (!stroke || !stroke._sawRawPointerUpdate) return events;

  const lastRawTs = Number.isFinite(stroke._lastRawTimeStamp) ? stroke._lastRawTimeStamp : 0;
  if (lastRawTs <= 0) return events;

  const unseen = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const ts = ev?.timeStamp;
    if (Number.isFinite(ts) && ts > 0 && ts <= lastRawTs) {
      continue;
    }
    unseen.push(ev);
  }
  return unseen;
}
