/**
 * @module features/persistence/serialization
 *
 * Serializzazione packed per IDB e history.
 *
 *   - campo `opacity` per stroke (0.1..1.0), fuori dal packed buffer
 *   - campo `style` per stroke ('solid' | 'dashed' | 'dashed-large' | 'dotted' | 'dash-dot')
 *   - migrazione soft: highlighter legacy nero → giallo, opacity
 *     undefined → default tool, style undefined → 'solid'
 */

import { setNonEnumerable } from '../core/helpers.js';

export const PACKED_STRIDE = 7;

const PT_PEN = 0;
const PT_TOUCH = 1;
const PT_MOUSE = 2;
const PT_ERASER = 3;

const HIGHLIGHTER_DEFAULT_COLOR = '#FFEB3B';
const HIGHLIGHTER_LEGACY_OPACITY = 0.4;

function _pointerTypeToInt(pt) {
  switch (pt) {
    case 'touch':  return PT_TOUCH;
    case 'mouse':  return PT_MOUSE;
    case 'eraser': return PT_ERASER;
    default:       return PT_PEN;
  }
}

function _intToPointerType(n) {
  switch (n) {
    case PT_TOUCH:  return 'touch';
    case PT_MOUSE:  return 'mouse';
    case PT_ERASER: return 'eraser';
    default:        return 'pen';
  }
}

function _isLegacyBlack(c) {
  return !c || c === '#000000' || c === '#000' || c === 'black';
}

function _cloneInkParamsOptional(p) {
  if (!p || typeof p !== 'object') return null;
  if (!Number.isFinite(p.lightMul) || !Number.isFinite(p.heavyMul) || !Number.isFinite(p.curve)) {
    return null;
  }
  return {
    lightMul: p.lightMul,
    heavyMul: p.heavyMul,
    curve: p.curve,
    speedWeight: Number.isFinite(p.speedWeight) ? p.speedWeight : 0.25
  };
}

function _sameInkParams(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.lightMul === b.lightMul &&
         a.heavyMul === b.heavyMul &&
         a.curve === b.curve &&
         a.speedWeight === b.speedWeight;
}

function _normalizeStrokeSmoothingAlgo(algo) {
  return (algo === 'auto' || algo === 'hybrid' || algo === 'gaussian' || algo === 'polynomial') ? algo : undefined;
}

export function packStroke(s) {
  if (!s) return s;
  const inkParams = _cloneInkParamsOptional(s.inkParams);
  const smoothing = Number.isFinite(s.smoothing) ? s.smoothing : undefined;
  const smoothingAlgorithm = _normalizeStrokeSmoothingAlgo(s.smoothingAlgorithm);
  const captureScale = (Number.isFinite(s.captureScale) && s.captureScale > 0 && s.captureScale !== 1)
    ? s.captureScale
    : undefined;
  if (!s.points && s.packed) {
    const out = {
      tool: s.tool,
      color: s.color,
      size: s.size,
      opacity: s.opacity != null ? s.opacity : 1.0,
      style: s.style || 'solid',
      packed: s.packed,
      count: s.count != null ? s.count : ((s.packed.length / PACKED_STRIDE) | 0)
    };
    if (smoothing !== undefined) out.smoothing = smoothing;
    if (smoothingAlgorithm !== undefined) out.smoothingAlgorithm = smoothingAlgorithm;
    if (captureScale !== undefined) out.captureScale = captureScale;
    if (inkParams) out.inkParams = inkParams;
    return out;
  }
  const pts = s.points;
  const n = pts ? pts.length : 0;
  const opacity = s.opacity != null ? s.opacity : 1.0;
  const style = s.style || 'solid';

  const cached = s._packedCache;
  if (cached &&
      cached.count === n &&
      cached.tool === s.tool &&
      cached.color === s.color &&
      cached.size === s.size &&
      cached.opacity === opacity &&
      cached.style === style &&
      cached.smoothing === smoothing &&
      cached.smoothingAlgorithm === smoothingAlgorithm &&
      cached.captureScale === captureScale &&
      _sameInkParams(cached.inkParams, inkParams)) {
    return cached;
  }

  const buf = new Float32Array(n * PACKED_STRIDE);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const o = i * PACKED_STRIDE;
    buf[o]     = p.x;
    buf[o + 1] = p.y;
    buf[o + 2] = p.pressure != null ? p.pressure : 0.5;
    buf[o + 3] = p.tiltX || 0;
    buf[o + 4] = p.tiltY || 0;
    buf[o + 5] = p.speed || 0;
    buf[o + 6] = _pointerTypeToInt(p.pointerType);
  }
  const packed = {
    tool: s.tool,
    color: s.color,
    size: s.size,
    opacity,
    style,
    packed: buf,
    count: n
  };
  if (smoothing !== undefined) packed.smoothing = smoothing;
  if (smoothingAlgorithm !== undefined) packed.smoothingAlgorithm = smoothingAlgorithm;
  if (captureScale !== undefined) packed.captureScale = captureScale;
  if (inkParams) packed.inkParams = inkParams;
  setNonEnumerable(s, '_packedCache', packed);
  return packed;
}

