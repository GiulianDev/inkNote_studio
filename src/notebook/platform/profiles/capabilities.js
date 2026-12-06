/**
 * @module notebook/platform/profiles/capabilities
 *
 * Telemetria hardware/runtime per profilazione adattiva di tablet e stilo
 * (es. iPad Pro ProMotion 120/240Hz vs iPad Air/classico 60Hz,
 * Surface Slim Pen 2 4096 livelli vs Surface Go 1 / MPP 1.5, S Pen / USI,
 * Apple Pencil 1/2/Pro con pressione dinamica vs Pencil USB-C a pressione fissa,
 * presenza di hover e tilt) senza introdurre lag o allocazioni nel percorso caldo.
 */

function _median(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Classifica il tier di refresh in base alla mediana dei delta temporali (ms).
 * - `'promotion'`: <= 11.5 ms (~120Hz / 240Hz ProMotion)
 * - `'standard'`: > 11.5 ms (~60Hz)
 */
export function classifyRefreshTier(medianDtMs) {
  if (!Number.isFinite(medianDtMs) || medianDtMs <= 0) return 'unknown';
  return medianDtMs <= 11.5 ? 'promotion' : 'standard';
}

/**
 * Classifica la risoluzione di quantizzazione della pressione in base al passo
 * minimo osservato tra campioni consecutivi (`pressureStepMin`).
 * - `'none'`: stilo a pressione costante (`hasDynamicPressure === false`)
 * - `'high'`: >= 1024..4096+ livelli nativi (`step <= 0.0022`)
 * - `'medium'`: ~512 livelli (`0.0022 < step <= 0.0034`)
 * - `'low'`: <= 256 livelli (`step > 0.0034` confermato su >= 12 delta)
 */
export function classifyPressureResolution({
  hasDynamicPressure = null,
  pressureStepMin = null,
  deltaCount = 0,
  fineStepCount = 0
} = {}) {
  if (hasDynamicPressure === false) {
    return { tier: 'none', estimatedLevels: 1 };
  }
  if (hasDynamicPressure !== true || !Number.isFinite(pressureStepMin) || pressureStepMin <= 0) {
    return { tier: 'unknown', estimatedLevels: null };
  }

  const estimatedLevels = Math.min(
    8192,
    Math.max(16, Math.round(1 / Math.max(pressureStepMin, 1 / 8192)))
  );

  if (pressureStepMin <= 0.0016 && (fineStepCount >= 2 || deltaCount >= 4)) {
    return { tier: 'high', estimatedLevels };
  }
  if (pressureStepMin <= 0.0022 && deltaCount >= 6) {
    return { tier: 'high', estimatedLevels };
  }
  if (pressureStepMin <= 0.0034 && deltaCount >= 6) {
    return { tier: 'medium', estimatedLevels };
  }
  if (deltaCount >= 12 && pressureStepMin > 0.0034) {
    return { tier: 'low', estimatedLevels };
  }
  return { tier: 'unknown', estimatedLevels };
}

/**
 * Crea un tracker leggero e puro della telemetria penna/display durante la sessione.
 * Mantiene uno snapshot in cache invalidato lazy così `getSnapshot()` costa O(1)
 * e zero allocazioni nei loop di campionamento/rendering (zero impatto su Surface Go 1).
 */
export function createPenCapabilityTracker({ maxSamples = 64 } = {}) {
  const pointerDtWindow = [];
  const frameDtWindow = [];
  const pressureSamples = [];

  let lastPointerTs = 0;
  let lastPointerId = null;
  let hoverSupported = false;
  let hasTilt = false;
  let totalPenSamples = 0;
  let penMovesSinceDown = 0;

  let pMin = Infinity;
  let pMax = -Infinity;
  let prevActivePressure = null;
  let prevActivePointerId = null;
  let minPressureStep = Infinity;
  let pressureDeltaCount = 0;
  let fineStepCount = 0;

  let _dirty = true;
  let _cachedSnapshot = null;

  function _pushBounded(arr, value) {
    arr.push(value);
    if (arr.length > maxSamples) arr.shift();
  }

  function recordFrameInterval(dtMs) {
    if (!Number.isFinite(dtMs) || dtMs < 2 || dtMs > 45) return;
    _pushBounded(frameDtWindow, dtMs);
    _dirty = true;
  }

  function _recordSingleEvent(ev, isCoalesced = false) {
    if (!ev) return;
    const pType = ev.pointerType;
    if (pType !== 'pen' && pType !== 'eraser') return;

    const ts = Number.isFinite(ev.timeStamp) ? ev.timeStamp : 0;
    const pid = ev.pointerId ?? null;
    if (ts > 0 && lastPointerTs > 0 && pid === lastPointerId) {
      const dt = ts - lastPointerTs;
      if (dt >= 1.5 && dt <= 45) {
        _pushBounded(pointerDtWindow, dt);
      }
    }
    if (ts > 0) {
      lastPointerTs = ts;
      lastPointerId = pid;
    }

    const rawP = Number.isFinite(ev.pressure) ? ev.pressure : 0;
    const buttons = typeof ev.buttons === 'number' ? ev.buttons : 0;

    // Hover penna reale: pointermove penna con buttons===0 e pressure===0 fuori contatto
    if (!isCoalesced && buttons === 0 && rawP <= 0) {
      hoverSupported = true;
      prevActivePressure = null;
    }

    if ((buttons > 0 || rawP > 0) && rawP > 0) {
      totalPenSamples++;
      penMovesSinceDown++;
      _pushBounded(pressureSamples, rawP);
      if (rawP < pMin) pMin = rawP;
      if (rawP > pMax) pMax = rawP;

      if (prevActivePressure !== null && pid === prevActivePointerId) {
        const dp = Math.abs(rawP - prevActivePressure);
        if (dp >= 1e-5 && dp <= 0.35) {
          pressureDeltaCount++;
          if (dp < minPressureStep) minPressureStep = dp;
          if (dp <= 0.0020) fineStepCount++;
        }
      }
      prevActivePressure = rawP;
      prevActivePointerId = pid;
    }

    const tx = Number.isFinite(ev.tiltX) ? ev.tiltX : 0;
    const ty = Number.isFinite(ev.tiltY) ? ev.tiltY : 0;
    const hasAlt = Number.isFinite(ev.altitudeAngle) && ev.altitudeAngle >= 0 && ev.altitudeAngle < Math.PI / 2 - 0.02;
    if (Math.abs(tx) > 0.5 || Math.abs(ty) > 0.5 || hasAlt) {
      hasTilt = true;
    }
    _dirty = true;
  }

  function recordPointerEvent(e) {
    if (!e) return null;
    if (e.type === 'pointerdown') {
      penMovesSinceDown = 0;
      prevActivePressure = null;
    }
    if (typeof e.getCoalescedEvents === 'function') {
      const coalesced = e.getCoalescedEvents();
      if (Array.isArray(coalesced) && coalesced.length > 0) {
        for (let i = 0; i < coalesced.length; i++) {
          _recordSingleEvent(coalesced[i], i < coalesced.length - 1);
        }
        return getSnapshot();
      }
    }
    _recordSingleEvent(e, false);
    return getSnapshot();
  }

  function getSnapshot() {
    if (!_dirty && _cachedSnapshot) {
      return _cachedSnapshot;
    }

    const pointerMedian = _median(pointerDtWindow);
    const frameMedian = _median(frameDtWindow);
    // Preferiamo i frame rAF per distinguere schermo 60Hz vs 120Hz; in assenza usiamo pointer dt
    const refDt = frameMedian ?? pointerMedian ?? null;
    const refreshTier = classifyRefreshTier(refDt);
    const estimatedHz = refDt ? Math.round(1000 / refDt) : null;

    const spread = (Number.isFinite(pMin) && Number.isFinite(pMax) && pMax >= pMin)
      ? (pMax - pMin)
      : 0;

    // Se abbiamo raccolto >= 14 campioni attivi con valore sostanzialmente costante (>= 0.20 e spread < 0.0025),
    // lo stilo (es. Apple Pencil USB-C / stilo capacitivo attivo) non ha dinamica di pressione.
    // Pressioni leggere reali (< 0.18) con micro-variazioni (>= 0.002) restano invece dinamiche.
    let hasDynamicPressure = null;
    if (pressureSamples.length >= 4 && (spread >= 0.015 || (pMin < 0.18 && spread >= 0.002))) {
      hasDynamicPressure = true;
    } else if (pressureSamples.length >= 14 && spread < 0.0025 && pMin >= 0.20) {
      hasDynamicPressure = false;
    }

    const pressureStepMin = Number.isFinite(minPressureStep) ? minPressureStep : null;
    const resInfo = classifyPressureResolution({
      hasDynamicPressure,
      pressureStepMin,
      deltaCount: pressureDeltaCount,
      fineStepCount
    });

    _cachedSnapshot = {
      refreshTier,
      estimatedHz,
      pointerMedianDtMs: pointerMedian,
      frameMedianDtMs: frameMedian,
      hoverSupported,
      hasDynamicPressure,
      pressureMin: Number.isFinite(pMin) ? pMin : null,
      pressureMax: Number.isFinite(pMax) ? pMax : null,
      pressureSpread: spread,
      pressureStepMin,
      estimatedPressureLevels: resInfo.estimatedLevels,
      pressureResolutionTier: resInfo.tier,
      hasTilt,
      sampleCount: totalPenSamples,
      penMovesInStroke: penMovesSinceDown
    };
    _dirty = false;
    return _cachedSnapshot;
  }

  function reset() {
    pointerDtWindow.length = 0;
    frameDtWindow.length = 0;
    pressureSamples.length = 0;
    lastPointerTs = 0;
    lastPointerId = null;
    hoverSupported = false;
    hasTilt = false;
    totalPenSamples = 0;
    penMovesSinceDown = 0;
    pMin = Infinity;
    pMax = -Infinity;
    prevActivePressure = null;
    prevActivePointerId = null;
    minPressureStep = Infinity;
    pressureDeltaCount = 0;
    fineStepCount = 0;
    _dirty = true;
    _cachedSnapshot = null;
  }

  return {
    recordFrameInterval,
    recordPointerEvent,
    getSnapshot,
    reset
  };
}

/**
 * Calcola la soglia minima di deduplicazione spaziale coalesced in coordinate pagina,
 * indipendente dallo zoom corrente (così i punti ravvicinati restano coerenti anche facendo
 * zoom-in successivo) e tarata sul tier di refresh del digitalizzatore/schermo.
 */
export function getAdaptiveDedupMinDistPx(profile, {
  refreshTier = 'unknown'
} = {}) {
  const baseMin = profile?.input?.dedupCoalescedMinDistPx || 0;
  if (baseMin <= 0) return 0;

  const tierFactor = refreshTier === 'promotion' ? 0.54 : 0.66;
  return Math.max(0.28, Math.min(0.68, baseMin * tierFactor));
}

/**
 * Fonde un campione molto vicino al punto precedente tramite media pesata locale
 * (centroide su x, y, pressure, tiltX, tiltY) riducendo la densità del vettore grezzo
 * senza scegliere arbitrariamente un campione affetto da micro-tremolio.
 */
export function mergeLocalCentroidPoint(target, incoming) {
  if (!target || !incoming) return target;
  const count = Number.isFinite(target._clusterCount) && target._clusterCount >= 1
    ? target._clusterCount
    : 1;
  const nextCount = count + 1;
  const inv = 1 / nextCount;

  target.x = (target.x * count + incoming.x) * inv;
  target.y = (target.y * count + incoming.y) * inv;

  if (!incoming._pressureFallback && target._pressureFallback) {
    target.pressure = incoming.pressure;
    target._pressureFallback = false;
  } else if (Number.isFinite(incoming.pressure) && Number.isFinite(target.pressure)) {
    target.pressure = (target.pressure * count + incoming.pressure) * inv;
  }

  target.tiltX = ((target.tiltX || 0) * count + (incoming.tiltX || 0)) * inv;
  target.tiltY = ((target.tiltY || 0) * count + (incoming.tiltY || 0)) * inv;
  if (Number.isFinite(incoming.timeStamp) && incoming.timeStamp > 0) {
    target.timeStamp = incoming.timeStamp;
  }
  target._clusterCount = nextCount;
  return target;
}

/**
 * Adatta la costante temporale di smoothing della pressione (`pressureTauMs`) alla
 * risoluzione reale dello stilo rilevata a runtime:
 *   - `'high'` (2048–4096+ livelli): preserva le micro-variazioni native (su iOS accorcia leggermente
 *     il tau da 28ms a ~20ms; su desktop/android lascia `0` = zero lag e zero matematica extra).
 *   - `'medium'` (~512–1024 livelli): interpolazione lieve (10ms su desktop/android) per eliminare rumore.
 *   - `'low'` (<= 256 livelli): smussa i gradini discreti (~18ms su desktop/android, 30ms su iOS)
 *     senza introdurre ritardo spaziale XY.
 */
export function getAdaptivePressureTauMs(profile, caps = null) {
  const base = profile?.stabilizer?.pressureTauMs || 0;
  if (!caps || caps.hasDynamicPressure === false) {
    return base;
  }
  const tier = caps.pressureResolutionTier;
  if (!tier || tier === 'unknown') {
    return base;
  }
  if (tier === 'high') {
    return base > 0 ? Math.max(14, Math.round(base * 0.72)) : 0;
  }
  if (tier === 'medium') {
    return base > 0 ? base : 10;
  }
  if (tier === 'low') {
    return base > 0 ? Math.max(base, 30) : 18;
  }
  return base;
}

/**
 * Adatta la risoluzione DPR del canvas di predizione:
 * mantiene `1` su schermi 1x / Android 60Hz, usa il DPR nativo (es. `1.5` su Surface Go 1,
 * fino a `2` su desktop HiDPI) quando usa il dirty-bbox O(1), e attiva `2` su iOS / 120Hz.
 */
export function getAdaptivePredictionDpr(profile, {
  deviceDpr = 1,
  refreshTier = 'unknown'
} = {}) {
  const base = profile?.rendering?.predictionDpr || 1;
  if (base >= 2) return base;
  if (refreshTier === 'promotion' && Number.isFinite(deviceDpr) && deviceDpr >= 1.5) {
    return 2;
  }
  if (profile?.family === 'desktop' && Number.isFinite(deviceDpr) && deviceDpr > 1) {
    return Math.min(2, Math.max(base, Math.round(deviceDpr * 100) / 100));
  }
  return base;
}

/**
 * Adatta la suddivisione poligonale dei segmenti alle reali capacità display:
 * i dispositivi standard 60Hz / bassa potenza (es. Surface Go 1) mantengono intatti
 * i limiti di `profile.rendering.adjustSegmentSteps`, mentre pannelli >= 120Hz non-iOS
 * sbloccano un passo in più sulle curve lunghe ad alto smoothing.
 */
export function getAdaptiveSegmentSteps(baseSteps, profile, segLen, smoothness, caps = null) {
  const adjusted = profile?.rendering?.adjustSegmentSteps
    ? profile.rendering.adjustSegmentSteps(baseSteps, segLen, smoothness)
    : baseSteps;
  const s = smoothness == null ? 0.5 : smoothness;
  if (caps && caps.refreshTier === 'promotion' && profile?.family !== 'ios' && s > 0.70 && segLen > 34) {
    return Math.max(adjusted, 4);
  }
  return adjusted;
}

