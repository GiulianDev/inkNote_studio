/**
 * @module notebook/render/post-smoothing
 *
 * Algoritmi puri (zero DOM / zero store globale) di adattamento e smussamento curve post-tratto:
 *   - `'auto'`       ("Automatico (Ibrido)"): classificatore geometrico O(n) che applica il filtro
 *                                           morbido "Scrittura" a tratti brevi/articolati e il filtro
 *                                           interpolante "Disegno" ad archi/linee ampie e sinuose.
 *   - `'hybrid'`     ("Scrittura"):           filtro morbido e fedele: pulizia leggera tarata su velocità,
 *                                           rilevazione cuspidi (es. L, V, occhielli) e Cubiche di Bézier.
 *   - `'polynomial'` ("Disegno (Fluido)"):    interpolazione polinomiale ortogonale (Chebyshev deg 3..5)
 *                                           stile Illustrator per archi e linee da tavoletta grafica.
 *
 * A `smoothness <= 0.005` tutti gli algoritmi eseguono bypass puro 1:1 sui punti grezzi.
 */

import { setNonEnumerable, buildGaussianSmoothedPoints } from './stroke-geometry.js';

export const SMOOTHING_ALGORITHMS = Object.freeze(['auto', 'hybrid', 'polynomial']);
export const DEFAULT_SMOOTHING_ALGORITHM = 'auto';

export function normalizeSmoothingAlgorithm(algo) {
  if (algo === 'auto') return 'auto';
  if (algo === 'hybrid' || algo === 'writing' || algo === 'gaussian') return 'hybrid';
  if (algo === 'polynomial' || algo === 'drawing') return 'polynomial';
  return DEFAULT_SMOOTHING_ALGORITHM;
}

function _clamp(v, min, max) {
  return v < min ? min : (v > max ? max : v);
}

function _clamp01(v) {
  return _clamp(v, 0, 1);
}

/**
 * Calcola la lunghezza d'arco cumulativa di una sequenza di punti.
 */
function _computeCumArc(pts) {
  const n = pts.length;
  const arc = new Float64Array(n);
  arc[0] = 0;
  for (let i = 1; i < n; i++) {
    arc[i] = arc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return arc;
}

/**
 * Ricampiona l'attributo pressione/tilt/speed di `srcPts` sul parametro d'arco
 * normalizzato [0..1] per preservare esattamente l'espressività della penna anche quando
 * le coordinate XY vengono riparametrizzate da curve di Bézier o polinomi.
 */
function _sampleAttributesAtArc(srcPts, srcArc, outArcRatio, fallbackPt) {
  const n = srcPts.length;
  const total = srcArc[n - 1];
  if (total <= 1e-6 || n === 1) {
    return {
      pressure: fallbackPt.pressure,
      tiltX: fallbackPt.tiltX || 0,
      tiltY: fallbackPt.tiltY || 0,
      speed: fallbackPt.speed || 0,
      pointerType: fallbackPt.pointerType || 'pen'
    };
  }
  const targetS = _clamp01(outArcRatio) * total;
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (srcArc[mid] <= targetS) lo = mid;
    else hi = mid;
  }
  const span = srcArc[hi] - srcArc[lo];
  const u = span > 1e-6 ? _clamp01((targetS - srcArc[lo]) / span) : 0;
  const a = srcPts[lo];
  const b = srcPts[hi];
  return {
    pressure: (a.pressure != null && b.pressure != null)
      ? a.pressure + (b.pressure - a.pressure) * u
      : (a.pressure != null ? a.pressure : 0.5),
    tiltX: (a.tiltX || 0) + ((b.tiltX || 0) - (a.tiltX || 0)) * u,
    tiltY: (a.tiltY || 0) + ((b.tiltY || 0) - (a.tiltY || 0)) * u,
    speed: (a.speed || 0) + ((b.speed || 0) - (a.speed || 0)) * u,
    pointerType: a.pointerType || 'pen'
  };
}

/**
 * Densifica i segmenti radi (tipici dei tratti veloci a 60Hz) sfruttando anche `pt.speed`:
 * inserisce punti intermedi con raccordo Centripetal Catmull-Rom (senza creare corde piatte
 * su curve veloci) solo dove il passo supera la soglia adattiva alla velocità.
 */
