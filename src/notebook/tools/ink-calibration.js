/**
 * @module features/tools/ink-calibration
 *
 * Logica pura (zero DOM / zero store globale) per:
 *   1. Normalizzazione pressione cross-device (Apple Pencil iPadOS vs Surface/Desktop)
 *   2. Curva pressione, spessore min/max e influenza velocità (stile GoodNotes)
 *   3. Campionamento curva SVG per anteprima in Impostazioni
 *   4. Stabilizzazione tratto: One Euro Filter 2D + deadzone stazionaria zoom-aware
 *   5. Pulizia micro-tremolio finale (tail jitter) prima del riconoscimento forme/linee
 */

import { detectPlatformInfo } from '../../shared/core/platform.js';
import { state } from '../../shared/core/state.js';
import { getDeviceProfile } from '../platform/profiles/index.js';

export const DEFAULT_PRESSURE_SENSITIVITY = 50;
export const DEFAULT_PRESSURE_SPEED_WEIGHT = 20;
export const TILT_DEADZONE_DEG = 24;
export const TILT_MAX_DEG = 64;

export const LEGACY_PRESSURE_PARAMS = Object.freeze({
  lightMul: 0.05,
  heavyMul: 3.4,
  curve: 2.0,
  speedWeight: 0.25
});

function _clamp(val, min, max) {
  return val < min ? min : (val > max ? max : val);
}

function _clamp01(val) {
  return _clamp(val, 0, 1);
}

/**
 * Rileva la piattaforma di input penna (`'ios' | 'android' | 'desktop'`).
 * Wrapper retrocompatibile sopra `core/platform.js::detectPlatformInfo`.
 */
export function detectInkPlatform(nav = typeof navigator !== 'undefined' ? navigator : null) {
  return detectPlatformInfo({ navigatorObj: nav, windowObj: null, documentObj: null }).family;
}

/**
 * Deriva i parametri di rendering/normalizzazione dalle impostazioni utente.
 */
export function derivePressureParams(settings = {}) {
  const lightRaw = typeof settings.pressureLight === 'number' ? settings.pressureLight : 14;
  const heavyRaw = typeof settings.pressureHeavy === 'number' ? settings.pressureHeavy : 340;
  const curveRaw = typeof settings.pressureCurve === 'number' ? settings.pressureCurve : 34;
  const sensRaw = typeof settings.pressureSensitivity === 'number'
    ? settings.pressureSensitivity
    : DEFAULT_PRESSURE_SENSITIVITY;
  const speedRaw = typeof settings.pressureSpeedWeight === 'number'
    ? settings.pressureSpeedWeight
    : DEFAULT_PRESSURE_SPEED_WEIGHT;

  const lightFrac = _clamp01(lightRaw / 100);
  const lightMul = 0.06 + lightFrac * 0.84;
  const heavyMul = Math.max(lightMul + 0.15, _clamp(heavyRaw, 100, 500) / 100);

  // Curva continua 0..100 -> esponente gamma 0.65 (morbida) .. 1.65 (media) .. 1.99 (default 60) .. 4.20 (progressiva)
  const curveFrac = _clamp01(curveRaw / 100);
  const curve = 0.65 * Math.pow(4.2 / 0.65, curveFrac);

  const sensitivity = _clamp(sensRaw, 0, 100);
  const speedWeight = _clamp01(speedRaw / 100) * 0.55;

  return {
    lightMul,
    heavyMul,
    curve,
    sensitivity,
    speedWeight
  };
}

let _pressureCache = null;
let _pressureCacheKey = '';

/**
 * Legge i parametri di pressione correnti direttamente da `state.settings`
 * (aggiornato live anche durante la modifica in Impostazioni).
 */
export function getPressureParams() {
  const s = state.settings || {};
  const sens  = typeof s.pressureSensitivity === 'number' ? s.pressureSensitivity : DEFAULT_PRESSURE_SENSITIVITY;
  const light = typeof s.pressureLight       === 'number' ? s.pressureLight       : 14;
  const heavy = typeof s.pressureHeavy       === 'number' ? s.pressureHeavy       : 340;
  const curve = typeof s.pressureCurve       === 'number' ? s.pressureCurve       : 34;
  const speed = typeof s.pressureSpeedWeight === 'number' ? s.pressureSpeedWeight : DEFAULT_PRESSURE_SPEED_WEIGHT;
  const key = `${sens}|${light}|${heavy}|${curve}|${speed}`;
  if (_pressureCacheKey === key && _pressureCache) return _pressureCache;

  _pressureCache = derivePressureParams(s);
  _pressureCacheKey = key;
  return _pressureCache;
}

