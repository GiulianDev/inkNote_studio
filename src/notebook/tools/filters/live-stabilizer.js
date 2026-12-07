/**
 * @module notebook/tools/filters/live-stabilizer
 *
 * Logica pura (zero DOM / zero store globale) per il filtro geometrico live XY durante la scrittura:
 *   - 0% (`stabilization < 0.005`): bypass puro 1:1 senza alcun filtro sulle coordinate né lag
 *   - 1..100%: One Euro Filter 2D isotropico O(1) con discretizzazione continua esatta
 *     First-Order Hold (FOH) invariante al refresh rate (60Hz / 120Hz / 240Hz) e deadzone
 *     stazionaria progressiva
 *   - `lazyString=true`: aggiunge un cordino virtuale O(1) modulato dallo slider live con
 *     chiusura dolce guidata dalla velocità allo stacco (`flushTail`)
 *
 * La stabilizzazione live gestisce esclusivamente le coordinate `(x, y)` lasciando invariata
 * la pressione (regolata separatamente in `tools/ink/pen-style.js`). I parametri sono agnostici
 * allo strumento (identici per Penna, Matita e Stilografica).
 */

import { getDeviceProfile } from '../../platform/profiles/index.js';

function _clamp(val, min, max) {
  return val < min ? min : (val > max ? max : val);
}

function _clamp01(val) {
  return _clamp(val, 0, 1);
}

export function getStabilizerParams(stabilization = 0.30, scale = 1.0, platform = 'desktop', lazyString = false) {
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
      minCutoff: Infinity,
      beta: 0,
      fastSlope: 0,
      dCutoff: 1.0,
      cutoffScale: 1.0,
      lazyString: false,
      lazyRadius: 0,
      deadzone: 0.01,
      restDeadzone: 0.01
    };
  }

  // iOS Apple Pencil 120/240Hz resta leggermente più reattivo per lag percettivo minimo sul vetro
  const cutoffScale = plat === 'ios' ? 1.35 : (plat === 'android' ? 1.08 : 1.0);
  const t = _clamp01((s - 0.005) / 0.995);

  // Curva unica C-infinito traslata e con maggiore sensibilità nella fascia bassa:
  // parte pressoché trasparente 1:1 (95 Hz a 1%, passaggio 0->1 impercettibile),
  // accompagna con fine modulazione tutta la fascia bassa/media (44 Hz a 30%, 26 Hz a 50%)
  // e usa l'ex 60% come nuovo massimo 100% (7.20 Hz, beta 0.132, fastSlope 0.12).
  const expFrac = Math.pow(t, 1.05);
  const minCutoff = 95.0 * Math.pow(7.20 / 95.0, expFrac);
  const beta = 2.10 * Math.pow(0.132 / 2.10, expFrac);
  const fastSlope = 0.12 + 0.56 * Math.pow(Math.max(0, 1 - t * t), 1.65);
  const dCutoff = 9.0 - t * 4.5;

  // Nessun gradino iniziale sul cordino: parte da ~0 px a 1% fino a 7.20 px / zoom al 100% (ex 60%)
  const isLazy = !!lazyString;
  const lazyRadius = isLazy
    ? ((Math.pow(t, 1.55) * 7.20) / vpScale)
    : 0;

  const baseDeadzone = Math.pow(t, 2.0) * 0.115;
  const profileMinDeadzone = typeof stabCfg.minDeadzonePx === 'function'
    ? stabCfg.minDeadzonePx(s)
    : (stabCfg.minDeadzonePx || 0);
  const deadzone = Math.min(1.0, Math.max(profileMinDeadzone, baseDeadzone) / vpScale);

  // Anti-tremolio stazionario con curva Hill spostata verso destra (k = 0.19, exp = 2.6):
  // praticamente nullo nei bassi valori (1..15%) per non alterare dettagli o stacco 0->1,
  // efficace nella fascia media/alta (50..100%) per bloccare il tremolio a punta ferma.
  const restMax = Math.min(2.1, Math.max(deadzone, (stabCfg.restDeadzoneMinPx || 1.38) / vpScale));
  const t26 = Math.pow(t, 2.6);
  const k26 = Math.pow(0.19, 2.6);
  const restHill = _clamp01((t26 / (t26 + k26)) * (1 + k26));
  const restDeadzone = deadzone + restHill * Math.max(0, restMax - deadzone);

  return {
    mode: isLazy ? 'lazy-string' : 'one-euro',
    platform: plat,
    s,
    minCutoff: minCutoff * cutoffScale,
    beta: beta * cutoffScale,
    fastSlope: fastSlope * cutoffScale,
    dCutoff,
    cutoffScale,
    lazyString: isLazy,
    lazyRadius,
    deadzone,
    restDeadzone
  };
}