function _densifySparseSegments(pts, maxStepPx = 9) {
  const n = pts.length;
  if (n < 2) return pts;

  let needsDensify = false;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    const segSpeed = ((pts[i - 1].speed || 0) + (pts[i].speed || 0)) * 0.5;
    const threshold = segSpeed > 1.8 ? Math.max(5.5, maxStepPx * 0.72) : maxStepPx;
    if (d > threshold) {
      needsDensify = true;
      break;
    }
  }
  if (!needsDensify) return pts;

  const out = [pts[0]];
  for (let i = 1; i < n; i++) {
    const p0 = pts[i >= 2 ? i - 2 : 0];
    const p1 = pts[i - 1];
    const p2 = pts[i];
    const p3 = pts[i + 1 < n ? i + 1 : n - 1];
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const d = Math.hypot(dx, dy);
    const segSpeed = ((p1.speed || 0) + (p2.speed || 0)) * 0.5;
    const threshold = segSpeed > 1.8 ? Math.max(5.5, maxStepPx * 0.72) : maxStepPx;

    if (d > threshold && d > 1e-4) {
      const steps = Math.min(8, Math.ceil(d / threshold));
      const l01 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const l23 = Math.hypot(p3.x - p2.x, p3.y - p2.y);
      const d12 = Math.sqrt(d);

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

      const maxMag = Math.max(0.5, d * 0.92);
      const m1Len = Math.hypot(m1x, m1y);
      if (m1Len > maxMag) { const sc = maxMag / m1Len; m1x *= sc; m1y *= sc; }
      const m2Len = Math.hypot(m2x, m2y);
      if (m2Len > maxMag) { const sc = maxMag / m2Len; m2x *= sc; m2y *= sc; }

      const hasTs = Number.isFinite(p1.timeStamp) && Number.isFinite(p2.timeStamp) && p1.timeStamp > 0 && p2.timeStamp > p1.timeStamp;

      for (let k = 1; k < steps; k++) {
        const t = k / steps;
        const t2 = t * t;
        const t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1;
        const h10 = t3 - 2 * t2 + t;
        const h01 = -2 * t3 + 3 * t2;
        const h11 = t3 - t2;
        out.push({
          x: h00 * p1.x + h10 * m1x + h01 * p2.x + h11 * m2x,
          y: h00 * p1.y + h10 * m1y + h01 * p2.y + h11 * m2y,
          pressure: (p1.pressure != null && p2.pressure != null) ? p1.pressure + (p2.pressure - p1.pressure) * t : (p1.pressure ?? 0.5),
          tiltX: (p1.tiltX || 0) + ((p2.tiltX || 0) - (p1.tiltX || 0)) * t,
          tiltY: (p1.tiltY || 0) + ((p2.tiltY || 0) - (p1.tiltY || 0)) * t,
          speed: (p1.speed || 0) + ((p2.speed || 0) - (p1.speed || 0)) * t,
          pointerType: p1.pointerType || 'pen',
          timeStamp: hasTs ? p1.timeStamp + (p2.timeStamp - p1.timeStamp) * t : p1.timeStamp
        });
      }
    }
    out.push(p2);
  }
  return out;
}

/**
 * Calcola la velocità media dei campioni validi nello stroke (unità logiche/ms).
 */
function _computeMeanSpeed(pts) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < pts.length; i++) {
    const sp = pts[i].speed;
    if (Number.isFinite(sp) && sp > 0) {
      sum += sp;
      count++;
    }
  }
  return count > 0 ? sum / count : null;
}

/**
 * Classificatore O(n) leggero (zero allocazioni extra, adatto a Surface Go 1) che distingue
 * tratti di scrittura ('writing': brevi, compatti o con cambi di direzione frequenti/cuspidi)
 * da tratti di disegno ('drawing': archi/linee ampie, scorrevoli e sinuose).
 */
export function classifyStrokeIntent(pts) {
  if (!Array.isArray(pts) || pts.length < 5) return 'writing';
  const n = pts.length;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let totalArc = 0;

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) {
      totalArc += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
    }
  }

  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (totalArc < 55 || diag < 72) return 'writing';

  let turnCount = 0;
  let sharpTurnCount = 0;
  let anchorIdx = 0;
  let prevUx = 0;
  let prevUy = 0;
  let hasDir = false;

  for (let i = 1; i < n; i++) {
    const dx = pts[i].x - pts[anchorIdx].x;
    const dy = pts[i].y - pts[anchorIdx].y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 6.0) continue;
    const ux = dx / segLen;
    const uy = dy / segLen;
    if (hasDir) {
      const dot = prevUx * ux + prevUy * uy;
      if (dot < 0.0) {
        sharpTurnCount++;
        turnCount++;
      } else if (dot < 0.65) {
        turnCount++;
      }
    }
    prevUx = ux;
    prevUy = uy;
    hasDir = true;
    anchorIdx = i;
  }

  if (sharpTurnCount >= 1) return 'writing';

  const turnsPer100Px = (turnCount * 100) / Math.max(totalArc, 1);
  if (turnsPer100Px >= 2.2) return 'writing';

  const tortuosity = totalArc / Math.max(diag, 1);
  if (tortuosity >= 2.25 && turnsPer100Px >= 1.5) return 'writing';

  return 'drawing';
}

/**
 * Individua gli indici di vertici/angoli netti (cuspidi come `L`, `V`, `M`) su span di corda fisico
 * minimo (>= minLegPx) così angoli intenzionali non vengono smussati né arrotondati.
 */
