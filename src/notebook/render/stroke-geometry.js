/**
 * @module features/render/stroke-geometry
 *
 * Logica geometrica pura (zero DOM/state) e cache non-enumerabile dei bounding box
 * per tratti (strokes), selezione lazo e hit-testing broad-phase.
 */

import { getDeviceProfile, getAdaptiveSegmentSteps } from '../platform/profiles/index.js';
import { setNonEnumerable } from '../../shared/core/helpers.js';

export { setNonEnumerable };

/**
 * Calcola o restituisce dalla cache non-enumerabile `_bbox` il bounding box
 * esatto dei punti dello stroke (`{ minX, maxX, minY, maxY, len }`).
 * Se `stroke.points.length` è cambiato (es. tratto in corso), ricalcola automaticamente.
 */
export function getRawStrokeBBox(stroke) {
  const pts = stroke && stroke.points;
  if (!pts || pts.length === 0) return null;

  const cached = stroke._bbox;
  const n = pts.length;
  if (cached && cached.len === n) {
    return cached;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const bbox = { minX, maxX, minY, maxY, len: n };
  setNonEnumerable(stroke, '_bbox', bbox);
  return bbox;
}

export function getStrokeBBox(stroke, pad = 0) {
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return null;
  if (!pad) {
    return { minX: raw.minX, maxX: raw.maxX, minY: raw.minY, maxY: raw.maxY };
  }
  return {
    minX: raw.minX - pad,
    maxX: raw.maxX + pad,
    minY: raw.minY - pad,
    maxY: raw.maxY + pad
  };
}

export function getStrokeBBoxRect(stroke, pad = 32) {
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return null;
  const px = pad || 0;
  const x = Math.floor(raw.minX - px);
  const y = Math.floor(raw.minY - px);
  const maxX = Math.ceil(raw.maxX + px);
  const maxY = Math.ceil(raw.maxY + px);
  return {
    x,
    y,
    w: Math.max(1, maxX - x),
    h: Math.max(1, maxY - y)
  };
}

export function invalidateStrokePacked(stroke) {
  if (!stroke || typeof stroke !== 'object') return;
  if (stroke._packedCache !== undefined && stroke._packedCache !== null) {
    setNonEnumerable(stroke, '_packedCache', null);
  }
}

export function invalidateStrokeBBox(stroke) {
  if (!stroke || typeof stroke !== 'object') return;
  if (stroke._bbox !== undefined && stroke._bbox !== null) {
    setNonEnumerable(stroke, '_bbox', null);
  }
  if (stroke._hlPts !== undefined && stroke._hlPts !== null) {
    setNonEnumerable(stroke, '_hlPts', null);
  }
  if (stroke._hlPtsLen !== undefined && stroke._hlPtsLen !== 0) {
    setNonEnumerable(stroke, '_hlPtsLen', 0);
  }
  if (stroke._jitterOffsets !== undefined && stroke._jitterOffsets !== null) {
    setNonEnumerable(stroke, '_jitterOffsets', null);
  }
  if (stroke._postSmoothCache !== undefined && stroke._postSmoothCache !== null) {
    setNonEnumerable(stroke, '_postSmoothCache', null);
  }
  invalidateStrokePacked(stroke);
}

/**
 * Trasla uno stroke di `(dx, dy)` aggiornando in-place sia i punti che
 * le cache runtime (`_bbox`, `_hlPts`, `_postSmoothCache`, `_cacheCanvas.bbox`) senza dover
 * ricostruire la bitmap offscreen.
 */
export function translateStrokeInPlace(stroke, dx, dy) {
  if (!stroke || (dx === 0 && dy === 0)) return;
  const pts = stroke.points;
  if (Array.isArray(pts)) {
    for (let i = 0; i < pts.length; i++) {
      pts[i].x += dx;
      pts[i].y += dy;
    }
  }
  const bbox = stroke._bbox;
  if (bbox) {
    bbox.minX += dx;
    bbox.maxX += dx;
    bbox.minY += dy;
    bbox.maxY += dy;
  }
  const hlPts = stroke._hlPts;
  if (Array.isArray(hlPts)) {
    for (let i = 0; i < hlPts.length; i++) {
      hlPts[i].x += dx;
      hlPts[i].y += dy;
    }
  }
  const smoothCache = stroke._postSmoothCache;
  if (smoothCache && Array.isArray(smoothCache.points) && smoothCache.points !== pts) {
    for (let i = 0; i < smoothCache.points.length; i++) {
      smoothCache.points[i].x += dx;
      smoothCache.points[i].y += dy;
    }
  }
  const cacheEntry = stroke._cacheCanvas;
  if (cacheEntry && cacheEntry.bbox) {
    cacheEntry.bbox.x += dx;
    cacheEntry.bbox.y += dy;
  }
  invalidateStrokePacked(stroke);
}

export function mergeDirtyBBox(acc, minX, maxX, minY, maxY) {
  if (!acc) {
    return { minX, maxX, minY, maxY };
  }
  if (minX < acc.minX) acc.minX = minX;
  if (maxX > acc.maxX) acc.maxX = maxX;
  if (minY < acc.minY) acc.minY = minY;
  if (maxY > acc.maxY) acc.maxY = maxY;
  return acc;
}

export function clampDirtyRect(rect, pageWidth, pageHeight) {
  if (!rect) return null;
  const minX = Math.max(0, rect.minX);
  const minY = Math.max(0, rect.minY);
  const maxX = Math.min(pageWidth, rect.maxX);
  const maxY = Math.min(pageHeight, rect.maxY);
  if (!(maxX > minX && maxY > minY)) return null;
  return { minX, maxX, minY, maxY };
}

export function bboxesOverlap(a, b, pad = 0) {
  if (!a || !b) return false;
  return !(
    a.maxX + pad < b.minX ||
    a.minX - pad > b.maxX ||
    a.maxY + pad < b.minY ||
    a.minY - pad > b.maxY
  );
}

export function computePolygonBBox(points) {
  if (!Array.isArray(points) || points.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

export function isPointInPolygon(point, vs) {
  const x = point.x;
  const y = point.y;
  let inside = false;
  for (let i = 0, j = vs.length - 1; i < vs.length; j = i++) {
    const xi = vs[i].x;
    const yi = vs[i].y;
    const xj = vs[j].x;
    const yj = vs[j].y;
    const intersect = ((yi > y) !== (yj > y)) &&
      (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

export function normalizeTextBoxAngle(angle) {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return 0;
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a <= -Math.PI) a += Math.PI * 2;
  return Math.abs(a) < 1e-6 ? 0 : a;
}

export function getTextBoxDimensions(tb) {
  const w = Math.max(80, tb?.width || 240);
  const h = Math.max(24, tb?.height || 32);
  return { w, h };
}

export function toTextBoxLocalPoint(point, tb) {
  if (!point || !tb) return point;
  const angle = normalizeTextBoxAngle(tb.angle);
  if (angle === 0) return { x: point.x, y: point.y };
  const { w, h } = getTextBoxDimensions(tb);
  const cx = tb.x + w * 0.5;
  const cy = tb.y + h * 0.5;
  const dx = point.x - cx;
  const dy = point.y - cy;
  const cos = Math.cos(-angle);
  const sin = Math.sin(-angle);
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos
  };
}

export function isPointInRotatedTextBox(point, tb, pad = 0) {
  if (!point || !tb) return false;
  const { w, h } = getTextBoxDimensions(tb);
  const local = toTextBoxLocalPoint(point, tb);
  return (
    local.x >= tb.x - pad &&
    local.x <= tb.x + w + pad &&
    local.y >= tb.y - pad &&
    local.y <= tb.y + h + pad
  );
}

export function getTextBoxCorners(tb) {
  if (!tb) return [];
  const { w, h } = getTextBoxDimensions(tb);
  const x0 = tb.x;
  const y0 = tb.y;
  const angle = normalizeTextBoxAngle(tb.angle);
  if (angle === 0) {
    return [
      { x: x0, y: y0 },
      { x: x0 + w, y: y0 },
      { x: x0, y: y0 + h },
      { x: x0 + w, y: y0 + h }
    ];
  }
  const cx = x0 + w * 0.5;
  const cy = y0 + h * 0.5;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const hw = w * 0.5;
  const hh = h * 0.5;
  const offsets = [
    [-hw, -hh],
    [hw, -hh],
    [-hw, hh],
    [hw, hh]
  ];
  return offsets.map(([ox, oy]) => ({
    x: cx + ox * cos - oy * sin,
    y: cy + ox * sin + oy * cos
  }));
}

export function getTextBoxAABB(tb) {
  if (!tb) return null;
  const corners = getTextBoxCorners(tb);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < corners.length; i++) {
    const c = corners[i];
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY
  };
}

export function getSelectionBBoxFromItems(strokes, textBoxes, pad = 0) {
  const hasStrokes = Array.isArray(strokes) && strokes.length > 0;
  const hasText = Array.isArray(textBoxes) && textBoxes.length > 0;
  if (!hasStrokes && !hasText) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  if (hasStrokes) {
    for (let i = 0; i < strokes.length; i++) {
      const b = getRawStrokeBBox(strokes[i]);
      if (!b) continue;
      if (b.minX < minX) minX = b.minX;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxY > maxY) maxY = b.maxY;
    }
  }

  if (hasText) {
    for (let i = 0; i < textBoxes.length; i++) {
      const tb = textBoxes[i];
      if (!tb) continue;
      const box = getTextBoxAABB(tb);
      if (!box) continue;
      if (box.minX < minX) minX = box.minX;
      if (box.maxX > maxX) maxX = box.maxX;
      if (box.minY < minY) minY = box.minY;
      if (box.maxY > maxY) maxY = box.maxY;
    }
  }

  if (minX === Infinity) return null;
  const rMinX = minX - pad;
  const rMaxX = maxX + pad;
  const rMinY = minY - pad;
  const rMaxY = maxY + pad;
  return {
    minX: rMinX,
    maxX: rMaxX,
    minY: rMinY,
    maxY: rMaxY,
    width: rMaxX - rMinX,
    height: rMaxY - rMinY
  };
}

/**
 * Calcola il numero di suddivisioni geometriche per segmento:
 *   - smoothness <= 0.005 o segmenti <= 1.2px -> 1 step (polilinea grezza 1:1 fedele)
 *   - smoothness > 0.005 e > 1.2px -> 2..8 step adattivi alla lunghezza
 */
export function computeSegmentSteps(segLen, smoothness) {
  const s = smoothness == null ? 0.5 : (smoothness < 0 ? 0 : (smoothness > 1 ? 1 : smoothness));
  if (s <= 0.005 || segLen <= 1.2) return 1;
  let base;
  if (segLen <= 3.5) base = 2;
  else if (segLen <= 9) base = 3;
  else if (segLen <= 18) base = 4;
  else if (segLen <= 34) base = 5;
  else base = Math.min(8, Math.ceil(segLen / 6));
  if (s > 0.65 && segLen > 9) {
    return Math.min(8, base + 1);
  }
  return base;
}

/**
 * Varianti ottimizzate per piattaforma di `computeSegmentSteps`.
 */
export function computePlatformSegmentSteps(segLen, smoothness, platform = 'desktop', caps = null) {
  const base = computeSegmentSteps(segLen, smoothness);
  return getAdaptiveSegmentSteps(base, getDeviceProfile(platform), segLen, smoothness, caps);
}

/**
 * Peso di curvatura Centripetal Catmull-Rom:
 *   - smoothness <= 0.005: 0 (segmenti rettilinei puri 1:1 senza arrotondamento)
 *   - > 0.005: [0.86..1.0] per raccordi C1 continui attraverso i punti reali
 */
export function computeCurveWeight(smoothness) {
  const s = smoothness == null ? 0.5 : (smoothness < 0 ? 0 : (smoothness > 1 ? 1 : smoothness));
  if (s <= 0.005) return 0;
  return 0.86 + s * 0.14;
}

/**
 * Pre-calcola le tangenti Centripetal Catmull-Rom (α=0.5, Barry-Goldman) clampate
 * per il segmento `[p1, p2]`: matematicamente privo di loop e overshoot anche con
 * spaziature fortemente irregolari degli stili 60Hz/120Hz.
 */
export function prepareSegmentCurve(out, p0, p1, p2, p3, segLen, smoothness) {
  const s = smoothness == null ? 0.5 : smoothness;
  if (segLen <= 1e-4) {
    out.linear = true;
    return out;
  }
  out.linear = false;
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const w = computeCurveWeight(s);

  const l01 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const l23 = Math.hypot(p3.x - p2.x, p3.y - p2.y);
  const d12 = Math.sqrt(Math.max(1e-4, segLen));

  let m1x = dx;
  let m1y = dy;
  if (l01 > 1e-3) {
    const d01 = Math.sqrt(l01);
    m1x = d12 * ((p1.x - p0.x) / d01 - (p2.x - p0.x) / (d01 + d12) + dx / d12);
    m1y = d12 * ((p1.y - p0.y) / d01 - (p2.y - p0.y) / (d01 + d12) + dy / d12);
  }

  let m2x = dx;
  let m2y = dy;
  if (l23 > 1e-3) {
    const d23 = Math.sqrt(l23);
    m2x = d12 * ((p3.x - p2.x) / d23 - (p3.x - p1.x) / (d12 + d23) + dx / d12);
    m2y = d12 * ((p3.y - p2.y) / d23 - (p3.y - p1.y) / (d12 + d23) + dy / d12);
  }

  // Clamp di sicurezza + prevenzione inversione all'indietro rispetto alla corda
  const maxMag = Math.max(0.5, segLen * 0.95);
  const m1Len = Math.hypot(m1x, m1y);
  if (m1Len > maxMag) {
    const scale = maxMag / m1Len;
    m1x *= scale;
    m1y *= scale;
  }
  const m2Len = Math.hypot(m2x, m2y);
  if (m2Len > maxMag) {
    const scale = maxMag / m2Len;
    m2x *= scale;
    m2y *= scale;
  }

  const segSq = segLen * segLen;
  if (m1x * dx + m1y * dy < -0.25 * segSq) {
    m1x = dx * 0.5;
    m1y = dy * 0.5;
  }
  if (m2x * dx + m2y * dy < -0.25 * segSq) {
    m2x = dx * 0.5;
    m2y = dy * 0.5;
  }

  // Equivalente al blend lineare->curva via identità Hermite (m=dx => P(t)=p1+t*dx)
  out.m1x = dx + (m1x - dx) * w;
  out.m1y = dy + (m1y - dy) * w;
  out.m2x = dx + (m2x - dx) * w;
  out.m2y = dy + (m2y - dy) * w;
  return out;
}

export function evalSegmentCurveInto(out, p1, p2, curve, t) {
  if (curve.linear) {
    out.x = p1.x + (p2.x - p1.x) * t;
    out.y = p1.y + (p2.y - p1.y) * t;
    return;
  }
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  out.x = h00 * p1.x + h10 * curve.m1x + h01 * p2.x + h11 * curve.m2x;
  out.y = h00 * p1.y + h10 * curve.m1y + h01 * p2.y + h11 * curve.m2y;
}

/**
 * Peso di filtro gaussiano [0..1] per il pass finale indipendente dallo strumento.
 */
export function computeRelaxWeight(smoothness) {
  const s = smoothness == null ? 0.5 : (smoothness < 0 ? 0 : (smoothness > 1 ? 1 : smoothness));
  if (s <= 0.005) return 0;
  if (s <= 0.35) return 0.18 + (s / 0.35) * 0.52;
  if (s <= 0.65) return 0.70 + ((s - 0.35) / 0.30) * 0.25;
  return 0.95;
}

let _gaussBufCap = 2048;
let _gaussArc = new Float64Array(_gaussBufCap);
let _gaussTime = new Float64Array(_gaussBufCap);
let _gaussCell = new Float64Array(_gaussBufCap);

function _ensureGaussBuf(minCap) {
  if (minCap <= _gaussBufCap) return;
  let nextCap = _gaussBufCap;
  while (nextCap < minCap) nextCap *= 2;
  _gaussArc = new Float64Array(nextCap);
  _gaussTime = new Float64Array(nextCap);
  _gaussCell = new Float64Array(nextCap);
  _gaussBufCap = nextCap;
}

/**
 * Filtro gaussiano spazio-temporale puro (indipendente dallo strumento e dagli Hz)
 * applicato al tratto senza mutare `pts`:
 *   - s <= 0.005: nessuna allocazione, punti originali intatti
 *   - s > 0.005: convoluzione gaussiana su lunghezza d'arco fisica (Δs) — e Δt se presente —
 *     con quadratura trapezoidale su buffer preallocati e protezione angoli su corda >= 6.5px.
 */
export function buildGaussianSmoothedPoints(pts, smoothness, platform = null) {
  if (!Array.isArray(pts) || pts.length < 4) return pts;
  const s = smoothness == null ? 0.5 : (smoothness < 0 ? 0 : (smoothness > 1 ? 1 : smoothness));
  if (s <= 0.005) return pts;

  const profile = platform ? getDeviceProfile(platform) : null;
  const isSmoothPressure = Boolean(profile && profile.rendering && profile.rendering.smoothPressurePass);
  const n = pts.length;
  _ensureGaussBuf(n);

  let passes = 1;
  let sigmaArc = 3.2;
  let sigmaTimeMs = 10.0;
  let blend = 0;
  let maxShift = 0.45;
  let cornerCosLimit = 0.25;
  let cornerMinFactor = 0.10;

  if (s <= 0.35) {
    const u = s / 0.35;
    passes = isSmoothPressure && s >= 0.18 ? 2 : 1;
    sigmaArc = 3.2 + u * 3.2;
    sigmaTimeMs = 10.0 + u * 5.0;
    blend = 0.32 + u * 0.53;
    maxShift = 0.70 + u * 0.90;
    cornerCosLimit = 0.08;
    cornerMinFactor = 0.06;
  } else if (s <= 0.65) {
    const u = (s - 0.35) / 0.30;
    passes = isSmoothPressure ? 2 : 1;
    sigmaArc = 6.4 + u * 3.4;
    sigmaTimeMs = 15.0 + u * 6.0;
    blend = 0.85 + u * 0.10;
    maxShift = 1.60 + u * 0.65;
    cornerCosLimit = -0.05;
    cornerMinFactor = 0.10;
  } else {
    const u = (s - 0.65) / 0.35;
    passes = 2;
    sigmaArc = 9.8 + u * 4.7;
    sigmaTimeMs = 21.0 + u * 7.0;
    blend = 0.95;
    maxShift = 2.25 + u * 3.75;
    cornerCosLimit = -0.35;
    cornerMinFactor = 0.30;
  }

  let hasTimestamps = true;
  let prevTs = Number.isFinite(pts[0].timeStamp) && pts[0].timeStamp > 0 ? pts[0].timeStamp : 0;
  if (prevTs <= 0) {
    hasTimestamps = false;
  } else {
    _gaussTime[0] = 0;
    for (let i = 1; i < n; i++) {
      const ts = pts[i].timeStamp;
      if (!Number.isFinite(ts) || ts <= prevTs) {
        hasTimestamps = false;
        break;
      }
      _gaussTime[i] = _gaussTime[i - 1] + (ts - prevTs);
      prevTs = ts;
    }
  }

  const inv2S2 = 0.5 / (sigmaArc * sigmaArc);
  const inv2T2 = 0.5 / (sigmaTimeMs * sigmaTimeMs);
  const cutoffArc = sigmaArc * 2.6;
  const cutoffTime = sigmaTimeMs * 2.6;

  let src = pts;
  for (let pass = 0; pass < passes; pass++) {
    _gaussArc[0] = 0;
    for (let i = 1; i < n; i++) {
      _gaussArc[i] = _gaussArc[i - 1] + Math.hypot(src[i].x - src[i - 1].x, src[i].y - src[i - 1].y);
    }

    if (hasTimestamps) {
      const d0 = Math.hypot((_gaussArc[1] - _gaussArc[0]) / sigmaArc, (_gaussTime[1] - _gaussTime[0]) / sigmaTimeMs);
      _gaussCell[0] = Math.max(0.15, 0.5 * d0);
      const dN = Math.hypot((_gaussArc[n - 1] - _gaussArc[n - 2]) / sigmaArc, (_gaussTime[n - 1] - _gaussTime[n - 2]) / sigmaTimeMs);
      _gaussCell[n - 1] = Math.max(0.15, 0.5 * dN);
      for (let i = 1; i < n - 1; i++) {
        const uLeft = Math.hypot((_gaussArc[i] - _gaussArc[i - 1]) / sigmaArc, (_gaussTime[i] - _gaussTime[i - 1]) / sigmaTimeMs);
        const uRight = Math.hypot((_gaussArc[i + 1] - _gaussArc[i]) / sigmaArc, (_gaussTime[i + 1] - _gaussTime[i]) / sigmaTimeMs);
        _gaussCell[i] = Math.max(0.15, 0.5 * (uLeft + uRight));
      }
    } else {
      _gaussCell[0] = Math.max(0.25, 0.5 * (_gaussArc[1] - _gaussArc[0]));
      _gaussCell[n - 1] = Math.max(0.25, 0.5 * (_gaussArc[n - 1] - _gaussArc[n - 2]));
      for (let i = 1; i < n - 1; i++) {
        _gaussCell[i] = Math.max(0.25, 0.5 * (_gaussArc[i + 1] - _gaussArc[i - 1]));
      }
    }

    const out = new Array(n);
    out[0] = src[0];
    out[n - 1] = src[n - 1];
    for (let i = 1; i < n - 1; i++) {
      const curr = src[i];
      const arcI = _gaussArc[i];
      const timeI = hasTimestamps ? _gaussTime[i] : 0;

      const wCenter = _gaussCell[i];
      let sumW = wCenter;
      let sumX = curr.x * wCenter;
      let sumY = curr.y * wCenter;

      const currPenPressure = curr.pointerType === 'pen' && Number.isFinite(curr.pressure);
      let sumPW = currPenPressure ? wCenter : 0;
      let sumP = currPenPressure ? curr.pressure * wCenter : 0;

      for (let j = i - 1; j >= 0; j--) {
        const ds = arcI - _gaussArc[j];
        if (ds > cutoffArc) break;
        const dt = hasTimestamps ? (timeI - _gaussTime[j]) : 0;
        if (hasTimestamps && dt > cutoffTime) break;
        const w = Math.exp(-(ds * ds * inv2S2 + dt * dt * inv2T2)) * _gaussCell[j];
        const pj = src[j];
        sumW += w;
        sumX += pj.x * w;
        sumY += pj.y * w;
        if (currPenPressure && Number.isFinite(pj.pressure)) {
          sumPW += w;
          sumP += pj.pressure * w;
        }
      }

      for (let j = i + 1; j < n; j++) {
        const ds = _gaussArc[j] - arcI;
        if (ds > cutoffArc) break;
        const dt = hasTimestamps ? (_gaussTime[j] - timeI) : 0;
        if (hasTimestamps && dt > cutoffTime) break;
        const w = Math.exp(-(ds * ds * inv2S2 + dt * dt * inv2T2)) * _gaussCell[j];
        const pj = src[j];
        sumW += w;
        sumX += pj.x * w;
        sumY += pj.y * w;
        if (currPenPressure && Number.isFinite(pj.pressure)) {
          sumPW += w;
          sumP += pj.pressure * w;
        }
      }

      const gx = sumX / sumW;
      const gy = sumY / sumW;

      // Protezione angoli reali valutata su corda fisica >= 12px (indipendente dagli Hz)
      let backIdx = i - 1;
      while (backIdx > 0 && (arcI - _gaussArc[backIdx]) < 12.0) backIdx--;
      let fwdIdx = i + 1;
      while (fwdIdx < n - 1 && (_gaussArc[fwdIdx] - arcI) < 12.0) fwdIdx++;

      let localBlend = blend;
      const vx1 = curr.x - src[backIdx].x;
      const vy1 = curr.y - src[backIdx].y;
      const vx2 = src[fwdIdx].x - curr.x;
      const vy2 = src[fwdIdx].y - curr.y;
      const len1 = Math.hypot(vx1, vy1);
      const len2 = Math.hypot(vx2, vy2);
      const minLeg = Math.min(len1, len2);
      if (minLeg > 6.5) {
        const cosAng = (vx1 * vx2 + vy1 * vy2) / (len1 * len2);
        if (cosAng < cornerCosLimit) {
          const cornerScale = Math.min(1, (minLeg - 6.5) / 5.0);
          const minTurnCos = Math.min(0.02, cornerCosLimit - 0.06);
          const t = Math.max(0, Math.min(1, (cosAng - minTurnCos) / Math.max(0.05, cornerCosLimit - minTurnCos)));
          const factor = cornerMinFactor + (1 - cornerMinFactor) * t;
          localBlend *= 1 - (1 - factor) * cornerScale;
        }
      }

      const shiftX = (gx - curr.x) * localBlend;
      const shiftY = (gy - curr.y) * localBlend;
      const mag = Math.hypot(shiftX, shiftY);
      const scale = mag > maxShift ? (maxShift / mag) : 1;

      let outPressure = curr.pressure;
      if (currPenPressure && sumPW > 0) {
        const gp = sumP / sumPW;
        const pWeight = isSmoothPressure ? Math.max(0.55, localBlend * 0.72) : (localBlend * 0.16);
        outPressure = curr.pressure + (gp - curr.pressure) * pWeight;
      }

      out[i] = {
        x: curr.x + shiftX * scale,
        y: curr.y + shiftY * scale,
        pressure: outPressure,
        tiltX: curr.tiltX,
        tiltY: curr.tiltY,
        speed: curr.speed,
        pointerType: curr.pointerType,
        timeStamp: curr.timeStamp
      };
    }
    src = out;
  }
  return src;
}

export function buildRelaxedPoints(pts, smoothness, platform = null) {
  return buildGaussianSmoothedPoints(pts, smoothness, platform);
}

/**
 * Decide se ridisegnare l'intero tratto live sull'overlay oppure passare
 * in modo permanente (sticky per questo tratto) al rendering incrementale.
 */
export function shouldRedrawActiveStrokeOverlay(stroke, renderingConfig, dirtyPixels = 0) {
  if (!renderingConfig || !renderingConfig.redrawActiveStrokeOnOverlay) return false;
  if (!stroke || stroke._useIncrementalLive) return false;
  if (stroke.tool !== 'pen' && stroke.tool !== 'marker') return false;
  if (stroke.style && stroke.style !== 'solid') return false;
  const ptCount = stroke.points ? stroke.points.length : 0;
  if (ptCount < 2) return false;
  const maxPts = renderingConfig.redrawActiveMaxPoints || 1200;
  const maxPx = renderingConfig.redrawActiveMaxPixels || 0;
  if (ptCount > maxPts || (maxPx > 0 && dirtyPixels > maxPx)) {
    setNonEnumerable(stroke, '_useIncrementalLive', true);
    return false;
  }
  return true;
}