/**
 * Crea uno snapshot serializzabile da salvare sullo stroke al momento della creazione,
 * così i tratti già scritti non cambiano mai quando l'utente modifica le impostazioni.
 */
export function cloneInkParams(params) {
  const src = params || LEGACY_PRESSURE_PARAMS;
  return {
    lightMul: Number.isFinite(src.lightMul) ? src.lightMul : LEGACY_PRESSURE_PARAMS.lightMul,
    heavyMul: Number.isFinite(src.heavyMul) ? src.heavyMul : LEGACY_PRESSURE_PARAMS.heavyMul,
    curve: Number.isFinite(src.curve) ? src.curve : LEGACY_PRESSURE_PARAMS.curve,
    speedWeight: Number.isFinite(src.speedWeight) ? src.speedWeight : LEGACY_PRESSURE_PARAMS.speedWeight
  };
}

/**
 * Normalizza la pressione grezza del PointerEvent in [0..1] compensando:
 *   - differenza hardware Apple Pencil (Safari/iPadOS emette tipicamente 0.06..0.58)
 *     rispetto a penne Wintab/HID Windows (Surface)
 *   - slider Sensibilità utente (0..100, 50 = calibrato)
 *   - soft-knee dolce sopra 0.80 per evitare saturazione brusca
 */
export function normalizePenPressure(rawPressure, {
  platform = 'desktop',
  sensitivity = DEFAULT_PRESSURE_SENSITIVITY,
  isDrawing = false,
  lastValidPressure = 0,
  hasDynamicPressure = null,
  observedPressureMin = null,
  observedPressureMax = null
} = {}) {
  const sens = _clamp(Number.isFinite(sensitivity) ? sensitivity : DEFAULT_PRESSURE_SENSITIVITY, 0, 100);
  const userGain = Math.pow(2.2, (sens - 50) / 50); // 0 -> ~0.45x, 50 -> 1.0x, 100 -> 2.2x
  const profile = getDeviceProfile(platform);
  const raw = Number.isFinite(rawPressure) ? rawPressure : 0;

  // Stilo a pressione costante (es. Apple Pencil USB-C / capacitivo senza sensore):
  // evita di moltiplicare 0.5 costante per baseGain ottenendo tratti sempre troppo spessi.
  if (hasDynamicPressure === false && raw > 0) {
    const neutral = _clamp(0.38 * Math.pow(userGain, 0.35), 0.16, 0.72);
    return neutral;
  }

  let effectiveRaw = raw;
  let platformBaseGain = profile.pressure.baseGain;

  if (hasDynamicPressure === true && raw > 0) {
    const minObs = Number.isFinite(observedPressureMin) ? observedPressureMin : null;
    const maxObs = Number.isFinite(observedPressureMax) ? observedPressureMax : null;
    const validSpan = maxObs === null || minObs === null || (maxObs - minObs) >= 0.22;
    let effectiveFloor = 0;
    if (minObs !== null && minObs >= 0.045 && minObs <= 0.24 && validSpan) {
      const rawFloor = minObs * 0.75;
      if (raw >= minObs) {
        effectiveFloor = rawFloor;
      } else if (raw > minObs * 0.5) {
        const t = (raw - minObs * 0.5) / (minObs * 0.5);
        effectiveFloor = rawFloor * t;
      }
    }
    if (effectiveFloor > 0) {
      effectiveRaw = Math.max(raw * 0.65, raw - effectiveFloor);
    }

    const effectiveMax = maxObs !== null ? Math.max(0.25, maxObs - effectiveFloor) : 1.0;

    if (profile.family === 'ios') {
      if (maxObs !== null && maxObs >= 0.25 && maxObs <= 0.95) {
        const adaptiveGain = _clamp(0.82 / Math.max(0.32, effectiveMax), 1.05, 1.85);
        platformBaseGain = platformBaseGain * 0.55 + adaptiveGain * 0.45;
      }
    } else if ((maxObs !== null && maxObs >= 0.28 && maxObs <= 0.93) || effectiveFloor > 0) {
      // Surface/Desktop e Android: se lo stilo ha tetto basso (es. 0.65) o base alta,
      // espandiamo dolcemente verso il range completo; se già 0..1 nativo resta 1:1.
      const maxGain = profile.family === 'android' ? 1.55 : 1.45;
      const adaptiveGain = _clamp(0.90 / Math.max(0.32, effectiveMax), profile.pressure.baseGain, maxGain);
      platformBaseGain = platformBaseGain * 0.50 + adaptiveGain * 0.50;
    }
  }

  const totalGain = platformBaseGain * userGain;

  if (effectiveRaw > 0) {
    const scaled = effectiveRaw * totalGain;
    // Soft-knee sopra 0.80 per preservare dinamica anche con guadagno alto
    let shaped = scaled <= 0.80
      ? scaled
      : 0.80 + (scaled - 0.80) / (1 + (scaled - 0.80) * 1.4);
    const gamma = profile.pressure.responseGamma;
    if (Number.isFinite(gamma) && gamma > 0 && gamma !== 1) {
      shaped = Math.pow(_clamp01(shaped), gamma);
    }
    return _clamp(shaped, 0.005, 1.0);
  }

  if (isDrawing && lastValidPressure > 0) {
    return _clamp(lastValidPressure, 0.005, 1.0);
  }
  return profile.pressure.zeroPressureFallback;
}