function _findCornerIndices(pts, arc, cornerCosThreshold, minLegPx = 6.0) {
  const n = pts.length;
  const corners = [];
  if (n < 5) return corners;
  let lastCornerArc = 0;
  for (let i = 2; i < n - 2; i++) {
    const arcI = arc[i];
    if (arcI - lastCornerArc < minLegPx || arc[n - 1] - arcI < minLegPx) continue;
    let b = i - 1;
    while (b > 0 && arcI - arc[b] < minLegPx) b--;
    let f = i + 1;
    while (f < n - 1 && arc[f] - arcI < minLegPx) f++;
    const vx1 = pts[i].x - pts[b].x;
    const vy1 = pts[i].y - pts[b].y;
    const vx2 = pts[f].x - pts[i].x;
    const vy2 = pts[f].y - pts[i].y;
    const l1 = Math.hypot(vx1, vy1);
    const l2 = Math.hypot(vx2, vy2);
    if (l1 < 3.0 || l2 < 3.0) continue;
    const cosA = (vx1 * vx2 + vy1 * vy2) / (l1 * l2);
    if (cosA < cornerCosThreshold) {
      // Affina il vertice locale nel piccolo intorno scegliendo l'angolo più acuto
      let bestIdx = i;
      let bestCos = cosA;
      const hi = Math.min(n - 3, i + 2);
      for (let k = i + 1; k <= hi; k++) {
        const ak = arc[k];
        let bk = k - 1;
        while (bk > 0 && ak - arc[bk] < minLegPx) bk--;
        let fk = k + 1;
        while (fk < n - 1 && arc[fk] - ak < minLegPx) fk++;
        const ux1 = pts[k].x - pts[bk].x;
        const uy1 = pts[k].y - pts[bk].y;
        const ux2 = pts[fk].x - pts[k].x;
        const uy2 = pts[fk].y - pts[k].y;
        const ul1 = Math.hypot(ux1, uy1);
        const ul2 = Math.hypot(ux2, uy2);
        if (ul1 >= 3 && ul2 >= 3) {
          const c = (ux1 * ux2 + uy1 * uy2) / (ul1 * ul2);
          if (c < bestCos) {
            bestCos = c;
            bestIdx = k;
          }
        }
      }
      corners.push(bestIdx);
      lastCornerArc = arc[bestIdx];
      i = bestIdx + 1;
    }
  }
  return corners;
}

// ============================================================
// 1. HYBRID ("Scrittura (Ibrido)"): Philip Schneider Cubic Bézier Curve Fitting
// ============================================================

function _evalBezier(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const a = mt2 * mt;
  const b = 3 * mt2 * t;
  const c = 3 * mt * t2;
  const d = t2 * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y
  };
}

function _evalBezierQ1(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  return {
    x: 3 * mt * mt * (p1.x - p0.x) + 6 * mt * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * mt * mt * (p1.y - p0.y) + 6 * mt * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y)
  };
}

function _evalBezierQ2(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  return {
    x: 6 * mt * (p2.x - 2 * p1.x + p0.x) + 6 * t * (p3.x - 2 * p2.x + p1.x),
    y: 6 * mt * (p2.y - 2 * p1.y + p0.y) + 6 * t * (p3.y - 2 * p2.y + p1.y)
  };
}

function _unitVec(dx, dy) {
  const len = Math.hypot(dx, dy);
  if (len <= 1e-8) return { x: 0, y: 0 };
  return { x: dx / len, y: dy / len };
}

function _computeLeftTangent(pts, idx) {
  const end = Math.min(pts.length - 1, idx + 3);
  for (let j = idx + 1; j <= end; j++) {
    const dx = pts[j].x - pts[idx].x;
    const dy = pts[j].y - pts[idx].y;
    if (Math.hypot(dx, dy) > 1.5 || j === end) {
      return _unitVec(dx, dy);
    }
  }
  return _unitVec(pts[idx + 1].x - pts[idx].x, pts[idx + 1].y - pts[idx].y);
}

function _computeRightTangent(pts, idx) {
  const start = Math.max(0, idx - 3);
  for (let j = idx - 1; j >= start; j--) {
    const dx = pts[j].x - pts[idx].x;
    const dy = pts[j].y - pts[idx].y;
    if (Math.hypot(dx, dy) > 1.5 || j === start) {
      return _unitVec(dx, dy);
    }
  }
  return _unitVec(pts[idx - 1].x - pts[idx].x, pts[idx - 1].y - pts[idx].y);
}

function _computeCenterTangent(pts, idx) {
  const v1x = pts[idx - 1].x - pts[idx].x;
  const v1y = pts[idx - 1].y - pts[idx].y;
  const v2x = pts[idx].x - pts[idx + 1].x;
  const v2y = pts[idx].y - pts[idx + 1].y;
  return _unitVec((v1x + v2x) * 0.5, (v1y + v2y) * 0.5);
}

function _chordLengthParameterize(pts, first, last) {
  const count = last - first + 1;
  const u = new Float64Array(count);
  u[0] = 0;
  for (let i = 1; i < count; i++) {
    const a = pts[first + i - 1];
    const b = pts[first + i];
    u[i] = u[i - 1] + Math.hypot(b.x - a.x, b.y - a.y);
  }
  const total = u[count - 1];
  if (total > 1e-8) {
    for (let i = 1; i < count; i++) u[i] /= total;
  } else {
    for (let i = 1; i < count; i++) u[i] = i / Math.max(1, count - 1);
  }
  return u;
}

