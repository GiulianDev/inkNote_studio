/**
 * @module notebook/tools/ink/pen-style
 *
 * Logica pura (zero DOM) dedicata esclusivamente allo stile del tratto e alla
 * risposta espressiva dello strumento:
 *   1. Normalizzazione pressione cross-device (Apple Pencil iPadOS vs Surface/Desktop vs Android)
 *   2. Smorzamento temporale indipendente della pressione (0% = bypass puro 1:1)
 *   3. Curva pressione, spessore min/max e influenza velocità per Penna, Stilografica, Matita, Evidenziatore
 *   4. Modulazione direzionale del pennino e normalizzazione inclinazione (`tiltX`/`tiltY`/`altitudeAngle`)
 *   5. Larghezza dinamica per l'anteprima predittiva e campionamento SVG della curva in Impostazioni
 */

import { detectPlatformInfo } from '../../../shared/core/platform.js';
import { state } from '../../../shared/core/state.js';
import { getDeviceProfile } from '../../platform/profiles/index.js';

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
 * Wrapper retrocompatibile sopra `shared/core/platform.js::detectPlatformInfo`.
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

  // Curva continua 0..100 -> esponente gamma 0.65 (morbida) .. 4.20 (progressiva)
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

let _lastGainSens = NaN;
let _lastUserGain = 1.0;

function _getUserGain(sens) {
  if (sens === 50) return 1.0;
  if (sens === _lastGainSens) return _lastUserGain;
  const g = Math.pow(2.2, (sens - 50) / 50); // 0 -> ~0.45x, 50 -> 1.0x, 100 -> 2.2x
  _lastGainSens = sens;
  _lastUserGain = g;
  return g;
}

function _computeAdaptivePlatformGain(profile, hasEligibleMax, effectiveMax, effectiveFloor) {
  let platformBaseGain = profile.pressure.baseGain;
  if (profile.family === 'ios') {
    if (hasEligibleMax) {
      const adaptiveGain = _clamp(0.82 / Math.max(0.32, effectiveMax), 1.05, 1.85);
      platformBaseGain = platformBaseGain * 0.55 + adaptiveGain * 0.45;
    }
  } else if (hasEligibleMax || effectiveFloor > 0) {
    const maxGain = profile.family === 'android' ? 1.55 : 1.45;
    const adaptiveGain = _clamp(0.90 / Math.max(0.32, effectiveMax), profile.pressure.baseGain, maxGain);
    platformBaseGain = platformBaseGain * 0.50 + adaptiveGain * 0.50;
  }
  return platformBaseGain;
}

/**
 * Pre-risolve una sola volta per tratto (o al cambio di snapshot capabilities) tutti i
 * parametri statici di normalizzazione pressione (`Math.pow(2.2, ...)`, `getDeviceProfile`,
 * guadagni adattivi), evitando ricalcoli e allocazioni su ogni campione coalesced.
 */