/**
 * Estrae tiltX/tiltY in gradi da un PointerEvent, con fallback a
 * `altitudeAngle`/`azimuthAngle` (iPadOS WebKit / alcuni stili Android).
 */
export function extractEventTilt(e) {
  if (!e) return { tiltX: 0, tiltY: 0 };
  const rawX = Number.isFinite(e.tiltX) ? e.tiltX : 0;
  const rawY = Number.isFinite(e.tiltY) ? e.tiltY : 0;
  if (rawX !== 0 || rawY !== 0) {
    return { tiltX: rawX, tiltY: rawY };
  }
  if (Number.isFinite(e.altitudeAngle) && e.altitudeAngle >= 0 && e.altitudeAngle < Math.PI / 2) {
    const deg = Math.max(0, Math.min(90, 90 - (e.altitudeAngle * 180) / Math.PI));
    if (deg > 0.5) {
      const az = Number.isFinite(e.azimuthAngle) ? e.azimuthAngle : 0;
      return {
        tiltX: Math.round(deg * Math.cos(az) * 100) / 100,
        tiltY: Math.round(deg * Math.sin(az) * 100) / 100
      };
    }
  }
  return { tiltX: 0, tiltY: 0 };
}

/**
 * Normalizza l'inclinazione della penna in [0..1] con una deadzone
 * per la postura naturale di scrittura (<= 24° -> 0) e ramp fluido
 * fino allo shading intenzionale (64° -> 1).
 */
export function computeTiltNorm(pt) {
  if (!pt || (!pt.tiltX && !pt.tiltY)) return 0;
  const deg = Math.hypot(pt.tiltX || 0, pt.tiltY || 0);
  if (deg <= TILT_DEADZONE_DEG) return 0;
  return _clamp01((deg - TILT_DEADZONE_DEG) / (TILT_MAX_DEG - TILT_DEADZONE_DEG));
}

/**
 * Calcola lo spessore finale di un punto dello stroke dato tool, pressione, tilt e velocità.
 *   - `'marker'` (Penna): molto sottile a sfioramento, stabile (~0.95-1.0x) a scrittura normale e
 *     lieve sensibilità progressiva fino a ~1.22x a pressione decisa
 *   - `'pen'` (Stilografica): ampia escursione dinamica su pressione leggera/forte, inclinazione e velocità
 *   - `'pencil'` (Matita): effetto grafite/pastello molto sensibile all'inclinazione
 */
