/**
 * @module features/tools/pointer-utils
 *
 * Utility pure di coordinate canvas, pooling punti, rilevamento pen-eraser
 * e tracking pressione penna. Estratto da tool-shared.js per evitare cicli
 * tra gli strumenti (lazo, text, eraser) e i riconoscitori (scribble, shapes).
 */

import { state, viewport } from '../../shared/core/state.js';
import { getPenCapabilities } from '../platform/profiles/index.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../render/canvas-helpers.js';
import {
  getPressureParams,
  normalizePenPressureFast,
  resolvePressureNormalizationContext,
  extractEventTilt
} from './ink/pen-style.js';

const MAX_POOL_SIZE = 2000;

let _lastValidPenPressure = 0;

export function resetLastValidPenPressure() {
  _lastValidPenPressure = 0;
}

export function seedLastValidPenPressure(pressure) {
  if (Number.isFinite(pressure) && pressure > 0) {
    _lastValidPenPressure = Math.max(0.005, Math.min(1.0, pressure));
  }
}

export function isPenEraser(e) {
  if (!e) return false;
  if (e.pointerType === 'eraser') return true;
  if (e.button === 5) return true;
  if (typeof e.buttons === 'number' && (e.buttons & 32) !== 0) return true;
  return false;
}

const _pointPool = [];
let _pointPoolIdx = 0;

export function resetPointPool() {
  _pointPoolIdx = 0;
  if (_pointPool.length > MAX_POOL_SIZE) {
    _pointPool.length = MAX_POOL_SIZE;
  }
}

let _strokeRect = null;

export function invalidateStrokeRect() {
  _strokeRect = null;
}

export function getCanvasRect(canvas) {
  if (_strokeRect &&
      _strokeRect._cacheCanvas === canvas &&
      _strokeRect._cacheVpScale === viewport.scale &&
      _strokeRect._cacheVpX === viewport.x &&
      _strokeRect._cacheVpY === viewport.y) {
    return _strokeRect;
  }
  const r = canvas.getBoundingClientRect();
  const w = r.width > 0 ? r.width : 1;
  const h = r.height > 0 ? r.height : 1;
  _strokeRect = {
    left: r.left, top: r.top,
    width: r.width, height: r.height,
    right: r.right, bottom: r.bottom,
    x: r.x, y: r.y,
    scaleX: PAGE_WIDTH / w,
    scaleY: PAGE_HEIGHT / h,
    _cacheCanvas: canvas,
    _cacheVpScale: viewport.scale,
    _cacheVpX: viewport.x,
    _cacheVpY: viewport.y
  };
  return _strokeRect;
}

const _sharedPressureCtx = {};
let _hasSharedPressureCtx = false;

function _getSharedPressureCtx() {
  const sens = getPressureParams().sensitivity;
  const caps = getPenCapabilities();
  const adaptivePressure = state.settings?.adaptivePressure !== false;
  const plat = state.platform.family;
  if (_hasSharedPressureCtx &&
      _sharedPressureCtx._capsRef === caps &&
      _sharedPressureCtx.sensitivity === sens &&
      _sharedPressureCtx.platform === plat &&
      _sharedPressureCtx.adaptivePressure === adaptivePressure) {
    return _sharedPressureCtx;
  }
  _hasSharedPressureCtx = true;
  return resolvePressureNormalizationContext({
    platform: plat,
    sensitivity: sens,
    hasDynamicPressure: caps.hasDynamicPressure,
    observedPressureMin: caps.pressureMin,
    observedPressureMax: caps.pressureMax,
    adaptivePressure,
    capsRef: caps,
    target: _sharedPressureCtx
  });
}

export function getCanvasCoords(e, canvas, fallbackPointerType = null, pressureCtx = null) {
  const rect = getCanvasRect(canvas);

  let p;
  if (_pointPoolIdx < _pointPool.length) {
    p = _pointPool[_pointPoolIdx++];
  } else {
    p = {
      x: 0, y: 0, pressure: 0.5, tiltX: 0, tiltY: 0, speed: 0,
      pointerType: 'pen', timeStamp: 0, _pressureFallback: false, _clusterCount: 1
    };
    _pointPool.push(p);
    _pointPoolIdx++;
  }
  p.x = (e.clientX - rect.left) * rect.scaleX;
  p.y = (e.clientY - rect.top) * rect.scaleY;
  p._clusterCount = 1;

  const ptrType = e.pointerType || fallbackPointerType || '';
  p._pressureFallback = false;

  if (ptrType === 'pen') {
    const rawP = Number.isFinite(e.pressure) ? e.pressure : 0;
    const isFallback = rawP <= 0;
    const ctx = pressureCtx || _getSharedPressureCtx();
    const norm = normalizePenPressureFast(
      rawP,
      ctx,
      state.isDrawing,
      state.isDrawing ? _lastValidPenPressure : 0
    );
    p._pressureFallback = isFallback;
    if (state.isDrawing && !isFallback) {
      _lastValidPenPressure = norm;
    }
    p.pressure = norm;
  } else {
    p.pressure = 0.5;
  }

  if (e.tiltX || e.tiltY) {
    p.tiltX = e.tiltX || 0;
    p.tiltY = e.tiltY || 0;
  } else if (Number.isFinite(e.altitudeAngle) && e.altitudeAngle < Math.PI / 2) {
    const t = extractEventTilt(e);
    p.tiltX = t.tiltX;
    p.tiltY = t.tiltY;
  } else {
    p.tiltX = 0;
    p.tiltY = 0;
  }
  p.speed = 0;
  p.pointerType = ptrType;
  p.timeStamp = e.timeStamp || 0;
  return p;
}