export function resolvePressureNormalizationContext({
  platform = 'desktop',
  sensitivity = DEFAULT_PRESSURE_SENSITIVITY,
  hasDynamicPressure = null,
  observedPressureMin = null,
  observedPressureMax = null,
  adaptivePressure = true,
  capsRef = null,
  target = null
} = {}) {
  const sens = _clamp(Number.isFinite(sensitivity) ? sensitivity : DEFAULT_PRESSURE_SENSITIVITY, 0, 100);
  const userGain = _getUserGain(sens);
  const profile = getDeviceProfile(platform);
  const baseGain = profile.pressure.baseGain;
  const gamma = (Number.isFinite(profile.pressure.responseGamma) && profile.pressure.responseGamma > 0 && profile.pressure.responseGamma !== 1)
    ? profile.pressure.responseGamma
    : 1;
  const zeroFallback = profile.pressure.zeroPressureFallback;

  const flatNeutral = hasDynamicPressure === false
    ? _clamp(0.38 * (userGain === 1.0 ? 1.0 : Math.pow(userGain, 0.35)), 0.16, 0.72)
    : 0;

  const adaptiveEnabled = adaptivePressure !== false;
  const adaptiveActive = adaptiveEnabled && hasDynamicPressure === true;

  let minObs = null;
  let maxObs = null;
  let hasFloor = false;
  let rawFloor = 0;
  let halfMinObs = 0;
  let hasEligibleMax = false;
  let fullFloorTotalGain = baseGain * userGain;
  let noFloorTotalGain = baseGain * userGain;

  if (adaptiveActive) {
    minObs = Number.isFinite(observedPressureMin) ? observedPressureMin : null;
    maxObs = Number.isFinite(observedPressureMax) ? observedPressureMax : null;
    const validSpan = maxObs === null || minObs === null || (maxObs - minObs) >= 0.22;
    hasFloor = minObs !== null && minObs >= 0.045 && minObs <= 0.24 && validSpan;
    if (hasFloor) {
      rawFloor = minObs * 0.75;
      halfMinObs = minObs * 0.5;
    }

    if (profile.family === 'ios') {
      hasEligibleMax = maxObs !== null && maxObs >= 0.25 && maxObs <= 0.95;
    } else {
      hasEligibleMax = maxObs !== null && maxObs >= 0.28 && maxObs <= 0.93;
    }

    const noFloorEffMax = maxObs !== null ? Math.max(0.25, maxObs) : 1.0;
    noFloorTotalGain = _computeAdaptivePlatformGain(profile, hasEligibleMax, noFloorEffMax, 0) * userGain;

    if (hasFloor) {
      const fullEffMax = maxObs !== null ? Math.max(0.25, maxObs - rawFloor) : 1.0;
      fullFloorTotalGain = _computeAdaptivePlatformGain(profile, hasEligibleMax, fullEffMax, rawFloor) * userGain;
    } else {
      fullFloorTotalGain = noFloorTotalGain;
    }
  }

  const out = target || {};
  out._capsRef = capsRef;
  out.platform = profile.family;
  out.profile = profile;
  out.sensitivity = sens;
  out.adaptivePressure = adaptiveEnabled;
  out.hasDynamicPressure = hasDynamicPressure;
  out.userGain = userGain;
  out.flatNeutral = flatNeutral;
  out.adaptiveActive = adaptiveActive;
  out.minObs = minObs;
  out.maxObs = maxObs;
  out.hasFloor = hasFloor;
  out.rawFloor = rawFloor;
  out.halfMinObs = halfMinObs;
  out.hasEligibleMax = hasEligibleMax;
  out.fullFloorTotalGain = fullFloorTotalGain;
  out.noFloorTotalGain = noFloorTotalGain;
  out.gamma = gamma;
  out.zeroFallback = zeroFallback;
  return out;
}

/**
 * Fast-path zero-allocazione di `normalizePenPressure` usando un contesto
 * pre-risolto da `resolvePressureNormalizationContext`. Identico bit-a-bit.
 */