export function computeInkStrokeWidth(
  tool,
  baseSize,
  pressure,
  tiltNorm = 0,
  speedNorm = 0,
  taper = 1.0,
  inkParams = null
) {
  const p = _clamp01(pressure == null ? 0.5 : pressure);
  const tNorm = _clamp01(tiltNorm || 0);
  const sNorm = _clamp01(speedNorm || 0);
  const params = inkParams || LEGACY_PRESSURE_PARAMS;
  let w = baseSize;

  if (tool === 'pen') {
    const lightMul = Number.isFinite(params.lightMul) ? params.lightMul : LEGACY_PRESSURE_PARAMS.lightMul;
    const heavyMul = Number.isFinite(params.heavyMul) ? params.heavyMul : LEGACY_PRESSURE_PARAMS.heavyMul;
    const curve = Number.isFinite(params.curve) ? params.curve : LEGACY_PRESSURE_PARAMS.curve;
    const speedWeight = Number.isFinite(params.speedWeight) ? params.speedWeight : LEGACY_PRESSURE_PARAMS.speedWeight;

    const range = Math.max(0.05, heavyMul - lightMul);
    w = baseSize * (lightMul + Math.pow(p, curve) * range);
    w *= (1 + tNorm * 0.82);
    const effectiveSpeedW = speedWeight > 0 ? Math.min(0.48, speedWeight * 1.45 + 0.08) : 0;
    w *= (1 - sNorm * effectiveSpeedW);
  } else if (tool === 'pencil') {
    const lightMul = Number.isFinite(params.lightMul) ? params.lightMul : LEGACY_PRESSURE_PARAMS.lightMul;
    const heavyMul = Number.isFinite(params.heavyMul) ? params.heavyMul : LEGACY_PRESSURE_PARAMS.heavyMul;
    const curve = Number.isFinite(params.curve) ? params.curve : LEGACY_PRESSURE_PARAMS.curve;
    const speedWeight = Number.isFinite(params.speedWeight) ? params.speedWeight : LEGACY_PRESSURE_PARAMS.speedWeight;

    const pencilLight = Math.max(0.28, lightMul * 0.85);
    const pencilHeavy = Math.max(pencilLight + 0.15, Math.min(2.6, heavyMul * 0.72));
    const pencilCurve = Math.max(0.65, curve * 0.85);
    w = baseSize * (pencilLight + Math.pow(p, pencilCurve) * (pencilHeavy - pencilLight));
    w *= (1 + tNorm * 1.45);
    w *= (1 - sNorm * Math.max(0.10, speedWeight * 0.65));
  } else if (tool === 'marker') {
    const lightMul = Number.isFinite(params.lightMul) ? params.lightMul : LEGACY_PRESSURE_PARAMS.lightMul;
    const heavyMul = Number.isFinite(params.heavyMul) ? params.heavyMul : LEGACY_PRESSURE_PARAMS.heavyMul;
    const curve = Number.isFinite(params.curve) ? params.curve : LEGACY_PRESSURE_PARAMS.curve;
    const speedWeight = Number.isFinite(params.speedWeight) ? params.speedWeight : LEGACY_PRESSURE_PARAMS.speedWeight;

    const markerLight = _clamp(lightMul * 1.05, 0.14, 0.50);
    const markerHeavy = _clamp(1.08 + (heavyMul - 1.0) * 0.06, 1.12, 1.32);
    const markerCurve = _clamp(0.75 + curve * 0.25, 0.82, 1.45);
    const mNorm = Math.pow(p, markerCurve);
    const knee = (3.6 * mNorm) / (1 + 2.6 * mNorm);
    w = baseSize * (markerLight + knee * (markerHeavy - markerLight));
    w *= (1 + tNorm * 0.04);
    const markerSpeedW = speedWeight > 0 ? Math.min(0.10, speedWeight * 0.36 + 0.03) : 0;
    w *= (1 - sNorm * markerSpeedW);
  } else if (tool === 'highlighter') {
    const base = baseSize * 4.0;
    const pressureMul = 0.85 + p * 0.30;
    const speedMul = 1 - sNorm * 0.15;
    w = base * pressureMul * speedMul;
  }

  return Math.max(0.18, w * (taper != null ? taper : 1.0));
}