/**
 * Sospende la preview predittiva su `.prediction-canvas` solo quando il raggio su schermo
 * del cordino (`lazyRadius * vpScale`) è percettibile (>= 0.35 px), evitando uno scatto
 * di latenza tra `0%` e i bassissimi valori (`1..14%`) quando il cordino è quasi nullo.
 */
export function shouldSuspendPredictionForLazyString(stabilization = 0.30, _scale = 1.0) {
  const s = _clamp01(stabilization == null ? 0.30 : stabilization);
  if (s < 0.005) return false;
  const t = _clamp01((s - 0.005) / 0.995);
  return (Math.pow(t, 1.55) * 7.20) >= 0.35;
}

/**
 * Crea uno stabilizzatore stateful per un singolo tratto, indipendente dallo strumento.
 * Implementa un One Euro Filter 2D isotropico O(1) con discretizzazione continua esatta
 * First-Order Hold (FOH) su rampa lineare `[prevInput, currInput]`, più cordino virtuale
 * opzionale (`lazyString`) con chiusura dolce guidata dalla velocità (`flushTail`).
 */
export function createStrokeStabilizer(initialPoint = null, {
  platform = 'desktop',
  dtMsHint = null
} = {}) {
  const defaultProfile = getDeviceProfile(platform);
  const defaultPlatform = defaultProfile.family;

  const RING_CAP = 16;
  const ringX = new Float64Array(RING_CAP);
  const ringY = new Float64Array(RING_CAP);
  const ringArc = new Float64Array(RING_CAP);
  let ringHead = -1;
  let ringLen = 0;

  let hasInit = false;
  let cumArc = 0;
  let moveCount = 0;
  let lastRawX = 0;
  let lastRawY = 0;
  let lastInputX = 0;
  let lastInputY = 0;
  let anchorX = 0;
  let anchorY = 0;
  let hasLazyUsed = false;
  let lastFilteredX = 0;
  let lastFilteredY = 0;
  let edx = 0;
  let edy = 0;
  let lastAcceptX = 0;
  let lastAcceptY = 0;
  let lastRawPressure = 0.5;
  let lastTiltX = 0;
  let lastTiltY = 0;
  let lastPointerType = 'pen';
  let lastRawTs = 0;
  let observedDtMs = (Number.isFinite(dtMsHint) && dtMsHint >= 3 && dtMsHint <= 34)
    ? dtMsHint
    : defaultProfile.stabilizer.defaultDtMs;

  const _pushRing = (x, y, arc) => {
    ringHead = (ringHead + 1) % RING_CAP;
    ringX[ringHead] = x;
    ringY[ringHead] = y;
    ringArc[ringHead] = arc;
    if (ringLen < RING_CAP) ringLen++;
  };

  if (initialPoint) {
    hasInit = true;
    const initTs = Number.isFinite(initialPoint.timeStamp) && initialPoint.timeStamp > 0
      ? initialPoint.timeStamp
      : 0;
    cumArc = 0;
    moveCount = 0;
    lastRawX = initialPoint.x;
    lastRawY = initialPoint.y;
    lastInputX = initialPoint.x;
    lastInputY = initialPoint.y;
    anchorX = initialPoint.x;
    anchorY = initialPoint.y;
    lastFilteredX = initialPoint.x;
    lastFilteredY = initialPoint.y;
    edx = 0;
    edy = 0;
    lastAcceptX = initialPoint.x;
    lastAcceptY = initialPoint.y;
    lastRawPressure = initialPoint.pressure != null ? initialPoint.pressure : 0.5;
    lastTiltX = initialPoint.tiltX || 0;
    lastTiltY = initialPoint.tiltY || 0;
    lastPointerType = initialPoint.pointerType || 'pen';
    lastRawTs = initTs;
    _pushRing(initialPoint.x, initialPoint.y, 0);
  }

  const _resolveRawPressure = (rawPoint) => {
    if (rawPoint && !rawPoint._pressureFallback && Number.isFinite(rawPoint.pressure)) {
      lastRawPressure = rawPoint.pressure;
    }
    return lastRawPressure;
  };

  let _cachedCfg = null;
  let _cachedCfgLevel = NaN;
  let _cachedCfgScale = NaN;
  let _cachedCfgPlat = '';
  let _cachedCfgLazy = null;

  return {

    filterPoint(rawPoint, { stabilization, smoothing, scale = 1.0, platform: overridePlat = null, lazyString = false } = {}) {
      const rawLevel = stabilization !== undefined
        ? stabilization
        : (smoothing !== undefined ? smoothing : 0.30);
      const effLevel = rawLevel == null ? 0.30 : (Number.isFinite(rawLevel) ? rawLevel : 0.30);
      const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const effPlat = overridePlat || defaultPlatform;
      const isLazy = !!lazyString;

      let cfg = _cachedCfg;
      if (!cfg ||
          effLevel !== _cachedCfgLevel ||
          vpScale !== _cachedCfgScale ||
          effPlat !== _cachedCfgPlat ||
          isLazy !== _cachedCfgLazy) {
        cfg = getStabilizerParams(effLevel, vpScale, effPlat, isLazy);
        _cachedCfg = cfg;
        _cachedCfgLevel = effLevel;
        _cachedCfgScale = vpScale;
        _cachedCfgPlat = effPlat;
        _cachedCfgLazy = isLazy;
      }
      const ts = Number.isFinite(rawPoint.timeStamp) ? rawPoint.timeStamp : 0;

      if (!hasInit) {
        hasInit = true;
        cumArc = 0;
        moveCount = 0;
        lastRawX = rawPoint.x;
        lastRawY = rawPoint.y;
        lastInputX = rawPoint.x;
        lastInputY = rawPoint.y;
        anchorX = rawPoint.x;
        anchorY = rawPoint.y;
        lastFilteredX = rawPoint.x;
        lastFilteredY = rawPoint.y;
        edx = 0;
        edy = 0;
        lastAcceptX = rawPoint.x;
        lastAcceptY = rawPoint.y;
        lastRawPressure = rawPoint.pressure != null ? rawPoint.pressure : 0.5;
        lastTiltX = rawPoint.tiltX || 0;
        lastTiltY = rawPoint.tiltY || 0;
        lastPointerType = rawPoint.pointerType || 'pen';
        lastRawTs = ts > 0 ? ts : 0;
        _pushRing(rawPoint.x, rawPoint.y, 0);
        return {
          accepted: true,
          x: rawPoint.x,
          y: rawPoint.y,
          pressure: lastRawPressure,
          distFromAccepted: 0,
          dtMs: observedDtMs
        };
      }

      let rawDtMs;
      if (ts > 0 && lastRawTs > 0) {
        if (ts > lastRawTs) {
          rawDtMs = ts - lastRawTs;
          observedDtMs = observedDtMs * 0.7 + _clamp(rawDtMs, 3, 33.34) * 0.3;
        } else {
          rawDtMs = 4.0;
        }
      } else {
        rawDtMs = observedDtMs;
      }
      const effectiveDtMs = _clamp(rawDtMs * 0.75 + observedDtMs * 0.25, 2, 48);
      if (ts > 0) {
        lastRawTs = ts;
      }

      lastRawX = rawPoint.x;
      lastRawY = rawPoint.y;
      if (Number.isFinite(rawPoint.tiltX)) lastTiltX = rawPoint.tiltX;
      if (Number.isFinite(rawPoint.tiltY)) lastTiltY = rawPoint.tiltY;
      if (rawPoint.pointerType) lastPointerType = rawPoint.pointerType;

      // Fascia 0 (stabilization=0): tracciamento puro 1:1 senza alcun filtro né smorzamento
      if (cfg.mode === 'bypass') {
        lastInputX = rawPoint.x;
        lastInputY = rawPoint.y;
        anchorX = rawPoint.x;
        anchorY = rawPoint.y;
        const passPressure = _resolveRawPressure(rawPoint);
        const outX = rawPoint.x;
        const outY = rawPoint.y;
        lastFilteredX = outX;
        lastFilteredY = outY;

        const dist = Math.hypot(outX - lastAcceptX, outY - lastAcceptY);
        if (dist < cfg.deadzone) {
          return {
            accepted: false,
            x: lastAcceptX,
            y: lastAcceptY,
            pressure: passPressure,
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
          pressure: passPressure,
          distFromAccepted: dist,
          dtMs: effectiveDtMs
        };
      }

      // Effetto cordino (Lazy String) opzionale: trattiene la traccia finché la penna
      // resta dentro il cerchio di raggio `lazyRadius`, poi tira il capo lungo la corda tesa.
      let inputX = rawPoint.x;
      let inputY = rawPoint.y;
      if (cfg.lazyRadius > 0) {
        hasLazyUsed = true;
        const adx = rawPoint.x - anchorX;
        const ady = rawPoint.y - anchorY;
        const ad = Math.hypot(adx, ady);
        if (ad <= cfg.lazyRadius) {
          const slackDtSec = _clamp((Number.isFinite(rawDtMs) ? rawDtMs : effectiveDtMs) * 0.001, 0.002, 1.0);
          const alphaDecay = 1 - Math.exp(-slackDtSec * 2 * Math.PI * cfg.dCutoff);
          edx *= (1 - alphaDecay);
          edy *= (1 - alphaDecay);
          const passPressure = _resolveRawPressure(rawPoint);
          return {
            accepted: false,
            x: lastAcceptX,
            y: lastAcceptY,
            pressure: passPressure,
            distFromAccepted: 0,
            dtMs: effectiveDtMs
          };
        }
        inputX = rawPoint.x - (adx / ad) * cfg.lazyRadius;
        inputY = rawPoint.y - (ady / ad) * cfg.lazyRadius;
        anchorX = inputX;
        anchorY = inputY;
      }

      const prevInputX = lastInputX;
      const prevInputY = lastInputY;
      const inputDx = inputX - prevInputX;
      const inputDy = inputY - prevInputY;
      const stepInput = Math.hypot(inputDx, inputDy);
      cumArc += stepInput;
      lastInputX = inputX;
      lastInputY = inputY;
      _pushRing(inputX, inputY, cumArc);
      moveCount++;

      // Valuta progressione curva su span fisico minimo (indipendente dagli Hz del digitizer)
      const minLegArc = Math.max(0.45, cfg.deadzone * 0.9);
      let midSlot = -1;
      let farSlot = -1;
      for (let off = 1; off < ringLen; off++) {
        const slot = (ringHead - off + RING_CAP) % RING_CAP;
        if (midSlot < 0) {
          if (cumArc - ringArc[slot] >= minLegArc) {
            midSlot = slot;
          }
        } else if (ringArc[midSlot] - ringArc[slot] >= minLegArc) {
          farSlot = slot;
          break;
        }
      }
      if (midSlot < 0 && ringLen >= 2) midSlot = (ringHead - 1 + RING_CAP) % RING_CAP;
      if (farSlot < 0 && ringLen >= 3) farSlot = (ringHead - 2 + RING_CAP) % RING_CAP;

      const distInput = Math.hypot(inputX - lastAcceptX, inputY - lastAcceptY);
      let isProgressiveCurve = false;
      if (midSlot >= 0 && farSlot >= 0 && midSlot !== farSlot) {
        const v1x = ringX[midSlot] - ringX[farSlot];
        const v1y = ringY[midSlot] - ringY[farSlot];
        const v2x = inputX - ringX[midSlot];
        const v2y = inputY - ringY[midSlot];
        const span2 = Math.hypot(inputX - ringX[farSlot], inputY - ringY[farSlot]);
        isProgressiveCurve = (v1x * v2x + v1y * v2y > 0) &&
          span2 >= Math.max(0.75, cfg.deadzone * 1.8);
      }
      const isResting = cfg.lazyRadius > 0
        ? false
        : (!isProgressiveCurve && distInput < cfg.restDeadzone);

      const dtSec = Math.max(0.002, effectiveDtMs * 0.001);
      const velDtSec = rawDtMs > 50 ? _clamp(rawDtMs * 0.001, dtSec, 1.0) : dtSec;
      const vx = (inputDx * vpScale) / velDtSec;
      const vy = (inputDy * vpScale) / velDtSec;

      if (moveCount === 1) {
        edx = vx;
        edy = vy;
      } else {
        const alphaD = 1 - Math.exp(-velDtSec * 2 * Math.PI * cfg.dCutoff);
        edx += (vx - edx) * alphaD;
        edy += (vy - edy) * alphaD;
      }

      const speedScreenPxS = Math.hypot(edx, edy);
      const fc = cfg.minCutoff + cfg.beta * speedScreenPxS + (cfg.fastSlope || 0) * Math.max(0, speedScreenPxS - 140);
      const a = dtSec * 2 * Math.PI * fc;
      const e = Math.exp(-a);
      const phi = a < 1e-4 ? (1 - 0.5 * a + (a * a) / 6) : ((1 - e) / a);

      // Soluzione analitica First-Order Hold (FOH)
      const filteredX = e * lastFilteredX + (1 - phi) * inputX + (phi - e) * prevInputX;
      const filteredY = e * lastFilteredY + (1 - phi) * inputY + (phi - e) * prevInputY;

      const passPressure = _resolveRawPressure(rawPoint);

      if (isResting) {
        lastFilteredX = lastAcceptX;
        lastFilteredY = lastAcceptY;
        return {
          accepted: false,
          x: filteredX,
          y: filteredY,
          pressure: passPressure,
          distFromAccepted: distInput,
          dtMs: effectiveDtMs
        };
      }

      lastFilteredX = filteredX;
      lastFilteredY = filteredY;

      const dist = Math.hypot(filteredX - lastAcceptX, filteredY - lastAcceptY);
      if (dist < cfg.deadzone) {
        return {
          accepted: false,
          x: filteredX,
          y: filteredY,
          pressure: passPressure,
          distFromAccepted: dist,
          dtMs: effectiveDtMs
        };
      }

      lastAcceptX = filteredX;
      lastAcceptY = filteredY;

      return {
        accepted: true,
        x: filteredX,
        y: filteredY,
        pressure: passPressure,
        distFromAccepted: dist,
        dtMs: effectiveDtMs
      };
    },

    /**
     * Completa dolcemente al sollevamento dello stilo (`pointerup`) l'eventuale coda residua
     * lasciata dal cordino (`lazyString`), modulando il recupero sulla velocità d'uscita:
     *   - stacco lento/fermo (<= 35 px/s) -> nessuno scatto sulla punta
     *   - stacco fluido/veloce -> arco quadratico tangente in 2–5 punti verso `lastRaw`
     */
    flushTail({ lazyString = false, stabilization = 0.30, scale = 1.0, speedPx = 0, prevPoint = null, lastPressure = null } = {}) {
      if (!hasInit || !hasLazyUsed || !lazyString || stabilization < 0.005) return [];
      const gx = lastRawX - lastAcceptX;
      const gy = lastRawY - lastAcceptY;
      const gapLen = Math.hypot(gx, gy);
      if (gapLen < 1.25) return [];

      const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const speedFromCord = Math.hypot(edx, edy);
      const speedFromEma = (Number.isFinite(speedPx) ? speedPx : 0) * 60 * vpScale;
      const vScreen = moveCount >= 2 ? speedFromCord : Math.max(speedFromCord, speedFromEma);
      if (vScreen <= 35) return [];

      let tx = gx / gapLen;
      let ty = gy / gapLen;
      if (prevPoint) {
        const dx = lastAcceptX - prevPoint.x;
        const dy = lastAcceptY - prevPoint.y;
        const tLen = Math.hypot(dx, dy);
        if (tLen > 0.5) {
          const ux = dx / tLen;
          const uy = dy / tLen;
          const dot = ux * tx + uy * ty;
          if (dot < -0.15) return [];
          tx = ux * 0.65 + tx * 0.35;
          ty = uy * 0.65 + ty * 0.35;
          const blendLen = Math.hypot(tx, ty) || 1;
          tx /= blendLen;
          ty /= blendLen;
        }
      }

      const catchRatio = _clamp((vScreen - 35) / 280, 0.15, 1.0);
      const reach = gapLen * catchRatio;
      const p0x = lastAcceptX;
      const p0y = lastAcceptY;
      const p2x = p0x + (gx / gapLen) * reach;
      const p2y = p0y + (gy / gapLen) * reach;
      const p1x = p0x + tx * (reach * 0.45);
      const p1y = p0y + ty * (reach * 0.45);

      const steps = Math.max(2, Math.min(5, Math.ceil(reach / 3.5)));
      const out = [];
      const baseSpeed = Number.isFinite(speedPx) ? speedPx : (vScreen / (60 * vpScale));
      const basePressure = Number.isFinite(lastPressure) ? lastPressure : lastRawPressure;
      for (let k = 1; k <= steps; k++) {
        const u = k / steps;
        const inv = 1 - u;
        out.push({
          x: inv * inv * p0x + 2 * inv * u * p1x + u * u * p2x,
          y: inv * inv * p0y + 2 * inv * u * p1y + u * u * p2y,
          pressure: _clamp(basePressure * (1 - 0.14 * catchRatio * u), 0.005, 1.0),
          tiltX: lastTiltX,
          tiltY: lastTiltY,
          speed: baseSpeed * (1 - 0.12 * u),
          pointerType: lastPointerType
        });
      }
      lastAcceptX = p2x;
      lastAcceptY = p2y;
      return out;
    }
  };
}