export function normalizePenPressureFast(rawPressure, ctx, isDrawing = false, lastValidPressure = 0) {
  const raw = Number.isFinite(rawPressure) ? rawPressure : 0;

  if (ctx.hasDynamicPressure === false && raw > 0) {
    return ctx.flatNeutral;
  }

  let effectiveRaw = raw;
  let totalGain = ctx.noFloorTotalGain;

  if (ctx.adaptiveActive && raw > 0) {
    if (ctx.hasFloor) {
      if (raw >= ctx.minObs) {
        effectiveRaw = Math.max(raw * 0.65, raw - ctx.rawFloor);
        totalGain = ctx.fullFloorTotalGain;
      } else if (raw > ctx.halfMinObs) {
        const t = (raw - ctx.halfMinObs) / ctx.halfMinObs;
        const effectiveFloor = ctx.rawFloor * t;
        effectiveRaw = Math.max(raw * 0.65, raw - effectiveFloor);
        const maxObs = ctx.maxObs;
        const effectiveMax = maxObs !== null ? Math.max(0.25, maxObs - effectiveFloor) : 1.0;
        totalGain = _computeAdaptivePlatformGain(ctx.profile, ctx.hasEligibleMax, effectiveMax, effectiveFloor) * ctx.userGain;
      }
    }
  }

  if (effectiveRaw > 0) {
    const scaled = effectiveRaw * totalGain;
    let shaped = scaled <= 0.80
      ? scaled
      : 0.80 + (scaled - 0.80) / (1 + (scaled - 0.80) * 1.4);
    if (ctx.gamma !== 1) {
      shaped = Math.pow(_clamp01(shaped), ctx.gamma);
    }
    return _clamp(shaped, 0.005, 1.0);
  }

  if (isDrawing && lastValidPressure > 0) {
    return _clamp(lastValidPressure, 0.005, 1.0);
  }
  return ctx.zeroFallback;
}

/**
 * Normalizza la pressione grezza del PointerEvent in [0..1] compensando:
 *   - differenza hardware Apple Pencil (Safari/iPadOS emette tipicamente 0.06..0.58)
 *     rispetto a penne Wintab/HID Windows (Surface) e stili Android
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
  observedPressureMax = null,
  adaptivePressure = true
} = {}) {
  const sens = _clamp(Number.isFinite(sensitivity) ? sensitivity : DEFAULT_PRESSURE_SENSITIVITY, 0, 100);
  const userGain = _getUserGain(sens);
  const profile = getDeviceProfile(platform);
  const raw = Number.isFinite(rawPressure) ? rawPressure : 0;

  // Stilo a pressione costante (es. Apple Pencil USB-C / capacitivo senza sensore)
  if (hasDynamicPressure === false && raw > 0) {
    const neutral = _clamp(0.38 * (userGain === 1.0 ? 1.0 : Math.pow(userGain, 0.35)), 0.16, 0.72);
    return neutral;
  }

  let effectiveRaw = raw;
  let platformBaseGain = profile.pressure.baseGain;

  if (adaptivePressure !== false && hasDynamicPressure === true && raw > 0) {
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
      const maxGain = profile.family === 'android' ? 1.55 : 1.45;
      const adaptiveGain = _clamp(0.90 / Math.max(0.32, effectiveMax), profile.pressure.baseGain, maxGain);
      platformBaseGain = platformBaseGain * 0.50 + adaptiveGain * 0.50;
    }
  }

  const totalGain = platformBaseGain * userGain;

  if (effectiveRaw > 0) {
    const scaled = effectiveRaw * totalGain;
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
 * Converte lo slider utente "Smorzamento pressione" (`0..1`, default `0`)
 * nella costante temporale EMA `tauMs` (in millisecondi):
 *   - `<= 0.005` (`0%`): `0 ms` -> risposta pura 1:1 senza alcun filtro temporale
 *   - `1..100%`: rampa continua progressiva da `2 ms` a `45 ms` per smorzare i
 *     gradini dei digitizer a bassa risoluzione o la trepidazione sulla pressione.
 */
export function computePressureSmoothingTauMs(level = 0) {
  const s = _clamp01(Number.isFinite(level) ? level : 0);
  if (s <= 0.005) return 0;
  const t = _clamp01((s - 0.005) / 0.995);
  return 2 + Math.pow(t, 1.35) * 43;
}

/**
 * Filtro temporale O(1) dedicato esclusivamente alla pressione dello stilo,
 * disaccoppiato dallo stabilizzatore geometrico XY (`live-stabilizer.js`):
 *   - `pressureSmoothing <= 0.005` (`0%`): bypass 1:1 della pressione normalizzata
 *   - `pressureSmoothing > 0.005`: EMA temporale `w = 1 - exp(-dtMs / tauMs)`
 *     invariante al refresh rate (60Hz / 120Hz / 240Hz)
 *   - `rawPoint._pressureFallback === true`: preserva l'ultima pressione valida.
 */