/**
 * Modulazione direzionale bilanciata del pennino della stilografica (`'pen'`):
 * centrata attorno a ~1.0x per non ingrossare costantemente il tratto rispetto alla Penna,
 * snellendo leggermente i traversali e arricchendo le aste discendenti.
 */
export function computeDirectionalNibFactor(dx, dy, tool = 'pen') {
  if (tool !== 'pen') return 1.0;
  const len = Math.hypot(dx || 0, dy || 0);
  if (len < 0.05) return 1.0;
  const ux = dx / len;
  const uy = dy / len;
  const nibAxis = Math.abs(uy * 0.88 - ux * 0.47);
  const downBias = Math.max(-0.15, uy);
  return _clamp(0.82 + nibAxis * 0.28 + downBias * 0.10, 0.80, 1.14);
}

/**
 * Calcola la larghezza dinamica della preview predittiva (`getPredictedEvents`)
 * coerente con lo strumento, la pressione dell'ultimo punto e gli eventi predetti.
 */
export function computePredictionWidth({
  tool = 'pen',
  baseSize = 3,
  lastPoint = null,
  predictedEvents = null,
  inkParams = null,
  platform = 'desktop',
  sensitivity = DEFAULT_PRESSURE_SENSITIVITY,
  hasDynamicPressure = null,
  observedPressureMin = null,
  observedPressureMax = null
} = {}) {
  const bSize = Math.max(0.5, Number.isFinite(baseSize) ? baseSize : 3);
  if (tool === 'highlighter') {
    return Math.max(1, bSize * 4.0);
  }

  const lastP = lastPoint && Number.isFinite(lastPoint.pressure) ? lastPoint.pressure : 0.28;
  const lastTilt = computeTiltNorm(lastPoint);
  const lastSpeed = Math.min(1, ((lastPoint && Number.isFinite(lastPoint.speed)) ? lastPoint.speed : 0) / 8);
  const lastW = computeInkStrokeWidth(tool, bSize, lastP, lastTilt, lastSpeed, 1.0, inkParams);

  let latestPred = null;
  if (Array.isArray(predictedEvents)) {
    for (let i = predictedEvents.length - 1; i >= 0; i--) {
      const ev = predictedEvents[i];
      if (ev && Number.isFinite(ev.pressure) && ev.pressure > 0) {
        latestPred = ev;
        break;
      }
    }
  }

  if (latestPred) {
    const normPredP = normalizePenPressure(latestPred.pressure, {
      platform,
      sensitivity,
      isDrawing: true,
      lastValidPressure: lastP,
      hasDynamicPressure,
      observedPressureMin,
      observedPressureMax
    });
    const evTilt = extractEventTilt(latestPred);
    const predTilt = (evTilt.tiltX !== 0 || evTilt.tiltY !== 0) ? computeTiltNorm(evTilt) : lastTilt;
    const predW = computeInkStrokeWidth(tool, bSize, normPredP, predTilt, lastSpeed, 1.0, inkParams);
    return Math.max(0.4, lastW * 0.45 + predW * 0.55);
  }

  return Math.max(0.4, lastW);
}

/**
 * Restituisce punti normalizzati `(x: 0..1 pressione input, y: 0..1 spessore relativo)`
 * per disegnare il grafico della curva nelle Impostazioni.
 */
export function samplePressureCurve(params, steps = 28) {
  const derived = params && typeof params.curve === 'number'
    ? params
    : derivePressureParams(params);
  const n = Math.max(4, steps | 0);
  const out = [];
  const maxScale = Math.max(1e-4, derived.heavyMul);
  const range = Math.max(0.05, derived.heavyMul - derived.lightMul);
  for (let i = 0; i <= n; i++) {
    const x = i / n;
    const pNorm = x === 0
      ? 0
      : normalizePenPressure(x, {
          platform: (params && params.platform) || 'desktop',
          sensitivity: derived.sensitivity != null ? derived.sensitivity : DEFAULT_PRESSURE_SENSITIVITY
        });
    const mul = derived.lightMul + Math.pow(pNorm, derived.curve) * range;
    out.push({
      x,
      y: _clamp01(mul / maxScale)
    });
  }
  return out;
}