function _generateBezier(pts, first, last, uPrime, tHat1, tHat2) {
  const p0 = pts[first];
  const p3 = pts[last];
  const nPts = last - first + 1;

  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;

  for (let i = 0; i < nPts; i++) {
    const u = uPrime[i];
    const mu = 1 - u;
    const b0 = mu * mu * mu;
    const b1 = 3 * mu * mu * u;
    const b2 = 3 * mu * u * u;
    const b3 = u * u * u;

    const a1x = tHat1.x * b1;
    const a1y = tHat1.y * b1;
    const a2x = tHat2.x * b2;
    const a2y = tHat2.y * b2;

    c00 += a1x * a1x + a1y * a1y;
    c01 += a1x * a2x + a1y * a2y;
    c11 += a2x * a2x + a2y * a2y;

    const bx = p0.x * b0 + p0.x * b1 + p3.x * b2 + p3.x * b3;
    const by = p0.y * b0 + p0.y * b1 + p3.y * b2 + p3.y * b3;
    const tmpX = pts[first + i].x - bx;
    const tmpY = pts[first + i].y - by;

    x0 += a1x * tmpX + a1y * tmpY;
    x1 += a2x * tmpX + a2y * tmpY;
  }

  const detC0C1 = c00 * c11 - c01 * c01;
  let alphaL = 0;
  let alphaR = 0;
  if (Math.abs(detC0C1) > 1e-9) {
    const detC0X = c00 * x1 - c01 * x0;
    const detXC1 = x0 * c11 - x1 * c01;
    alphaL = detXC1 / detC0C1;
    alphaR = detC0X / detC0C1;
  }

  const segLength = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  const epsilon = 1e-6 * Math.max(1, segLength);
  if (alphaL < epsilon || alphaR < epsilon || alphaL > segLength * 1.6 || alphaR > segLength * 1.6) {
    const dist = segLength / 3;
    return [
      p0,
      { x: p0.x + tHat1.x * dist, y: p0.y + tHat1.y * dist },
      { x: p3.x + tHat2.x * dist, y: p3.y + tHat2.y * dist },
      p3
    ];
  }

  return [
    p0,
    { x: p0.x + tHat1.x * alphaL, y: p0.y + tHat1.y * alphaL },
    { x: p3.x + tHat2.x * alphaR, y: p3.y + tHat2.y * alphaR },
    p3
  ];
}

function _reparameterize(pts, first, last, u, bez) {
  const nPts = last - first + 1;
  const uNext = new Float64Array(nPts);
  const p0 = bez[0];
  const p1 = bez[1];
  const p2 = bez[2];
  const p3 = bez[3];
  uNext[0] = 0;
  uNext[nPts - 1] = 1;
  for (let i = 1; i < nPts - 1; i++) {
    const pt = pts[first + i];
    const t = u[i];
    const q = _evalBezier(p0, p1, p2, p3, t);
    const q1 = _evalBezierQ1(p0, p1, p2, p3, t);
    const q2 = _evalBezierQ2(p0, p1, p2, p3, t);
    const dx = q.x - pt.x;
    const dy = q.y - pt.y;
    const num = dx * q1.x + dy * q1.y;
    const den = (q1.x * q1.x + q1.y * q1.y) + (dx * q2.x + dy * q2.y);
    let cand = Math.abs(den) > 1e-9 ? (t - num / den) : t;
    if (!Number.isFinite(cand)) cand = t;
    uNext[i] = _clamp(cand, uNext[i - 1], 1);
  }
  return uNext;
}

function _computeMaxError(pts, first, last, bez, u) {
  let maxDistSq = 0;
  let splitPoint = Math.floor((last + first) / 2);
  for (let i = first + 1; i < last; i++) {
    const q = _evalBezier(bez[0], bez[1], bez[2], bez[3], u[i - first]);
    const dx = q.x - pts[i].x;
    const dy = q.y - pts[i].y;
    const dSq = dx * dx + dy * dy;
    if (dSq >= maxDistSq) {
      maxDistSq = dSq;
      splitPoint = i;
    }
  }
  return { maxDistSq, splitPoint };
}

function _fitCubicRecursive(pts, first, last, tHat1, tHat2, errorSq, outCurves, depth = 0) {
  const nPts = last - first + 1;
  if (nPts === 2) {
    const dist = Math.hypot(pts[last].x - pts[first].x, pts[last].y - pts[first].y) / 3;
    outCurves.push([
      pts[first],
      { x: pts[first].x + tHat1.x * dist, y: pts[first].y + tHat1.y * dist },
      { x: pts[last].x + tHat2.x * dist, y: pts[last].y + tHat2.y * dist },
      pts[last]
    ]);
    return;
  }

  let u = _chordLengthParameterize(pts, first, last);
  let bezCurve = _generateBezier(pts, first, last, u, tHat1, tHat2);
  let { maxDistSq, splitPoint } = _computeMaxError(pts, first, last, bezCurve, u);

  if (maxDistSq <= errorSq || depth >= 14) {
    outCurves.push(bezCurve);
    return;
  }

  const iterationErrorSq = errorSq * 4.0;
  if (maxDistSq < iterationErrorSq) {
    for (let it = 0; it < 4; it++) {
      u = _reparameterize(pts, first, last, u, bezCurve);
      bezCurve = _generateBezier(pts, first, last, u, tHat1, tHat2);
      const errRes = _computeMaxError(pts, first, last, bezCurve, u);
      maxDistSq = errRes.maxDistSq;
      splitPoint = errRes.splitPoint;
      if (maxDistSq <= errorSq) {
        outCurves.push(bezCurve);
        return;
      }
    }
  }

  if (splitPoint <= first) splitPoint = first + 1;
  if (splitPoint >= last) splitPoint = last - 1;
  const tHatCenter = _computeCenterTangent(pts, splitPoint);
  _fitCubicRecursive(pts, first, splitPoint, tHat1, tHatCenter, errorSq, outCurves, depth + 1);
  _fitCubicRecursive(pts, splitPoint, last, { x: -tHatCenter.x, y: -tHatCenter.y }, tHat2, errorSq, outCurves, depth + 1);
}