export function unpackStroke(s) {
  if (!s) return s;

  // Legacy: stroke highlighter nero pre-palette colorata
  let color = s.color;
  if (s.tool === 'highlighter' && _isLegacyBlack(color)) {
    color = HIGHLIGHTER_DEFAULT_COLOR;
  }

  // Legacy: opacity undefined
  let opacity = s.opacity;
  if (opacity == null) {
    opacity = s.tool === 'highlighter' ? HIGHLIGHTER_LEGACY_OPACITY : 1.0;
  }

  const style = s.style || 'solid';
  const inkParams = _cloneInkParamsOptional(s.inkParams);
  const smoothing = Number.isFinite(s.smoothing) ? s.smoothing : undefined;
  const smoothingAlgorithm = _normalizeStrokeSmoothingAlgo(s.smoothingAlgorithm);
  const captureScale = (Number.isFinite(s.captureScale) && s.captureScale > 0 && s.captureScale !== 1)
    ? s.captureScale
    : undefined;

  if (!s.packed) {
    const out = { tool: s.tool, color, size: s.size, opacity, style, points: s.points };
    if (smoothing !== undefined) out.smoothing = smoothing;
    if (smoothingAlgorithm !== undefined) out.smoothingAlgorithm = smoothingAlgorithm;
    if (captureScale !== undefined) out.captureScale = captureScale;
    if (inkParams) out.inkParams = inkParams;
    return out;
  }

  const buf = s.packed;
  const n = s.count != null ? s.count : (buf ? (buf.length / PACKED_STRIDE) | 0 : 0);
  const pts = new Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * PACKED_STRIDE;
    pts[i] = {
      x: buf[o],
      y: buf[o + 1],
      pressure: buf[o + 2],
      tiltX: buf[o + 3],
      tiltY: buf[o + 4],
      speed: buf[o + 5],
      pointerType: _intToPointerType(buf[o + 6])
    };
  }

  const out = { tool: s.tool, color, size: s.size, opacity, style, points: pts };
  if (smoothing !== undefined) out.smoothing = smoothing;
  if (smoothingAlgorithm !== undefined) out.smoothingAlgorithm = smoothingAlgorithm;
  if (captureScale !== undefined) out.captureScale = captureScale;
  if (inkParams) out.inkParams = inkParams;
  const packedRef = {
    tool: s.tool,
    color,
    size: s.size,
    opacity,
    style,
    packed: buf,
    count: n
  };
  if (smoothing !== undefined) packedRef.smoothing = smoothing;
  if (smoothingAlgorithm !== undefined) packedRef.smoothingAlgorithm = smoothingAlgorithm;
  if (captureScale !== undefined) packedRef.captureScale = captureScale;
  if (inkParams) packedRef.inkParams = inkParams;
  setNonEnumerable(out, '_packedCache', packedRef);
  return out;
}

export function packStrokes(strokes) {
  const n = strokes.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = packStroke(strokes[i]);
  return out;
}

export function unpackStrokes(strokes) {
  if (!strokes) return [];
  const n = strokes.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = unpackStroke(strokes[i]);
  return out;
}