// ============================================================
// STABILIZZATORE INDIPENDENTE DALLO STRUMENTO
//   - 0          (`bypass`):   zero filtri, 0 lag
//   - 0.01..0.65 (`gaussian`): filtro gaussiano leggero a lag quasi nullo
//                              (elimina solo i micro-tremori seguendo 1:1 la punta)
//   - 0.66..1.00 (`strong`):   stabilizzazione progressiva per tratti calligrafici
// ============================================================

export function getStabilizerParams(stabilization = 0.30, scale = 1.0, platform = 'desktop') {
  const s = _clamp01(stabilization == null ? 0.30 : stabilization);
  const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
  const profile = getDeviceProfile(platform);
  const plat = profile.family;
  const stabCfg = profile.stabilizer;

  if (s < 0.005) {
    return {
      mode: 'bypass',
      platform: plat,
      s: 0,
      liveBlend: 0,
      maxLiveShift: 0,
      deadzone: 0.01,
      restDeadzone: 0.01,
      pressureNewWeight: 0.80,
      pressureTauMs: stabCfg.pressureTauMs || 0
    };
  }

  // Filtro spaziale gaussiano leggero dedicato ai micro-tremolii:
  // nessuna modalità elastica 'strong', shift massimo contenuto <= ~1.7px @1x
  // così l'inchiostro resta sempre incollato alla punta della penna.
  const mode = 'gaussian';
  const platBlendScale = stabCfg.gaussianBlendScale;
  const platShiftScale = stabCfg.gaussianShiftScale;
  const liveBlend = (0.04 + s * 0.58) * platBlendScale;
  const maxLiveShift = ((0.28 + s * 1.42) * platShiftScale) / vpScale;
  const baseDeadzone = 0.02 + s * 0.44;

  const profileMinDeadzone = typeof stabCfg.minDeadzonePx === 'function'
    ? stabCfg.minDeadzonePx(s)
    : (stabCfg.minDeadzonePx || 0);
  const deadzone = Math.min(2.0, Math.max(profileMinDeadzone, baseDeadzone) / vpScale);
  // Anti-tremolio stazionario attivo solo a punta ferma (es. hold-to-snap su iPad)
  const restDeadzone = Math.min(2.4, Math.max(deadzone, (stabCfg.restDeadzoneMinPx || 1.38) / vpScale));

  return {
    mode,
    platform: plat,
    s,
    liveBlend,
    maxLiveShift,
    deadzone,
    restDeadzone,
    pressureNewWeight: 0.78 - s * 0.24,
    pressureTauMs: stabCfg.pressureTauMs || 0
  };
}

/**
 * Crea uno stabilizzatore stateful per un singolo tratto, indipendente dallo strumento.
 */