/**
 * Campionamento adattivo di una sequenza di Cubiche di Bézier [p0,p1,p2,p3]
 * preservando pressione/tilt/speed tramite interpolazione su lunghezza d'arco dell'originale.
 */
function _sampleCubicBezierChains(origPts, origArc, curves) {
  const totalOrigArc = Math.max(1e-6, origArc[origPts.length - 1]);
  const out = [{
    x: origPts[0].x,
    y: origPts[0].y,
    pressure: origPts[0].pressure,
    tiltX: origPts[0].tiltX || 0,
    tiltY: origPts[0].tiltY || 0,
    speed: origPts[0].speed || 0,
    pointerType: origPts[0].pointerType || 'pen'
  }];

  let accCurveArc = 0;
  const curveLens = new Float64Array(curves.length);
  let totalCurveLen = 0;
  for (let c = 0; c < curves.length; c++) {
    const [p0, p1, p2, p3] = curves[c];
    const chord = Math.hypot(p3.x - p0.x, p3.y - p0.y);
    const poly = Math.hypot(p1.x - p0.x, p1.y - p0.y) +
      Math.hypot(p2.x - p1.x, p2.y - p1.y) +
      Math.hypot(p3.x - p2.x, p3.y - p2.y);
    const est = (chord + poly) * 0.5;
    curveLens[c] = est;
    totalCurveLen += est;
  }
  const safeTotal = Math.max(1e-6, totalCurveLen || totalOrigArc);

  for (let c = 0; c < curves.length; c++) {
    const [p0, p1, p2, p3] = curves[c];
    const estLen = curveLens[c];
    const flatDev = Math.hypot((p1.x - p0.x) - (p3.x - p0.x) / 3, (p1.y - p0.y) - (p3.y - p0.y) / 3) +
      Math.hypot((p2.x - p0.x) - (2 * (p3.x - p0.x)) / 3, (p2.y - p0.y) - (2 * (p3.y - p0.y)) / 3);
    const steps = estLen < 0.8
      ? 1
      : Math.max(2, Math.min(20, Math.ceil(estLen / 3.5 + flatDev * 0.35)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const q = _evalBezier(p0, p1, p2, p3, t);
      const ratio = _clamp01((accCurveArc + estLen * t) / safeTotal);
      const attr = _sampleAttributesAtArc(origPts, origArc, ratio, origPts[origPts.length - 1]);
      out.push({
        x: q.x,
        y: q.y,
        pressure: attr.pressure,
        tiltX: attr.tiltX,
        tiltY: attr.tiltY,
        speed: attr.speed,
        pointerType: attr.pointerType
      });
    }
    accCurveArc += estLen;
  }

  // Ancora esattamente l'ultimo punto originale
  const lastOrig = origPts[origPts.length - 1];
  const lastOut = out[out.length - 1];
  lastOut.x = lastOrig.x;
  lastOut.y = lastOrig.y;
  lastOut.pressure = lastOrig.pressure;
  lastOut.tiltX = lastOrig.tiltX || 0;
  lastOut.tiltY = lastOrig.tiltY || 0;
  lastOut.speed = lastOrig.speed || 0;
  return out;
}

export function fitHybridGoodNotesStroke(pts, smoothness, platform = null, captureScale = 1.0) {
  if (!Array.isArray(pts) || pts.length < 4) return pts;
  const s = _clamp01(smoothness == null ? 0.5 : smoothness);
  if (s <= 0.005) return pts;

  const workPts = _densifySparseSegments(pts, 9);
  const origArc = _computeCumArc(pts);
  const scaleComp = _clamp(1 / Math.sqrt(Math.max(0.35, captureScale || 1.0)), 0.85, 1.35);

  // Calibrazione adattiva alla velocità: tratti lenti (più soggetti a tremolio) ricevono
  // una lieve pulizia preliminare maggiore; tratti veloci restano reattivi e fedeli.
  const meanSpeed = _computeMeanSpeed(pts);
  const speedAdj = meanSpeed == null ? 0 : (meanSpeed < 1.1 ? 0.055 : (meanSpeed > 3.0 ? -0.04 : 0));

  // Fase 1: pulizia morbida continua (senza scaglioni) prima del fitting Schneider
  const preSmoothLevel = _clamp((0.05 + s * 0.28 + speedAdj) * scaleComp, 0.04, 0.36);
  const prePts = buildGaussianSmoothedPoints(workPts, preSmoothLevel, platform);
  const preArc = _computeCumArc(prePts);

  // Fase 2: rilevazione continua di vertici/occhielli stretti (minLegPx = 5px per proteggere lettere minute)
  const cornerCos = 0.22 - s * 0.34;
  const corners = _findCornerIndices(prePts, preArc, cornerCos, 5.0);
  const boundaries = [0, ...corners, prePts.length - 1];

  // Tolleranza di fitting contenuta per non deformare occhielli e caratteri anche ad alti valori dello slider
  const maxErrorPx = (0.28 + Math.pow(s, 1.25) * 1.65) * scaleComp;
  const errorSq = maxErrorPx * maxErrorPx;

  const allCurves = [];
  for (let b = 0; b < boundaries.length - 1; b++) {
    const startIdx = boundaries[b];
    const endIdx = boundaries[b + 1];
    if (endIdx <= startIdx) continue;
    const tHat1 = _computeLeftTangent(prePts, startIdx);
    const tHat2 = _computeRightTangent(prePts, endIdx);
    _fitCubicRecursive(prePts, startIdx, endIdx, tHat1, tHat2, errorSq, allCurves, 0);
  }

  if (allCurves.length === 0) return prePts;
  return _sampleCubicBezierChains(pts, origArc, allCurves);
}

// ============================================================
// 2. GAUSSIAN ("Tratto naturale"): Convoluzione spazio-temporale bidirezionale
// ============================================================

export function fitNaturalOneNoteStroke(pts, smoothness, platform = null, captureScale = 1.0) {
  if (!Array.isArray(pts) || pts.length < 4) return pts;
  const s = _clamp01(smoothness == null ? 0.5 : smoothness);
  if (s <= 0.005) return pts;

  // Se il tratto è stato scritto in zoom-out (< 1x), aumenta leggermente la forza del filtro
  // per correggere il micro-tremolio nascosto che altrimenti si noterebbe facendo zoom-in.
  const scaleComp = _clamp(1 + Math.max(0, 1.0 - (captureScale || 1.0)) * 0.25, 1.0, 1.18);
  const effectiveSmooth = _clamp01(s * scaleComp);
  const dense = _densifySparseSegments(pts, 11);
  return buildGaussianSmoothedPoints(dense, effectiveSmooth, platform);
}

// ============================================================
// 3. POLYNOMIAL ("Polinomio fluido"): Chebyshev Orthogonal Least-Squares
// ============================================================

function _chebyshevValues(deg, t) {
  const out = new Float64Array(deg + 1);
  out[0] = 1;
  if (deg >= 1) out[1] = t;
  for (let k = 2; k <= deg; k++) {
    out[k] = 2 * t * out[k - 1] - out[k - 2];
  }
  return out;
}

/**
 * Risolve un sistema lineare denso Ax = b (dim <= 8) via eliminazione gaussiana con pivoting parziale.
 */
function _solveLinear(A, b, dim) {
  const M = A.map((row, idx) => [...row, b[idx]]);
  for (let col = 0; col < dim; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < dim; r++) {
      const val = Math.abs(M[r][col]);
      if (val > pivotAbs) {
        pivotAbs = val;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const diag = M[col][col];
    for (let r = col + 1; r < dim; r++) {
      const f = M[r][col] / diag;
      if (f === 0) continue;
      for (let c = col; c <= dim; c++) {
        M[r][c] -= f * M[col][c];
      }
    }
  }
  const x = new Float64Array(dim);
  for (let i = dim - 1; i >= 0; i--) {
    let sum = M[i][dim];
    for (let c = i + 1; c < dim; c++) {
      sum -= M[i][c] * x[c];
    }
    x[i] = sum / M[i][i];
  }
  return x;
}

/**
 * Approssima un intervallo [first..last] con un polinomio parametrico di Chebyshev
 * `(x(t), y(t))`, `t ∈ [-1, 1]`, con estremi esattamente ancorati (`p(−1)=pts[first], p(+1)=pts[last]`).
 * Modella: P(t) = P_chord(t) + (1 - t^2) * Σ_{k=0..m} c_k T_k(t).
 */
function _fitChebyshevSpan(pts, arc, first, last, deg) {
  const n = last - first + 1;
  const m = Math.max(0, Math.min(deg - 2, n - 3));
  const pStart = pts[first];
  const pEnd = pts[last];
  if (n <= 3 || m < 0) {
    return { pStart, pEnd, cx: new Float64Array(0), cy: new Float64Array(0), maxErr: 0, splitIdx: first + 1 };
  }

  const a0 = arc[first];
  const total = Math.max(1e-6, arc[last] - a0);
  const ts = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    ts[i] = 2 * ((arc[first + i] - a0) / total) - 1;
  }

  const dim = m + 1;
  const ata = Array.from({ length: dim }, () => new Float64Array(dim));
  const rhsX = new Float64Array(dim);
  const rhsY = new Float64Array(dim);

  for (let i = 1; i < n - 1; i++) {
    const t = ts[i];
    const bubble = 1 - t * t;
    if (Math.abs(bubble) < 1e-6) continue;
    const cheb = _chebyshevValues(m, t);
    const u = (t + 1) * 0.5;
    const baseX = pStart.x + (pEnd.x - pStart.x) * u;
    const baseY = pStart.y + (pEnd.y - pStart.y) * u;
    const rx = pts[first + i].x - baseX;
    const ry = pts[first + i].y - baseY;

    for (let r = 0; r < dim; r++) {
      const br = bubble * cheb[r];
      rhsX[r] += br * rx;
      rhsY[r] += br * ry;
      for (let c = r; c < dim; c++) {
        ata[r][c] += br * bubble * cheb[c];
      }
    }
  }
  for (let r = 0; r < dim; r++) {
    ata[r][r] += 1e-6;
    for (let c = 0; c < r; c++) ata[r][c] = ata[c][r];
  }

  const cx = _solveLinear(ata, rhsX, dim);
  const cy = _solveLinear(ata, rhsY, dim);
  if (!cx || !cy) {
    return { pStart, pEnd, cx: new Float64Array(0), cy: new Float64Array(0), maxErr: Infinity, splitIdx: (first + last) >> 1 };
  }

  let maxErr = 0;
  let splitIdx = (first + last) >> 1;
  for (let i = 1; i < n - 1; i++) {
    const t = ts[i];
    const bubble = 1 - t * t;
    const cheb = _chebyshevValues(m, t);
    let dxPoly = 0;
    let dyPoly = 0;
    for (let k = 0; k < dim; k++) {
      dxPoly += cx[k] * cheb[k];
      dyPoly += cy[k] * cheb[k];
    }
    const u = (t + 1) * 0.5;
    const qx = pStart.x + (pEnd.x - pStart.x) * u + bubble * dxPoly;
    const qy = pStart.y + (pEnd.y - pStart.y) * u + bubble * dyPoly;
    const err = Math.hypot(qx - pts[first + i].x, qy - pts[first + i].y);
    if (err >= maxErr) {
      maxErr = err;
      splitIdx = first + i;
    }
  }

  return { pStart, pEnd, cx, cy, maxErr, splitIdx };
}

function _fitPolyRecursive(pts, arc, first, last, deg, maxErrThreshold, outSpans, depth = 0) {
  const spanLen = arc[last] - arc[first];
  if (last - first <= 3 || depth >= 10) {
    outSpans.push({ pStart: pts[first], pEnd: pts[last], cx: new Float64Array(0), cy: new Float64Array(0), arcLen: spanLen, deg: 1 });
    return;
  }
  const fit = _fitChebyshevSpan(pts, arc, first, last, deg);
  if (fit.maxErr <= maxErrThreshold || last - first <= 5) {
    outSpans.push({ ...fit, arcLen: spanLen });
    return;
  }
  let mid = fit.splitIdx;
  if (mid <= first + 1) mid = first + 2;
  if (mid >= last - 1) mid = last - 2;
  _fitPolyRecursive(pts, arc, first, mid, deg, maxErrThreshold, outSpans, depth + 1);
  _fitPolyRecursive(pts, arc, mid, last, deg, maxErrThreshold, outSpans, depth + 1);
}

export function fitPolynomialStroke(pts, smoothness, captureScale = 1.0, platform = null) {
  if (!Array.isArray(pts) || pts.length < 4) return pts;
  const s = _clamp01(smoothness == null ? 0.5 : smoothness);
  if (s <= 0.005) return pts;

  const densePts = _densifySparseSegments(pts, 10);
  const scaleComp = _clamp(1 / Math.sqrt(Math.max(0.35, captureScale || 1.0)), 0.85, 1.35);

  // Leggera pulizia preliminare tarata su velocità per evitare che il tremolio lento
  // sbilanci i bordi dei polinomi ampi stile tavoletta grafica / Illustrator.
  const meanSpeed = _computeMeanSpeed(pts);
  const speedAdj = (meanSpeed != null && meanSpeed < 1.1) ? 0.05 : 0;
  const preSmooth = _clamp((0.04 + s * 0.22 + speedAdj) * scaleComp, 0.03, 0.28);
  const workPts = buildGaussianSmoothedPoints(densePts, preSmooth, platform);
  const arc = _computeCumArc(workPts);

  // Curva continua 0..100 senza scaglioni artificiali: curve e tratti da disegno diventano
  // archi polinomiali lisci stile vettoriale con split ricorsivo di sicurezza sugli spigoli/loop.
  const deg = s < 0.35 ? 5 : (s < 0.70 ? 4 : 3);
  const maxErrThreshold = (1.5 + Math.pow(s, 1.2) * 7.5) * scaleComp;

  const cornerCos = 0.12 - s * 0.46;
  const corners = _findCornerIndices(workPts, arc, cornerCos, 7.0);
  const boundaries = [0, ...corners, workPts.length - 1];

  const spans = [];
  for (let b = 0; b < boundaries.length - 1; b++) {
    const startIdx = boundaries[b];
    const endIdx = boundaries[b + 1];
    if (endIdx <= startIdx) continue;
    _fitPolyRecursive(workPts, arc, startIdx, endIdx, deg, maxErrThreshold, spans, 0);
  }

  if (spans.length === 0) return pts;

  const origArc = _computeCumArc(pts);
  const totalOrigArc = Math.max(1e-6, origArc[pts.length - 1]);
  const out = [{
    x: pts[0].x,
    y: pts[0].y,
    pressure: pts[0].pressure,
    tiltX: pts[0].tiltX || 0,
    tiltY: pts[0].tiltY || 0,
    speed: pts[0].speed || 0,
    pointerType: pts[0].pointerType || 'pen'
  }];

  let accArc = 0;
  for (let sIdx = 0; sIdx < spans.length; sIdx++) {
    const sp = spans[sIdx];
    const spanLen = Math.max(0, sp.arcLen || 0);
    const steps = spanLen < 1.0 ? 1 : Math.max(3, Math.min(36, Math.ceil(spanLen / 3.5)));
    const dim = sp.cx ? sp.cx.length : 0;

    for (let k = 1; k <= steps; k++) {
      const u = k / steps;
      const t = 2 * u - 1;
      const bubble = 1 - t * t;
      let qx = sp.pStart.x + (sp.pEnd.x - sp.pStart.x) * u;
      let qy = sp.pStart.y + (sp.pEnd.y - sp.pStart.y) * u;
      if (dim > 0 && Math.abs(bubble) > 1e-8) {
        const cheb = _chebyshevValues(dim - 1, t);
        let dxP = 0;
        let dyP = 0;
        for (let c = 0; c < dim; c++) {
          dxP += sp.cx[c] * cheb[c];
          dyP += sp.cy[c] * cheb[c];
        }
        qx += bubble * dxP;
        qy += bubble * dyP;
      }

      const ratio = _clamp01((accArc + spanLen * u) / totalOrigArc);
      const attr = _sampleAttributesAtArc(pts, origArc, ratio, pts[pts.length - 1]);
      out.push({
        x: qx,
        y: qy,
        pressure: attr.pressure,
        tiltX: attr.tiltX,
        tiltY: attr.tiltY,
        speed: attr.speed,
        pointerType: attr.pointerType
      });
    }
    accArc += spanLen;
  }

  const lastOrig = pts[pts.length - 1];
  const lastOut = out[out.length - 1];
  lastOut.x = lastOrig.x;
  lastOut.y = lastOrig.y;
  lastOut.pressure = lastOrig.pressure;
  lastOut.tiltX = lastOrig.tiltX || 0;
  lastOut.tiltY = lastOrig.tiltY || 0;
  lastOut.speed = lastOrig.speed || 0;
  return out;
}

// ============================================================
// ENTRY POINT + NON-ENUMERABLE CACHE (`_postSmoothCache`)
// ============================================================

export function computePostSmoothedPoints(pts, {
  smoothness = 0.5,
  algorithm = DEFAULT_SMOOTHING_ALGORITHM,
  platform = null,
  captureScale = 1.0
} = {}) {
  if (!Array.isArray(pts) || pts.length < 4) return pts;
  const s = _clamp01(smoothness == null ? 0.5 : smoothness);
  if (s <= 0.005) return pts;

  const algo = normalizeSmoothingAlgorithm(algorithm);
  if (algo === 'auto') {
    const intent = classifyStrokeIntent(pts);
    if (intent === 'drawing') {
      return fitPolynomialStroke(pts, s, captureScale, platform);
    }
    return fitHybridGoodNotesStroke(pts, s, platform, captureScale);
  }
  if (algo === 'polynomial') {
    return fitPolynomialStroke(pts, s, captureScale, platform);
  }
  return fitHybridGoodNotesStroke(pts, s, platform, captureScale);
}

/**
 * Restituisce i punti smussati di uno stroke usando la cache non-enumerabile `_postSmoothCache`.
 * Rigenera automaticamente se lunghezza punti, algoritmo, smoothness o piattaforma cambiano.
 */
export function getPostSmoothedStrokePoints(
  stroke,
  smoothness = 0.5,
  platformFamily = null,
  defaultAlgorithm = DEFAULT_SMOOTHING_ALGORITHM
) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length < 4) return pts;
  const s = _clamp01(smoothness == null ? 0.5 : smoothness);
  if (s <= 0.005) return pts;

  const algo = normalizeSmoothingAlgorithm(stroke?.smoothingAlgorithm || defaultAlgorithm);
  const captureScale = (stroke && Number.isFinite(stroke.captureScale) && stroke.captureScale > 0)
    ? stroke.captureScale
    : 1.0;
  const platKey = platformFamily || 'desktop';
  const cacheKey = `${pts.length}|${Math.round(s * 100)}|${algo}|${platKey}|${Math.round(captureScale * 100)}`;

  const existing = stroke._postSmoothCache;
  if (existing && existing.key === cacheKey && Array.isArray(existing.points)) {
    return existing.points;
  }

  const smoothed = computePostSmoothedPoints(pts, {
    smoothness: s,
    algorithm: algo,
    platform: platKey,
    captureScale
  });

  setNonEnumerable(stroke, '_postSmoothCache', {
    key: cacheKey,
    points: smoothed
  });
  return smoothed;
}