export function createPressureSmoother(initialPressure = 0.5, {
  initialTimeStamp = 0,
  dtMsHint = null
} = {}) {
  let lastPressure = _clamp(
    Number.isFinite(initialPressure) ? initialPressure : 0.5,
    0.005,
    1.0
  );
  let lastRawTs = Number.isFinite(initialTimeStamp) && initialTimeStamp > 0 ? initialTimeStamp : 0;
  let observedDtMs = (Number.isFinite(dtMsHint) && dtMsHint >= 2 && dtMsHint <= 48) ? dtMsHint : 8.33;

  return {
    seedInitialPressure(p) {
      if (Number.isFinite(p)) {
        lastPressure = _clamp(p, 0.005, 1.0);
      }
    },

    getLastPressure() {
      return lastPressure;
    },

    filterPressure(rawPoint, { pressureSmoothing = 0, dtMs = null } = {}) {
      const ts = rawPoint && Number.isFinite(rawPoint.timeStamp) ? rawPoint.timeStamp : 0;
      let effectiveDtMs;
      if (Number.isFinite(dtMs) && dtMs > 0) {
        effectiveDtMs = _clamp(dtMs, 2, 48);
        if (ts > 0) {
          if (lastRawTs > 0 && ts > lastRawTs) {
            observedDtMs = observedDtMs * 0.7 + _clamp(ts - lastRawTs, 2, 34) * 0.3;
          }
          lastRawTs = ts;
        }
      } else {
        let rawDtMs;
        if (ts > 0 && lastRawTs > 0) {
          if (ts > lastRawTs) {
            rawDtMs = ts - lastRawTs;
            observedDtMs = observedDtMs * 0.7 + _clamp(rawDtMs, 2, 34) * 0.3;
          } else {
            rawDtMs = 4.0;
          }
        } else {
          rawDtMs = observedDtMs;
        }
        effectiveDtMs = _clamp(rawDtMs * 0.75 + observedDtMs * 0.25, 2, 48);
        if (ts > 0) lastRawTs = ts;
      }

      if (!rawPoint || rawPoint._pressureFallback || !Number.isFinite(rawPoint.pressure)) {
        return lastPressure;
      }

      const nextP = _clamp(rawPoint.pressure, 0.005, 1.0);
      const tauMs = computePressureSmoothingTauMs(pressureSmoothing);
      if (tauMs <= 0) {
        lastPressure = nextP;
        return lastPressure;
      }

      const w = 1 - Math.exp(-Math.max(1, effectiveDtMs) / tauMs);
      lastPressure = _clamp(lastPressure * (1 - w) + nextP * w, 0.005, 1.0);
      return lastPressure;
    }
  };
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
 * Calcola lo spessore finale di un punto dello stroke dato tool, pressione, tilt e velocità:
 *   - `'marker'` (Penna): molto sottile a sfioramento, stabile (~0.95-1.0x) a scrittura normale
 *   - `'pen'` (Stilografica): ampia escursione dinamica su pressione leggera/forte, inclinazione e velocità
 *   - `'pencil'` (Matita): effetto grafite/pastello molto sensibile all'inclinazione
 *   - `'highlighter'` (Evidenziatore): fascia larga leggermente modulata da pressione e velocità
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
 * centrata attorno a ~1.0x, snellendo leggermente i traversali e arricchendo le aste discendenti.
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
  observedPressureMax = null,
  adaptivePressure = true,
  pressureCtx = null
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
    const normPredP = pressureCtx
      ? normalizePenPressureFast(latestPred.pressure, pressureCtx, true, lastP)
      : normalizePenPressure(latestPred.pressure, {
          platform,
          sensitivity,
          isDrawing: true,
          lastValidPressure: lastP,
          hasDynamicPressure,
          observedPressureMin,
          observedPressureMax,
          adaptivePressure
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