export function createStrokeStabilizer(initialPoint = null, {
  platform = 'desktop',
  dtMsHint = null,
  pressureTauMs = null
} = {}) {
  const defaultProfile = getDeviceProfile(platform);
  const defaultPlatform = defaultProfile.family;
  const customPressureTauMs = (Number.isFinite(pressureTauMs) && pressureTauMs >= 0) ? pressureTauMs : null;
  let hasInit = false;
  let rawCount = 0;
  let r0x = 0, r0y = 0; // più recente
  let r1x = 0, r1y = 0; // precedente
  let r2x = 0, r2y = 0; // terzultimo
  let lastAcceptX = 0;
  let lastAcceptY = 0;
  let lastPressure = 0.5;
  let lastTs = 0;
  let observedDtMs = (Number.isFinite(dtMsHint) && dtMsHint >= 3 && dtMsHint <= 34)
    ? dtMsHint
    : defaultProfile.stabilizer.defaultDtMs;

  if (initialPoint) {
    hasInit = true;
    rawCount = 1;
    r0x = r1x = r2x = initialPoint.x;
    r0y = r1y = r2y = initialPoint.y;
    lastAcceptX = initialPoint.x;
    lastAcceptY = initialPoint.y;
    lastPressure = initialPoint.pressure != null ? initialPoint.pressure : 0.5;
    lastTs = initialPoint.timeStamp || 0;
  }

  const _blendPressure = (rawPoint, cfg, dtMs = 16.67) => {
    if (!rawPoint || rawPoint._pressureFallback) return;
    if (Number.isFinite(rawPoint.pressure)) {
      const effectiveTau = customPressureTauMs !== null ? customPressureTauMs : cfg.pressureTauMs;
      const w = customPressureTauMs === 0
        ? 1.0
        : (effectiveTau > 0
            ? (1 - Math.exp(-Math.max(1, dtMs) / effectiveTau))
            : cfg.pressureNewWeight);
      lastPressure = _clamp(
        lastPressure * (1 - w) + rawPoint.pressure * w,
        0.005,
        1.0
      );
    }
  };

  return {
    seedInitialPressure(p) {
      if (Number.isFinite(p)) {
        lastPressure = _clamp(p, 0.005, 1.0);
      }
    },

    filterPoint(rawPoint, { stabilization, smoothing, scale = 1.0, platform: overridePlat = null } = {}) {
      const level = stabilization !== undefined
        ? stabilization
        : (smoothing !== undefined ? smoothing : 0.30);
      const cfg = getStabilizerParams(level, scale, overridePlat || defaultPlatform);
      const ts = Number.isFinite(rawPoint.timeStamp) ? rawPoint.timeStamp : 0;

      if (!hasInit) {
        hasInit = true;
        rawCount = 1;
        r0x = r1x = r2x = rawPoint.x;
        r0y = r1y = r2y = rawPoint.y;
        lastAcceptX = rawPoint.x;
        lastAcceptY = rawPoint.y;
        lastPressure = rawPoint.pressure != null ? rawPoint.pressure : 0.5;
        lastTs = ts;
        return {
          accepted: true,
          x: rawPoint.x,
          y: rawPoint.y,
          pressure: lastPressure,
          distFromAccepted: 0,
          dtMs: observedDtMs
        };
      }

      let rawDtMs;
      if (ts > 0 && lastTs > 0) {
        if (ts > lastTs) {
          rawDtMs = ts - lastTs;
          observedDtMs = observedDtMs * 0.7 + _clamp(rawDtMs, 4, 33.34) * 0.3;
        } else {
          rawDtMs = 5.0;
        }
      } else {
        rawDtMs = observedDtMs;
      }
      const effectiveDtMs = _clamp(rawDtMs * 0.75 + observedDtMs * 0.25, 2, 48);
      if (ts > 0) lastTs = ts;

      // Fascia 0 (stabilization=0): bypass totale, zero lag
      if (cfg.mode === 'bypass') {
        _blendPressure(rawPoint, cfg, effectiveDtMs);
        const dx = rawPoint.x - lastAcceptX;
        const dy = rawPoint.y - lastAcceptY;
        const dist = Math.hypot(dx, dy);
        if (dist < cfg.deadzone) {
          return { accepted: false, x: lastAcceptX, y: lastAcceptY, pressure: lastPressure, distFromAccepted: dist, dtMs: effectiveDtMs };
        }
        r2x = r1x; r2y = r1y;
        r1x = r0x; r1y = r0y;
        r0x = rawPoint.x; r0y = rawPoint.y;
        rawCount++;
        lastAcceptX = rawPoint.x;
        lastAcceptY = rawPoint.y;
        return {
          accepted: true,
          x: rawPoint.x,
          y: rawPoint.y,
          pressure: lastPressure,
          distFromAccepted: dist,
          dtMs: effectiveDtMs
        };
      }

      r2x = r1x; r2y = r1y;
      r1x = r0x; r1y = r0y;
      r0x = rawPoint.x; r0y = rawPoint.y;
      rawCount++;

      const distRaw = Math.hypot(rawPoint.x - lastAcceptX, rawPoint.y - lastAcceptY);
      const v1x = r1x - r2x;
      const v1y = r1y - r2y;
      const v2x = r0x - r1x;
      const v2y = r0y - r1y;
      const isProgressiveCurve = rawCount >= 3 &&
        (v1x * v2x + v1y * v2y > 0) &&
        Math.hypot(r0x - r2x, r0y - r2y) >= Math.max(0.75, cfg.deadzone * 1.8);
      const isResting = !isProgressiveCurve && distRaw < cfg.restDeadzone;

      let outX = rawPoint.x;
      let outY = rawPoint.y;

      // Filtro spaziale gaussiano leggero (kernel anti-tremolio + clamp separato tangente/normale):
      // smorza il micro-tremolio laterale senza che la velocità di avanzamento "rubi" il budget
      // e senza introdurre trascinamento longitudinale dietro la punta.
      if (!isResting && rawCount >= 3) {
        const gCausalX = 0.35 * r0x + 0.45 * r1x + 0.20 * r2x;
        const gCausalY = 0.35 * r0y + 0.45 * r1y + 0.20 * r2y;
        const shiftX = (gCausalX - rawPoint.x) * cfg.liveBlend;
        const shiftY = (gCausalY - rawPoint.y) * cfg.liveBlend;
        const spanX = r0x - r2x;
        const spanY = r0y - r2y;
        const spanLen = Math.hypot(spanX, spanY);
        if (spanLen > 1e-4) {
          const tx = spanX / spanLen;
          const ty = spanY / spanLen;
          const nx = -ty;
          const ny = tx;
          const tangShift = shiftX * tx + shiftY * ty;
          const normShift = shiftX * nx + shiftY * ny;
          const maxTang = cfg.maxLiveShift;
          const maxNorm = cfg.maxLiveShift * 1.45;
          const clampedTang = _clamp(tangShift, -maxTang, maxTang);
          const clampedNorm = _clamp(normShift, -maxNorm, maxNorm);
          outX = rawPoint.x + clampedTang * tx + clampedNorm * nx;
          outY = rawPoint.y + clampedTang * ty + clampedNorm * ny;
        } else {
          const shiftMag = Math.hypot(shiftX, shiftY);
          if (shiftMag > cfg.maxLiveShift && shiftMag > 1e-6) {
            const sc = cfg.maxLiveShift / shiftMag;
            outX = rawPoint.x + shiftX * sc;
            outY = rawPoint.y + shiftY * sc;
          } else {
            outX = rawPoint.x + shiftX;
            outY = rawPoint.y + shiftY;
          }
        }
      }

      _blendPressure(rawPoint, cfg, effectiveDtMs);

      const effectiveDeadzone = isResting ? cfg.restDeadzone : cfg.deadzone;
      const dist = Math.hypot(outX - lastAcceptX, outY - lastAcceptY);
      if (dist < effectiveDeadzone) {
        return {
          accepted: false,
          x: outX,
          y: outY,
          pressure: lastPressure,
          distFromAccepted: dist,
          dtMs: effectiveDtMs
        };
      }

      lastAcceptX = outX;
      lastAcceptY = outY;

      return {
        accepted: true,
        x: outX,
        y: outY,
        pressure: lastPressure,
        distFromAccepted: dist,
        dtMs: effectiveDtMs
      };
    }
  };
}

/**
 * Calcola la tolleranza di movimento (in coordinate pagina) per considerare la penna "ferma"
 * durante l'hold-to-snap, adattandola allo zoom corrente.
 */
export function getHoldMoveTolerancePx(scale = 1.0, platform = null) {
  const s = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
  const minHold = platform
    ? (getDeviceProfile(platform).stabilizer.holdToleranceMinPx || 8)
    : 8;
  return Math.max(minHold, (minHold + 2) / s);
}

/**
 * Rimuove eventuali micro-punti stazionari accumulati sulla punta finale mentre la mano
 * era ferma o durante il sollevamento della penna (evita falsi fallimenti in cosTail / closure).
 */
export function trimStationaryTail(points, maxClusterRadius = 5.5) {
  if (!Array.isArray(points) || points.length < 6) return points;
  const n = points.length;
  const tip = points[n - 1];
  const minKeep = 4;

  let cutIdx = n - 1;
  while (cutIdx > minKeep) {
    const p = points[cutIdx - 1];
    const d = Math.hypot(tip.x - p.x, tip.y - p.y);
    if (d > maxClusterRadius) break;
    cutIdx--;
  }

  // Conserva l'ultimo punto utile appena fuori dal cluster (o l'ancora iniziale del cluster)
  if (cutIdx >= n - 1) return points;
  return points.slice(0, cutIdx + 1);
}
