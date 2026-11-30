/**
 * @module features/tools/math-greek-recognition
 *
 * Logica geometrica pura (zero DOM/state) per riconoscimento di:
 *   1. Simboli matematici: `( )`, `[ ]`, `{ }`, `∑` (e `=> / ⇒` in arrow-recognition.js)
 *   2. Lettere greche: `α β γ δ ε ζ θ λ μ π σ φ ψ ω Δ Σ Ω`
 *      (1 tratto + varianti naturali a 2/3 tratti per `θ`, `φ`, `ψ`, `π`, `λ`).
 */

import { distSqPointToSegment } from './arrow-recognition.js';

const TEMPLATE_SAMPLES = 48;

// ------------------------------------------------------------
// Helpers geometrici base
// ------------------------------------------------------------

export function buildCornerPolyline(vertices, step = 6) {
  if (!Array.isArray(vertices) || vertices.length === 0) return [];
  const out = [];
  for (let i = 0; i < vertices.length - 1; i++) {
    const a = vertices[i];
    const b = vertices[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    out.push({ x: a.x, y: a.y, pressure: 0.5 });
    if (len > 5) {
      const guardT = Math.min(0.15, 2 / len);
      const midSteps = Math.max(1, Math.floor((len - 4) / step));
      out.push({ x: a.x + dx * guardT, y: a.y + dy * guardT, pressure: 0.5 });
      for (let k = 1; k < midSteps; k++) {
        const t = guardT + (1 - 2 * guardT) * (k / midSteps);
        out.push({ x: a.x + dx * t, y: a.y + dy * t, pressure: 0.5 });
      }
      out.push({ x: a.x + dx * (1 - guardT), y: a.y + dy * (1 - guardT), pressure: 0.5 });
    }
  }
  const last = vertices[vertices.length - 1];
  out.push({ x: last.x, y: last.y, pressure: 0.5 });
  return out;
}

export function computeMetrics(pts) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let pathLen = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) pathLen += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  return {
    minX,
    maxX,
    minY,
    maxY,
    w,
    h,
    cx: minX + w * 0.5,
    cy: minY + h * 0.5,
    diag: Math.hypot(w, h),
    pathLen
  };
}

export function resamplePath(pts, n = TEMPLATE_SAMPLES) {
  if (!Array.isArray(pts) || pts.length === 0) return [];
  if (pts.length === 1 || n <= 1) return [{ x: pts[0].x, y: pts[0].y, pressure: 0.5 }];

  const cum = [0];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    cum.push(total);
  }
  if (total < 1e-6) {
    return Array.from({ length: n }, () => ({ x: pts[0].x, y: pts[0].y, pressure: 0.5 }));
  }

  const out = [{ x: pts[0].x, y: pts[0].y, pressure: 0.5 }];
  let seg = 1;
  for (let k = 1; k < n - 1; k++) {
    const target = (k / (n - 1)) * total;
    while (seg < cum.length - 1 && cum[seg] < target) seg++;
    const prev = cum[seg - 1];
    const next = cum[seg];
    const span = Math.max(1e-6, next - prev);
    const t = Math.max(0, Math.min(1, (target - prev) / span));
    out.push({
      x: pts[seg - 1].x + (pts[seg].x - pts[seg - 1].x) * t,
      y: pts[seg - 1].y + (pts[seg].y - pts[seg - 1].y) * t,
      pressure: 0.5
    });
  }
  const last = pts[pts.length - 1];
  out.push({ x: last.x, y: last.y, pressure: 0.5 });
  return out;
}

function normalizeUnitBox(pts, n = TEMPLATE_SAMPLES) {
  const res = resamplePath(pts, n);
  const m = computeMetrics(res);
  const w = Math.max(1e-6, m.w);
  const h = Math.max(1e-6, m.h);
  return res.map(p => ({
    x: (p.x - m.minX) / w,
    y: (p.y - m.minY) / h
  }));
}

function normalizedRmsDistance(aNorm, bNorm) {
  const n = Math.min(aNorm.length, bNorm.length);
  if (n === 0) return Infinity;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const dx = aNorm[i].x - bNorm[i].x;
    const dy = aNorm[i].y - bNorm[i].y;
    sumSq += dx * dx + dy * dy;
  }
  return Math.sqrt(sumSq / n);
}

function _directedRmsToPolyline(ptsA, ptsB, stride = 2) {
  let sumSq = 0;
  let count = 0;
  const nb = ptsB.length;
  for (let i = 0; i < ptsA.length; i += stride) {
    const p = ptsA[i];
    let minD2 = Infinity;
    for (let j = 0; j < nb - 1; j++) {
      const d2 = distSqPointToSegment(p.x, p.y, ptsB[j].x, ptsB[j].y, ptsB[j + 1].x, ptsB[j + 1].y);
      if (d2 < minD2) minD2 = d2;
    }
    sumSq += minD2;
    count++;
  }
  return count > 0 ? Math.sqrt(sumSq / count) : Infinity;
}

function chamferBoxDistance(aNorm, bNorm) {
  if (!aNorm.length || !bNorm.length) return Infinity;
  const dAB = _directedRmsToPolyline(aNorm, bNorm, 2);
  const dBA = _directedRmsToPolyline(bNorm, aNorm, 2);
  return (dAB + dBA) * 0.5;
}

const CLOUD_SAMPLES = 28;

function normalizeAspectCloud(pts, n = CLOUD_SAMPLES) {
  const res = resamplePath(pts, n);
  const m = computeMetrics(res);
  const span = Math.max(1e-6, m.w, m.h);
  return res.map(p => ({
    x: (p.x - m.cx) / span,
    y: (p.y - m.cy) / span
  }));
}

function symPointCloudDistance(cloudA, cloudB) {
  const na = cloudA.length;
  const nb = cloudB.length;
  if (!na || !nb) return Infinity;
  let sumA = 0;
  for (let i = 0; i < na; i++) {
    const a = cloudA[i];
    let minD2 = Infinity;
    for (let j = 0; j < nb; j++) {
      const dx = a.x - cloudB[j].x;
      const dy = a.y - cloudB[j].y;
      const d2 = dx * dx + dy * dy;
      if (d2 < minD2) minD2 = d2;
    }
    sumA += minD2;
  }
  let sumB = 0;
  for (let j = 0; j < nb; j++) {
    const b = cloudB[j];
    let minD2 = Infinity;
    for (let i = 0; i < na; i++) {
      const dx = b.x - cloudA[i].x;
      const dy = b.y - cloudA[i].y;
      const d2 = dx * dx + dy * dy;
      if (d2 < minD2) minD2 = d2;
    }
    sumB += minD2;
  }
  return (Math.sqrt(sumA / na) + Math.sqrt(sumB / nb)) * 0.5;
}

function evalUnitCurve(unitPts, x0, y0, w, h) {
  return unitPts.map(p => ({
    x: x0 + p.x * w,
    y: y0 + p.y * h,
    pressure: 0.5
  }));
}

function segmentsIntersect(a, b, c, d) {
  const ccw = (p1, p2, p3) => (p3.y - p1.y) * (p2.x - p1.x) > (p2.y - p1.y) * (p3.x - p1.x);
  return (ccw(a, c, d) !== ccw(b, c, d)) && (ccw(a, b, c) !== ccw(a, b, d));
}

function hasSelfIntersection(resPts) {
  const n = resPts.length;
  if (n < 8) return false;
  for (let i = 0; i < n - 4; i++) {
    for (let j = i + 3; j < n - 1; j++) {
      if (i === 0 && j >= n - 2) continue;
      if (segmentsIntersect(resPts[i], resPts[i + 1], resPts[j], resPts[j + 1])) {
        return true;
      }
    }
  }
  return false;
}

function hasNearSelfTouch(normPts, minIdxGap = 10, maxDist = 0.14) {
  const n = normPts.length;
  const maxD2 = maxDist * maxDist;
  for (let i = 2; i < n - minIdxGap - 2; i++) {
    const a = normPts[i];
    for (let j = i + minIdxGap; j < n - 2; j++) {
      const b = normPts[j];
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      if (dx * dx + dy * dy <= maxD2) return true;
    }
  }
  return false;
}

function sampleCubicBezier(p0, p1, p2, p3, count) {
  const out = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const mt = 1 - t;
    out.push({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y
    });
  }
  return out;
}

function sampleEllipse(cx, cy, rx, ry, steps = 40, startAngle = 0, endAngle = Math.PI * 2) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const a = startAngle + (endAngle - startAngle) * (i / steps);
    out.push({
      x: cx + Math.cos(a) * rx,
      y: cy + Math.sin(a) * ry,
      pressure: 0.5
    });
  }
  return out;
}

// ------------------------------------------------------------
// Generatori canonici (coordinate normalizzate [0..1] x [0..1])
// ------------------------------------------------------------

function buildRoundParenUnit(side) {
  const pts = [];
  const steps = 36;
  const xEnd = side === '(' ? 1.0 : 0.0;
  const xMid = side === '(' ? 0.0 : 1.0;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const s = Math.sin(Math.PI * t);
    pts.push({
      x: xEnd + (xMid - xEnd) * s,
      y: t
    });
  }
  return pts;
}

function buildRoundParenRenderUnit(side) {
  // Parentesi tonda tipografica più snella e meno panciuta rispetto a sin(πt)
  const pts = [];
  const steps = 36;
  const xEnd = side === '(' ? 1.0 : 0.0;
  const xMid = side === '(' ? 0.0 : 1.0;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const s = Math.pow(Math.sin(Math.PI * t), 0.72);
    pts.push({
      x: xEnd + (xMid - xEnd) * s,
      y: t
    });
  }
  return pts;
}

function buildCurlyBraceUnit(side) {
  // `{` stile Word / LaTeX (\left\{): terminali eleganti, steli verticali snelli, cuspide centrale netta
  const isLeft = side === '{';
  const xOpen = isLeft ? 1.0 : 0.0;
  const xStem = isLeft ? 0.48 : 0.52;
  const xCusp = isLeft ? 0.0 : 1.0;

  const upperCurl = sampleCubicBezier(
    { x: xOpen, y: 0.0 },
    { x: xOpen + (xStem - xOpen) * 0.68, y: 0.0 },
    { x: xStem, y: 0.04 },
    { x: xStem, y: 0.14 },
    10
  );
  const upperStem = [];
  for (let i = 1; i <= 5; i++) {
    upperStem.push({ x: xStem, y: 0.14 + (0.37 - 0.14) * (i / 5) });
  }
  // Passo finale ampio attorno a t=1.0 per mantenere la cuspide netta anche dopo lo smoothing gaussiano
  const upperBeakRaw = sampleCubicBezier(
    { x: xStem, y: 0.37 },
    { x: xStem, y: 0.45 },
    { x: xStem + (xCusp - xStem) * 0.54, y: 0.492 },
    { x: xCusp, y: 0.5 },
    8
  );
  const upperBeak = [upperBeakRaw[2], upperBeakRaw[4], upperBeakRaw[6], upperBeakRaw[8]];

  const lowerBeakRaw = sampleCubicBezier(
    { x: xCusp, y: 0.5 },
    { x: xStem + (xCusp - xStem) * 0.54, y: 0.508 },
    { x: xStem, y: 0.55 },
    { x: xStem, y: 0.63 },
    8
  );
  const lowerBeak = [lowerBeakRaw[2], lowerBeakRaw[4], lowerBeakRaw[6], lowerBeakRaw[8]];

  const lowerStem = [];
  for (let i = 1; i <= 5; i++) {
    lowerStem.push({ x: xStem, y: 0.63 + (0.86 - 0.63) * (i / 5) });
  }
  const lowerCurl = sampleCubicBezier(
    { x: xStem, y: 0.86 },
    { x: xStem, y: 0.96 },
    { x: xOpen + (xStem - xOpen) * 0.68, y: 1.0 },
    { x: xOpen, y: 1.0 },
    10
  ).slice(1);

  return [
    ...upperCurl,
    ...upperStem,
    ...upperBeak,
    ...lowerBeak,
    ...lowerStem,
    ...lowerCurl
  ];
}

function buildSquareBracketUnit(side) {
  const xOpen = side === '[' ? 1.0 : 0.0;
  const xSpine = side === '[' ? 0.0 : 1.0;
  return [
    { x: xOpen, y: 0.0 },
    { x: xSpine, y: 0.0 },
    { x: xSpine, y: 1.0 },
    { x: xOpen, y: 1.0 }
  ];
}

function buildAlphaUnit() {
  // α: parte alto-destra, scende girando a sinistra, torna in basso a destra
  const pts = [];
  const p1 = sampleCubicBezier(
    { x: 0.94, y: 0.16 },
    { x: 0.72, y: 0.55 },
    { x: 0.46, y: 0.98 },
    { x: 0.18, y: 0.96 },
    16
  );
  const p2 = sampleCubicBezier(
    { x: 0.18, y: 0.96 },
    { x: -0.02, y: 0.92 },
    { x: -0.02, y: 0.12 },
    { x: 0.24, y: 0.04 },
    16
  );
  const p3 = sampleCubicBezier(
    { x: 0.24, y: 0.04 },
    { x: 0.52, y: -0.04 },
    { x: 0.72, y: 0.88 },
    { x: 0.96, y: 0.94 },
    16
  );
  pts.push(...p1, ...p2.slice(1), ...p3.slice(1));
  return normalizeUnitBox(pts, TEMPLATE_SAMPLES);
}

function buildBetaUnit() {
  // β: asta su da basso-sinistra + doppio occhiello a destra
  const s1 = [
    { x: 0.08, y: 0.98 },
    { x: 0.20, y: 0.22 }
  ];
  const s2 = sampleCubicBezier(
    { x: 0.20, y: 0.22 },
    { x: 0.24, y: 0.02 },
    { x: 0.86, y: 0.00 },
    { x: 0.82, y: 0.24 },
    14
  );
  const s3 = sampleCubicBezier(
    { x: 0.82, y: 0.24 },
    { x: 0.78, y: 0.40 },
    { x: 0.38, y: 0.43 },
    { x: 0.34, y: 0.44 },
    10
  );
  const s4 = sampleCubicBezier(
    { x: 0.34, y: 0.44 },
    { x: 0.96, y: 0.46 },
    { x: 0.96, y: 0.86 },
    { x: 0.18, y: 0.78 },
    16
  );
  return normalizeUnitBox([...s1, ...s2.slice(1), ...s3.slice(1), ...s4.slice(1)], TEMPLATE_SAMPLES);
}

function buildGammaUnit() {
  // γ: alto-sinistra -> occhiello stretto in basso -> esce alto-destra
  const c1 = sampleCubicBezier(
    { x: 0.04, y: 0.14 },
    { x: 0.26, y: -0.04 },
    { x: 0.58, y: 0.56 },
    { x: 0.48, y: 0.96 },
    18
  );
  const c2 = sampleCubicBezier(
    { x: 0.48, y: 0.96 },
    { x: 0.40, y: 1.04 },
    { x: 0.36, y: 0.66 },
    { x: 0.96, y: 0.04 },
    20
  );
  return normalizeUnitBox([...c1, ...c2.slice(1)], TEMPLATE_SAMPLES);
}

function buildDeltaLowerUnit() {
  // δ: occhiello inferiore antiorario che risale ad S con uncino in alto a destra
  const c1 = sampleCubicBezier(
    { x: 0.74, y: 0.48 },
    { x: 0.22, y: 0.34 },
    { x: 0.02, y: 0.88 },
    { x: 0.48, y: 0.98 },
    18
  );
  const c2 = sampleCubicBezier(
    { x: 0.48, y: 0.98 },
    { x: 0.94, y: 0.98 },
    { x: 0.88, y: 0.48 },
    { x: 0.34, y: 0.22 },
    18
  );
  const c3 = sampleCubicBezier(
    { x: 0.34, y: 0.22 },
    { x: 0.18, y: 0.06 },
    { x: 0.48, y: -0.04 },
    { x: 0.82, y: 0.08 },
    12
  );
  return normalizeUnitBox([...c1, ...c2.slice(1), ...c3.slice(1)], TEMPLATE_SAMPLES);
}

function buildEpsilonUnit() {
  // ε: doppio arco aperto a destra
  const top = sampleCubicBezier(
    { x: 0.92, y: 0.08 },
    { x: 0.26, y: -0.04 },
    { x: 0.02, y: 0.40 },
    { x: 0.62, y: 0.48 },
    18
  );
  const bot = sampleCubicBezier(
    { x: 0.62, y: 0.48 },
    { x: -0.02, y: 0.56 },
    { x: 0.18, y: 1.02 },
    { x: 0.96, y: 0.90 },
    18
  );
  return normalizeUnitBox([...top, ...bot.slice(1)], TEMPLATE_SAMPLES);
}

function buildZetaUnit() {
  // ζ: ricciolo superiore + curva diagonale + ansa inferiore con coda
  const top = sampleCubicBezier(
    { x: 0.24, y: 0.04 },
    { x: 0.44, y: 0.18 },
    { x: 0.86, y: 0.02 },
    { x: 0.88, y: 0.08 },
    14
  );
  const mid = sampleCubicBezier(
    { x: 0.88, y: 0.08 },
    { x: 0.36, y: 0.34 },
    { x: 0.02, y: 0.64 },
    { x: 0.42, y: 0.78 },
    18
  );
  const tail = sampleCubicBezier(
    { x: 0.42, y: 0.78 },
    { x: 0.82, y: 0.82 },
    { x: 0.86, y: 0.96 },
    { x: 0.56, y: 0.98 },
    12
  );
  return normalizeUnitBox([...top, ...mid.slice(1), ...tail.slice(1)], TEMPLATE_SAMPLES);
}

function buildThetaSingleUnit() {
  // θ a 1 tratto: ovale antiorario + traversa orizzontale centrale
  const oval = sampleEllipse(0.5, 0.5, 0.46, 0.48, 32, Math.PI, Math.PI * 3);
  const bar = [
    { x: 0.04, y: 0.5 },
    { x: 0.96, y: 0.5 }
  ];
  return normalizeUnitBox([...oval, ...bar], TEMPLATE_SAMPLES);
}

function buildLambdaSingleUnit() {
  // λ a 1 tratto continuo: spalla sinistra -> giù a destra + risale a metà -> gamba bassa a sinistra
  return normalizeUnitBox([
    { x: 0.18, y: 0.02 },
    { x: 0.52, y: 0.46 },
    { x: 0.92, y: 0.98 },
    { x: 0.50, y: 0.48 },
    { x: 0.08, y: 0.98 }
  ], TEMPLATE_SAMPLES);
}

function buildMuUnit() {
  // μ: gambetta lunga sinistra giù-su -> U -> gamba destra + flick
  const stem = [
    { x: 0.08, y: 0.98 },
    { x: 0.22, y: 0.08 }
  ];
  const cup = sampleCubicBezier(
    { x: 0.22, y: 0.08 },
    { x: 0.16, y: 0.72 },
    { x: 0.56, y: 0.82 },
    { x: 0.76, y: 0.08 },
    20
  );
  const leg = sampleCubicBezier(
    { x: 0.76, y: 0.08 },
    { x: 0.70, y: 0.62 },
    { x: 0.78, y: 0.78 },
    { x: 0.98, y: 0.66 },
    12
  );
  return normalizeUnitBox([...stem, ...cup.slice(1), ...leg.slice(1)], TEMPLATE_SAMPLES);
}

function buildPiSingleUnit() {
  // π a 1 tratto continuo: gamba sx su-giù, barra orizzontale alta, gamba dx giù
  return normalizeUnitBox([
    { x: 0.26, y: 0.98 },
    { x: 0.28, y: 0.12 },
    { x: 0.04, y: 0.12 },
    { x: 0.96, y: 0.10 },
    { x: 0.72, y: 0.12 },
    { x: 0.74, y: 0.88 },
    { x: 0.88, y: 0.96 }
  ], TEMPLATE_SAMPLES);
}

function buildSigmaLowerUnit() {
  // σ: parte da destra in alto, chiude il cerchio a sinistra/basso ed esce dritto a destra in alto
  const arc = sampleEllipse(0.42, 0.56, 0.40, 0.42, 34, -0.35, -Math.PI * 2 + 0.25);
  const tail = [
    { x: 0.58, y: 0.14 },
    { x: 0.98, y: 0.14 }
  ];
  return normalizeUnitBox([...arc, ...tail], TEMPLATE_SAMPLES);
}

function buildPhiSingleUnit() {
  // φ a 1 tratto: taglio centrale alto->basso poi ovale attorno
  const slash = [
    { x: 0.50, y: 0.02 },
    { x: 0.50, y: 0.98 },
    { x: 0.50, y: 0.78 }
  ];
  const oval = sampleEllipse(0.50, 0.50, 0.48, 0.28, 32, Math.PI * 0.5, Math.PI * 2.5);
  return normalizeUnitBox([...slash, ...oval], TEMPLATE_SAMPLES);
}

function buildPsiSingleUnit() {
  // ψ a 1 tratto: U larga + risalita sull'asta verticale centrale dall'alto al basso
  const cup = sampleCubicBezier(
    { x: 0.04, y: 0.16 },
    { x: 0.06, y: 0.76 },
    { x: 0.94, y: 0.76 },
    { x: 0.96, y: 0.16 },
    24
  );
  const spine = [
    { x: 0.50, y: 0.02 },
    { x: 0.50, y: 0.98 }
  ];
  return normalizeUnitBox([...cup, ...spine], TEMPLATE_SAMPLES);
}

function buildOmegaLowerUnit() {
  // ω: doppia pancia morbida (sinistra-basso -> picco centrale -> destra-basso -> ricciolo)
  const left = sampleCubicBezier(
    { x: 0.12, y: 0.12 },
    { x: -0.06, y: 0.68 },
    { x: 0.22, y: 1.02 },
    { x: 0.50, y: 0.46 },
    20
  );
  const right = sampleCubicBezier(
    { x: 0.50, y: 0.46 },
    { x: 0.68, y: 1.02 },
    { x: 1.04, y: 0.72 },
    { x: 0.86, y: 0.12 },
    20
  );
  return normalizeUnitBox([...left, ...right.slice(1)], TEMPLATE_SAMPLES);
}

function buildOmegaUpperUnit() {
  // Ω: piedino sx -> arco ferro di cavallo grande -> piedino dx
  const footL = [
    { x: 0.04, y: 0.96 },
    { x: 0.34, y: 0.96 }
  ];
  const arch = sampleEllipse(0.50, 0.45, 0.42, 0.43, 30, Math.PI * 0.74, Math.PI * 2.26);
  const footR = [
    { x: 0.66, y: 0.96 },
    { x: 0.96, y: 0.96 }
  ];
  return normalizeUnitBox([...footL, ...arch, ...footR], TEMPLATE_SAMPLES);
}

function buildAlphaLeftLoopUnit() {
  // α variante 2: parte alto-sinistra/centro, chiude pancia antioraria, sale alto-destra, scende basso-destra
  const p1 = sampleCubicBezier(
    { x: 0.54, y: 0.08 },
    { x: 0.04, y: 0.04 },
    { x: -0.02, y: 0.88 },
    { x: 0.34, y: 0.96 },
    18
  );
  const p2 = sampleCubicBezier(
    { x: 0.34, y: 0.96 },
    { x: 0.66, y: 0.96 },
    { x: 0.84, y: 0.38 },
    { x: 0.88, y: 0.10 },
    14
  );
  const p3 = sampleCubicBezier(
    { x: 0.88, y: 0.10 },
    { x: 0.84, y: 0.56 },
    { x: 0.86, y: 0.88 },
    { x: 0.96, y: 0.94 },
    12
  );
  return normalizeUnitBox([...p1, ...p2.slice(1), ...p3.slice(1)], TEMPLATE_SAMPLES);
}

function buildAlphaCompactFishUnit() {
  // α variante 3: pancia ampia e codine corte/compatte tipiche della scrittura veloce
  const p1 = sampleCubicBezier(
    { x: 0.86, y: 0.20 },
    { x: 0.60, y: 0.78 },
    { x: 0.26, y: 0.98 },
    { x: 0.06, y: 0.64 },
    14
  );
  const p2 = sampleCubicBezier(
    { x: 0.06, y: 0.64 },
    { x: -0.04, y: 0.28 },
    { x: 0.22, y: 0.02 },
    { x: 0.54, y: 0.14 },
    14
  );
  const p3 = sampleCubicBezier(
    { x: 0.54, y: 0.14 },
    { x: 0.74, y: 0.28 },
    { x: 0.78, y: 0.80 },
    { x: 0.94, y: 0.90 },
    12
  );
  return normalizeUnitBox([...p1, ...p2.slice(1), ...p3.slice(1)], TEMPLATE_SAMPLES);
}

function buildAlphaUpperCrossUnit() {
  // α variante 4: parte alto-destra/centro, giro antiorario, risale verso alto-destra poi coda giù-destra
  const p1 = sampleCubicBezier(
    { x: 0.76, y: 0.10 },
    { x: 0.22, y: 0.02 },
    { x: 0.02, y: 0.48 },
    { x: 0.14, y: 0.86 },
    16
  );
  const p2 = sampleCubicBezier(
    { x: 0.14, y: 0.86 },
    { x: 0.36, y: 1.02 },
    { x: 0.72, y: 0.62 },
    { x: 0.92, y: 0.14 },
    14
  );
  const p3 = sampleCubicBezier(
    { x: 0.92, y: 0.14 },
    { x: 0.80, y: 0.54 },
    { x: 0.82, y: 0.84 },
    { x: 0.98, y: 0.92 },
    10
  );
  return normalizeUnitBox([...p1, ...p2.slice(1), ...p3.slice(1)], TEMPLATE_SAMPLES);
}

function buildBetaTopDownUnit() {
  // β variante 2: stelo dall'alto al basso, risale, poi doppia pancia a destra
  const stem = [
    { x: 0.18, y: 0.06 },
    { x: 0.08, y: 0.98 },
    { x: 0.20, y: 0.22 }
  ];
  const s2 = sampleCubicBezier(
    { x: 0.20, y: 0.22 },
    { x: 0.24, y: 0.02 },
    { x: 0.86, y: 0.00 },
    { x: 0.82, y: 0.24 },
    14
  );
  const s3 = sampleCubicBezier(
    { x: 0.82, y: 0.24 },
    { x: 0.78, y: 0.40 },
    { x: 0.38, y: 0.43 },
    { x: 0.34, y: 0.44 },
    10
  );
  const s4 = sampleCubicBezier(
    { x: 0.34, y: 0.44 },
    { x: 0.96, y: 0.46 },
    { x: 0.96, y: 0.86 },
    { x: 0.18, y: 0.78 },
    16
  );
  return normalizeUnitBox([...stem, ...s2.slice(1), ...s3.slice(1), ...s4.slice(1)], TEMPLATE_SAMPLES);
}

function buildBetaUprightUnit() {
  // β variante 3: stelo verticale dritto dal basso all'alto con doppia pancia rotonda
  const stem = [
    { x: 0.08, y: 0.98 },
    { x: 0.14, y: 0.16 }
  ];
  const s2 = sampleCubicBezier(
    { x: 0.14, y: 0.16 },
    { x: 0.24, y: 0.00 },
    { x: 0.84, y: 0.02 },
    { x: 0.78, y: 0.26 },
    14
  );
  const s3 = sampleCubicBezier(
    { x: 0.78, y: 0.26 },
    { x: 0.74, y: 0.40 },
    { x: 0.36, y: 0.43 },
    { x: 0.30, y: 0.44 },
    10
  );
  const s4 = sampleCubicBezier(
    { x: 0.30, y: 0.44 },
    { x: 0.94, y: 0.46 },
    { x: 0.96, y: 0.84 },
    { x: 0.24, y: 0.78 },
    16
  );
  return normalizeUnitBox([...stem, ...s2.slice(1), ...s3.slice(1), ...s4.slice(1)], TEMPLATE_SAMPLES);
}

function buildBetaOpenQuickUnit() {
  // β variante 4: tracciamento rapido dal basso con chiusura inferiore aperta a metà
  const stem = [
    { x: 0.08, y: 0.98 },
    { x: 0.20, y: 0.16 }
  ];
  const s2 = sampleCubicBezier(
    { x: 0.20, y: 0.16 },
    { x: 0.28, y: 0.00 },
    { x: 0.82, y: 0.02 },
    { x: 0.76, y: 0.25 },
    14
  );
  const s3 = sampleCubicBezier(
    { x: 0.76, y: 0.25 },
    { x: 0.70, y: 0.40 },
    { x: 0.36, y: 0.42 },
    { x: 0.30, y: 0.44 },
    10
  );
  const s4 = sampleCubicBezier(
    { x: 0.30, y: 0.44 },
    { x: 0.90, y: 0.46 },
    { x: 0.94, y: 0.82 },
    { x: 0.42, y: 0.80 },
    14
  );
  return normalizeUnitBox([...stem, ...s2.slice(1), ...s3.slice(1), ...s4.slice(1)], TEMPLATE_SAMPLES);
}

function buildLambdaLeftFirstUnit() {
  // λ variante 2: parte da basso-sinistra fino al centro, poi cima -> basso-destra
  return normalizeUnitBox([
    { x: 0.08, y: 0.98 },
    { x: 0.50, y: 0.48 },
    { x: 0.22, y: 0.02 },
    { x: 0.52, y: 0.46 },
    { x: 0.92, y: 0.98 }
  ], TEMPLATE_SAMPLES);
}

function buildMuTopDownUnit() {
  // μ variante 2: parte dall'alto a sinistra, scende lungo la gambetta, risale e fa U + codina
  const stem = [
    { x: 0.14, y: 0.08 },
    { x: 0.08, y: 0.98 },
    { x: 0.22, y: 0.08 }
  ];
  const cup = sampleCubicBezier(
    { x: 0.22, y: 0.08 },
    { x: 0.16, y: 0.72 },
    { x: 0.56, y: 0.82 },
    { x: 0.76, y: 0.08 },
    20
  );
  const leg = sampleCubicBezier(
    { x: 0.76, y: 0.08 },
    { x: 0.70, y: 0.62 },
    { x: 0.78, y: 0.78 },
    { x: 0.98, y: 0.66 },
    12
  );
  return normalizeUnitBox([...stem, ...cup.slice(1), ...leg.slice(1)], TEMPLATE_SAMPLES);
}

function buildPiRoofFirstUnit() {
  // π variante 2: tetto alto sx->dx -> gamba destra giù -> tetto -> gamba sinistra giù
  return normalizeUnitBox([
    { x: 0.04, y: 0.12 },
    { x: 0.96, y: 0.10 },
    { x: 0.72, y: 0.12 },
    { x: 0.74, y: 0.94 },
    { x: 0.72, y: 0.12 },
    { x: 0.28, y: 0.12 },
    { x: 0.26, y: 0.96 }
  ], TEMPLATE_SAMPLES);
}

function buildSigmaLowerCwUnit() {
  // σ variante 2: cerchio orario da alto-destra + coda dritta a destra
  const arc = sampleEllipse(0.42, 0.56, 0.40, 0.42, 34, -0.35, Math.PI * 2 - 0.35);
  const tail = [
    { x: 0.48, y: 0.14 },
    { x: 0.98, y: 0.14 }
  ];
  return normalizeUnitBox([...arc, ...tail], TEMPLATE_SAMPLES);
}

function buildPsiStemFirstUnit() {
  // ψ variante 2: asta centrale verticale poi coppa U
  return normalizeUnitBox([
    { x: 0.50, y: 0.02 },
    { x: 0.50, y: 0.98 },
    { x: 0.50, y: 0.62 },
    { x: 0.06, y: 0.16 },
    { x: 0.08, y: 0.68 },
    { x: 0.92, y: 0.68 },
    { x: 0.94, y: 0.16 }
  ], TEMPLATE_SAMPLES);
}

function buildAlphaCloseTailsUnit() {
  // α variante 5: codine destre ravvicinate con incrocio netto a metà altezza
  const p1 = sampleCubicBezier(
    { x: 0.92, y: 0.34 },
    { x: 0.72, y: 0.64 },
    { x: 0.42, y: 0.98 },
    { x: 0.16, y: 0.92 },
    14
  );
  const p2 = sampleCubicBezier(
    { x: 0.16, y: 0.92 },
    { x: -0.02, y: 0.82 },
    { x: 0.02, y: 0.08 },
    { x: 0.32, y: 0.04 },
    14
  );
  const p3 = sampleCubicBezier(
    { x: 0.32, y: 0.04 },
    { x: 0.62, y: 0.04 },
    { x: 0.78, y: 0.44 },
    { x: 0.92, y: 0.48 },
    14
  );
  return normalizeUnitBox([...p1, ...p2.slice(1), ...p3.slice(1)], TEMPLATE_SAMPLES);
}

function buildAlphaKissRibbonUnit() {
  // α variante 6: occhiello corsivo veloce con incrocio alto a destra e codina inclinata
  const p1 = sampleCubicBezier(
    { x: 0.92, y: 0.14 },
    { x: 0.68, y: 0.34 },
    { x: 0.44, y: 0.04 },
    { x: 0.20, y: 0.10 },
    12
  );
  const p2 = sampleCubicBezier(
    { x: 0.20, y: 0.10 },
    { x: -0.02, y: 0.22 },
    { x: -0.02, y: 0.88 },
    { x: 0.28, y: 0.96 },
    16
  );
  const p3 = sampleCubicBezier(
    { x: 0.28, y: 0.96 },
    { x: 0.58, y: 0.96 },
    { x: 0.72, y: 0.44 },
    { x: 0.74, y: 0.16 },
    14
  );
  const p4 = sampleCubicBezier(
    { x: 0.74, y: 0.16 },
    { x: 0.74, y: 0.54 },
    { x: 0.80, y: 0.86 },
    { x: 0.98, y: 0.94 },
    10
  );
  return normalizeUnitBox([...p1, ...p2.slice(1), ...p3.slice(1), ...p4.slice(1)], TEMPLATE_SAMPLES);
}

function buildAlphaTopTabLoopUnit() {
  // α variante 7: compatta ("schiacciata"), parte dalla linguetta in alto a destra,
  // fa il giro antiorario su se stessa incrociando sulla spalla destra e scende in basso
  const p1 = sampleCubicBezier(
    { x: 0.80, y: 0.04 },
    { x: 0.68, y: 0.24 },
    { x: 0.42, y: 0.02 },
    { x: 0.14, y: 0.22 },
    12
  );
  const p2 = sampleCubicBezier(
    { x: 0.14, y: 0.22 },
    { x: -0.02, y: 0.50 },
    { x: 0.04, y: 0.96 },
    { x: 0.40, y: 0.96 },
    14
  );
  const p3 = sampleCubicBezier(
    { x: 0.40, y: 0.96 },
    { x: 0.72, y: 0.90 },
    { x: 0.76, y: 0.36 },
    { x: 0.68, y: 0.14 },
    14
  );
  const p4 = sampleCubicBezier(
    { x: 0.68, y: 0.14 },
    { x: 0.64, y: 0.52 },
    { x: 0.70, y: 0.82 },
    { x: 0.84, y: 0.98 },
    10
  );
  return normalizeUnitBox([...p1, ...p2.slice(1), ...p3.slice(1), ...p4.slice(1)], TEMPLATE_SAMPLES);
}

function buildAlphaTopTabCwUnit() {
  // α variante 8: compatta oraria da linguetta in alto con coda raccolta verso il basso
  const p1 = sampleCubicBezier(
    { x: 0.84, y: 0.05 },
    { x: 0.66, y: 0.42 },
    { x: 0.44, y: 0.96 },
    { x: 0.18, y: 0.94 },
    14
  );
  const p2 = sampleCubicBezier(
    { x: 0.18, y: 0.94 },
    { x: -0.02, y: 0.86 },
    { x: 0.00, y: 0.16 },
    { x: 0.28, y: 0.12 },
    14
  );
  const p3 = sampleCubicBezier(
    { x: 0.28, y: 0.12 },
    { x: 0.56, y: 0.08 },
    { x: 0.64, y: 0.66 },
    { x: 0.72, y: 0.96 },
    14
  );
  return normalizeUnitBox([...p1, ...p2.slice(1), ...p3.slice(1)], TEMPLATE_SAMPLES);
}

function buildBetaMidStartUnit() {
  // β variante 5: parte a metà stelo, scende in coda inferiore, risale in cima e chiude le due pance
  const stem = [
    { x: 0.14, y: 0.48 },
    { x: 0.06, y: 0.98 },
    { x: 0.22, y: 0.14 }
  ];
  const s2 = sampleCubicBezier(
    { x: 0.22, y: 0.14 },
    { x: 0.32, y: 0.00 },
    { x: 0.82, y: 0.02 },
    { x: 0.76, y: 0.25 },
    14
  );
  const s3 = sampleCubicBezier(
    { x: 0.76, y: 0.25 },
    { x: 0.70, y: 0.38 },
    { x: 0.38, y: 0.42 },
    { x: 0.32, y: 0.43 },
    8
  );
  const s4 = sampleCubicBezier(
    { x: 0.32, y: 0.43 },
    { x: 0.92, y: 0.46 },
    { x: 0.90, y: 0.84 },
    { x: 0.18, y: 0.78 },
    14
  );
  return normalizeUnitBox([...stem, ...s2.slice(1), ...s3.slice(1), ...s4.slice(1)], TEMPLATE_SAMPLES);
}

function buildBetaSoftWaistUnit() {
  // β variante 6: tracciato veloce con strozzatura centrale morbida
  const stem = [
    { x: 0.08, y: 0.98 },
    { x: 0.20, y: 0.16 }
  ];
  const s2 = sampleCubicBezier(
    { x: 0.20, y: 0.16 },
    { x: 0.28, y: 0.02 },
    { x: 0.82, y: 0.04 },
    { x: 0.74, y: 0.26 },
    14
  );
  const s3 = sampleCubicBezier(
    { x: 0.74, y: 0.26 },
    { x: 0.70, y: 0.36 },
    { x: 0.56, y: 0.40 },
    { x: 0.58, y: 0.44 },
    8
  );
  const s4 = sampleCubicBezier(
    { x: 0.58, y: 0.44 },
    { x: 0.94, y: 0.50 },
    { x: 0.94, y: 0.84 },
    { x: 0.20, y: 0.78 },
    14
  );
  return normalizeUnitBox([...stem, ...s2.slice(1), ...s3.slice(1), ...s4.slice(1)], TEMPLATE_SAMPLES);
}

const GREEK_UNIT_TEMPLATES = {
  alpha: buildAlphaUnit(),
  beta: buildBetaUnit(),
  gamma: buildGammaUnit(),
  deltaLower: buildDeltaLowerUnit(),
  epsilon: buildEpsilonUnit(),
  zeta: buildZetaUnit(),
  theta: buildThetaSingleUnit(),
  lambda: buildLambdaSingleUnit(),
  mu: buildMuUnit(),
  pi: buildPiSingleUnit(),
  sigmaLower: buildSigmaLowerUnit(),
  phi: buildPhiSingleUnit(),
  psi: buildPsiSingleUnit(),
  omegaLower: buildOmegaLowerUnit(),
  omegaUpper: buildOmegaUpperUnit()
};

const GREEK_UNIT_TEMPLATE_VARIANTS = {
  alpha: [
    GREEK_UNIT_TEMPLATES.alpha,
    buildAlphaLeftLoopUnit(),
    buildAlphaCompactFishUnit(),
    buildAlphaUpperCrossUnit(),
    buildAlphaCloseTailsUnit(),
    buildAlphaKissRibbonUnit(),
    buildAlphaTopTabLoopUnit(),
    buildAlphaTopTabCwUnit()
  ],
  beta: [
    GREEK_UNIT_TEMPLATES.beta,
    buildBetaTopDownUnit(),
    buildBetaUprightUnit(),
    buildBetaOpenQuickUnit(),
    buildBetaMidStartUnit(),
    buildBetaSoftWaistUnit()
  ],
  gamma: [GREEK_UNIT_TEMPLATES.gamma],
  deltaLower: [GREEK_UNIT_TEMPLATES.deltaLower],
  epsilon: [GREEK_UNIT_TEMPLATES.epsilon],
  zeta: [GREEK_UNIT_TEMPLATES.zeta],
  theta: [GREEK_UNIT_TEMPLATES.theta],
  lambda: [GREEK_UNIT_TEMPLATES.lambda, buildLambdaLeftFirstUnit()],
  mu: [GREEK_UNIT_TEMPLATES.mu, buildMuTopDownUnit()],
  pi: [GREEK_UNIT_TEMPLATES.pi, buildPiRoofFirstUnit()],
  sigmaLower: [GREEK_UNIT_TEMPLATES.sigmaLower, buildSigmaLowerCwUnit()],
  phi: [GREEK_UNIT_TEMPLATES.phi],
  psi: [GREEK_UNIT_TEMPLATES.psi, buildPsiStemFirstUnit()],
  omegaLower: [GREEK_UNIT_TEMPLATES.omegaLower],
  omegaUpper: [GREEK_UNIT_TEMPLATES.omegaUpper]
};

// ------------------------------------------------------------
// Classi negative (caratteri latini / cifre confondibili)
// Usati per scartare la scrittura normale quando batte o quasi
// pareggia con una lettera greca (controllo stile $Q + margine).
// ------------------------------------------------------------

function _buildLatinADistractor() {
  const belly = sampleCubicBezier(
    { x: 0.78, y: 0.24 },
    { x: 0.14, y: 0.04 },
    { x: 0.02, y: 0.94 },
    { x: 0.72, y: 0.86 },
    20
  );
  const stem = [
    { x: 0.80, y: 0.14 },
    { x: 0.82, y: 0.92 },
    { x: 0.96, y: 0.96 }
  ];
  return normalizeUnitBox([...belly, ...stem], TEMPLATE_SAMPLES);
}

function _buildLatinACursiveDistractor() {
  const belly = sampleCubicBezier(
    { x: 0.82, y: 0.26 },
    { x: 0.18, y: 0.02 },
    { x: 0.02, y: 0.96 },
    { x: 0.68, y: 0.88 },
    14
  );
  const up = sampleCubicBezier(
    { x: 0.68, y: 0.88 },
    { x: 0.82, y: 0.74 },
    { x: 0.84, y: 0.32 },
    { x: 0.82, y: 0.20 },
    10
  );
  const leg = [
    { x: 0.82, y: 0.20 },
    { x: 0.88, y: 0.94 }
  ];
  return normalizeUnitBox([...belly, ...up.slice(1), ...leg.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinEDistractor() {
  const bar = [
    { x: 0.12, y: 0.48 },
    { x: 0.90, y: 0.44 }
  ];
  const arc = sampleCubicBezier(
    { x: 0.90, y: 0.44 },
    { x: 0.78, y: -0.02 },
    { x: -0.02, y: 0.14 },
    { x: 0.14, y: 0.84 },
    20
  );
  const tail = sampleCubicBezier(
    { x: 0.14, y: 0.84 },
    { x: 0.36, y: 1.02 },
    { x: 0.74, y: 0.96 },
    { x: 0.94, y: 0.82 },
    10
  );
  return normalizeUnitBox([...bar, ...arc.slice(1), ...tail.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinMDistractor() {
  const stem = [{ x: 0.06, y: 0.96 }, { x: 0.08, y: 0.06 }];
  const hump1 = sampleCubicBezier(
    { x: 0.08, y: 0.18 },
    { x: 0.22, y: -0.02 },
    { x: 0.48, y: 0.04 },
    { x: 0.50, y: 0.96 },
    16
  );
  const hump2 = sampleCubicBezier(
    { x: 0.50, y: 0.24 },
    { x: 0.66, y: -0.02 },
    { x: 0.92, y: 0.06 },
    { x: 0.94, y: 0.96 },
    16
  );
  return normalizeUnitBox([...stem, ...hump1.slice(1), ...hump2.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinNDistractor() {
  const stem = [{ x: 0.08, y: 0.96 }, { x: 0.12, y: 0.06 }];
  const arch = sampleCubicBezier(
    { x: 0.12, y: 0.28 },
    { x: 0.34, y: -0.04 },
    { x: 0.86, y: 0.02 },
    { x: 0.90, y: 0.96 },
    22
  );
  return normalizeUnitBox([...stem, ...arch.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinUDistractor() {
  const cup = sampleCubicBezier(
    { x: 0.08, y: 0.06 },
    { x: 0.08, y: 0.98 },
    { x: 0.72, y: 0.98 },
    { x: 0.82, y: 0.08 },
    22
  );
  const leg = [
    { x: 0.82, y: 0.08 },
    { x: 0.84, y: 0.94 },
    { x: 0.96, y: 0.94 }
  ];
  return normalizeUnitBox([...cup, ...leg.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinWDistractor() {
  return normalizeUnitBox([
    { x: 0.04, y: 0.06 },
    { x: 0.26, y: 0.96 },
    { x: 0.50, y: 0.24 },
    { x: 0.74, y: 0.96 },
    { x: 0.96, y: 0.06 }
  ], TEMPLATE_SAMPLES);
}

function _buildLatinDDistractor() {
  const loop = sampleCubicBezier(
    { x: 0.80, y: 0.52 },
    { x: 0.10, y: 0.36 },
    { x: 0.04, y: 0.98 },
    { x: 0.78, y: 0.92 },
    18
  );
  const stem = [
    { x: 0.82, y: 0.92 },
    { x: 0.82, y: 0.04 },
    { x: 0.84, y: 0.96 }
  ];
  return normalizeUnitBox([...loop, ...stem.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinBDistractor() {
  const stem = [{ x: 0.10, y: 0.04 }, { x: 0.10, y: 0.96 }];
  const belly = sampleCubicBezier(
    { x: 0.10, y: 0.56 },
    { x: 0.94, y: 0.36 },
    { x: 0.96, y: 0.98 },
    { x: 0.10, y: 0.94 },
    20
  );
  return normalizeUnitBox([...stem, ...belly.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinGDistractor() {
  const oval = sampleEllipse(0.46, 0.26, 0.38, 0.24, 20, 0, Math.PI * 2);
  const hook = sampleCubicBezier(
    { x: 0.84, y: 0.24 },
    { x: 0.86, y: 0.88 },
    { x: 0.58, y: 1.02 },
    { x: 0.16, y: 0.86 },
    16
  );
  return normalizeUnitBox([...oval, ...hook.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinZDistractor() {
  return normalizeUnitBox([
    { x: 0.06, y: 0.06 },
    { x: 0.94, y: 0.06 },
    { x: 0.06, y: 0.94 },
    { x: 0.94, y: 0.94 }
  ], TEMPLATE_SAMPLES);
}

function _buildDigit2Distractor() {
  const arch = sampleCubicBezier(
    { x: 0.10, y: 0.24 },
    { x: 0.26, y: -0.04 },
    { x: 0.92, y: 0.04 },
    { x: 0.78, y: 0.42 },
    16
  );
  const diag = [
    { x: 0.78, y: 0.42 },
    { x: 0.08, y: 0.94 },
    { x: 0.94, y: 0.94 }
  ];
  return normalizeUnitBox([...arch, ...diag.slice(1)], TEMPLATE_SAMPLES);
}

function _buildDigit3Distractor() {
  const top = sampleCubicBezier(
    { x: 0.12, y: 0.12 },
    { x: 0.88, y: -0.02 },
    { x: 0.92, y: 0.44 },
    { x: 0.36, y: 0.48 },
    16
  );
  const bot = sampleCubicBezier(
    { x: 0.36, y: 0.48 },
    { x: 0.96, y: 0.52 },
    { x: 0.92, y: 0.98 },
    { x: 0.10, y: 0.86 },
    16
  );
  return normalizeUnitBox([...top, ...bot.slice(1)], TEMPLATE_SAMPLES);
}

function _buildDigit6Distractor() {
  const drop = sampleCubicBezier(
    { x: 0.76, y: 0.04 },
    { x: 0.14, y: 0.14 },
    { x: 0.02, y: 0.92 },
    { x: 0.50, y: 0.96 },
    20
  );
  const loop = sampleCubicBezier(
    { x: 0.50, y: 0.96 },
    { x: 0.96, y: 0.94 },
    { x: 0.88, y: 0.44 },
    { x: 0.18, y: 0.58 },
    16
  );
  return normalizeUnitBox([...drop, ...loop.slice(1)], TEMPLATE_SAMPLES);
}

function _buildDigit8Distractor() {
  const top = sampleEllipse(0.50, 0.27, 0.34, 0.24, 18, -Math.PI * 0.5, Math.PI * 1.5);
  const bot = sampleEllipse(0.50, 0.74, 0.40, 0.24, 18, -Math.PI * 0.5, Math.PI * 1.5);
  return normalizeUnitBox([...top, ...bot], TEMPLATE_SAMPLES);
}

function _buildDigit9Distractor() {
  const loop = sampleEllipse(0.46, 0.28, 0.38, 0.24, 20, 0, Math.PI * 2);
  const stem = [
    { x: 0.84, y: 0.24 },
    { x: 0.80, y: 0.96 }
  ];
  return normalizeUnitBox([...loop, ...stem], TEMPLATE_SAMPLES);
}

function _buildLatinHDistractor() {
  const stem = [{ x: 0.12, y: 0.04 }, { x: 0.12, y: 0.96 }, { x: 0.12, y: 0.52 }];
  const arch = sampleCubicBezier(
    { x: 0.12, y: 0.52 },
    { x: 0.34, y: 0.34 },
    { x: 0.84, y: 0.38 },
    { x: 0.88, y: 0.96 },
    20
  );
  return normalizeUnitBox([...stem, ...arch.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinSDistractor() {
  const top = sampleCubicBezier(
    { x: 0.86, y: 0.14 },
    { x: 0.22, y: -0.02 },
    { x: 0.04, y: 0.38 },
    { x: 0.52, y: 0.50 },
    18
  );
  const bot = sampleCubicBezier(
    { x: 0.52, y: 0.50 },
    { x: 0.96, y: 0.62 },
    { x: 0.82, y: 1.02 },
    { x: 0.10, y: 0.86 },
    18
  );
  return normalizeUnitBox([...top, ...bot.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinYDistractor() {
  const cup = sampleCubicBezier(
    { x: 0.10, y: 0.08 },
    { x: 0.14, y: 0.62 },
    { x: 0.66, y: 0.62 },
    { x: 0.82, y: 0.08 },
    18
  );
  const tail = sampleCubicBezier(
    { x: 0.82, y: 0.08 },
    { x: 0.82, y: 0.72 },
    { x: 0.68, y: 1.02 },
    { x: 0.18, y: 0.90 },
    16
  );
  return normalizeUnitBox([...cup, ...tail.slice(1)], TEMPLATE_SAMPLES);
}

function _buildDigit5Distractor() {
  const top = [
    { x: 0.88, y: 0.06 },
    { x: 0.18, y: 0.06 },
    { x: 0.14, y: 0.44 }
  ];
  const belly = sampleCubicBezier(
    { x: 0.14, y: 0.44 },
    { x: 0.96, y: 0.36 },
    { x: 0.96, y: 0.98 },
    { x: 0.12, y: 0.90 },
    20
  );
  return normalizeUnitBox([...top, ...belly.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinUpperBTopDownDistractor() {
  const stem = [
    { x: 0.12, y: 0.04 },
    { x: 0.10, y: 0.96 },
    { x: 0.12, y: 0.06 }
  ];
  const topBelly = sampleCubicBezier(
    { x: 0.12, y: 0.06 },
    { x: 0.85, y: 0.02 },
    { x: 0.84, y: 0.44 },
    { x: 0.24, y: 0.48 },
    14
  );
  const botBelly = sampleCubicBezier(
    { x: 0.24, y: 0.48 },
    { x: 0.92, y: 0.50 },
    { x: 0.92, y: 0.96 },
    { x: 0.16, y: 0.94 },
    14
  );
  return normalizeUnitBox([...stem, ...topBelly.slice(1), ...botBelly.slice(1)], TEMPLATE_SAMPLES);
}

function _buildLatinUpperBBottomUpDistractor() {
  const stem = [
    { x: 0.10, y: 0.96 },
    { x: 0.12, y: 0.05 }
  ];
  const topBelly = sampleCubicBezier(
    { x: 0.12, y: 0.05 },
    { x: 0.86, y: 0.02 },
    { x: 0.86, y: 0.46 },
    { x: 0.16, y: 0.48 },
    14
  );
  const botBelly = sampleCubicBezier(
    { x: 0.16, y: 0.48 },
    { x: 0.94, y: 0.50 },
    { x: 0.94, y: 0.96 },
    { x: 0.14, y: 0.94 },
    14
  );
  return normalizeUnitBox([...stem, ...topBelly.slice(1), ...botBelly.slice(1)], TEMPLATE_SAMPLES);
}

const LATIN_DIGIT_DISTRACTORS = [
  { id: 'latin_a', pts: _buildLatinADistractor() },
  { id: 'latin_a_cursive', pts: _buildLatinACursiveDistractor() },
  { id: 'latin_b', pts: _buildLatinBDistractor() },
  { id: 'latin_B_top_down', pts: _buildLatinUpperBTopDownDistractor() },
  { id: 'latin_B_bottom_up', pts: _buildLatinUpperBBottomUpDistractor() },
  { id: 'latin_d', pts: _buildLatinDDistractor() },
  { id: 'latin_e', pts: _buildLatinEDistractor() },
  { id: 'latin_g', pts: _buildLatinGDistractor() },
  { id: 'latin_h', pts: _buildLatinHDistractor() },
  { id: 'latin_m', pts: _buildLatinMDistractor() },
  { id: 'latin_n', pts: _buildLatinNDistractor() },
  { id: 'latin_s', pts: _buildLatinSDistractor() },
  { id: 'latin_u', pts: _buildLatinUDistractor() },
  { id: 'latin_w', pts: _buildLatinWDistractor() },
  { id: 'latin_y', pts: _buildLatinYDistractor() },
  { id: 'latin_z', pts: _buildLatinZDistractor() },
  { id: 'digit_2', pts: _buildDigit2Distractor() },
  { id: 'digit_3', pts: _buildDigit3Distractor() },
  { id: 'digit_5', pts: _buildDigit5Distractor() },
  { id: 'digit_6', pts: _buildDigit6Distractor() },
  { id: 'digit_8', pts: _buildDigit8Distractor() },
  { id: 'digit_9', pts: _buildDigit9Distractor() }
];

// Archetipi di riferimento con proporzioni naturali (preservando il rapporto d'aspetto reale:
// α compatta o leggermente allungata ~0.72..1.18:1, β slanciata con gambo ~0.58:1) per il matching $P.
function _scaleUnitToAspect(unitPts, w, h) {
  return normalizeAspectCloud(unitPts.map(p => ({ x: p.x * w, y: p.y * h })), CLOUD_SAMPLES);
}

const GREEK_REFERENCE_CLOUDS = {
  alpha: [
    ...GREEK_UNIT_TEMPLATE_VARIANTS.alpha.map(t => _scaleUnitToAspect(t, 1.18, 1.0)),
    ...GREEK_UNIT_TEMPLATE_VARIANTS.alpha.map(t => _scaleUnitToAspect(t, 0.92, 1.0)),
    _scaleUnitToAspect(buildAlphaTopTabLoopUnit(), 0.72, 1.0),
    _scaleUnitToAspect(buildAlphaTopTabCwUnit(), 0.72, 1.0),
    _scaleUnitToAspect(buildAlphaTopTabLoopUnit(), 0.50, 1.0),
    _scaleUnitToAspect(buildAlphaTopTabCwUnit(), 0.50, 1.0),
    _scaleUnitToAspect(buildAlphaUpperCrossUnit(), 0.74, 1.0),
    _scaleUnitToAspect(buildAlphaCompactFishUnit(), 0.78, 1.0)
  ],
  beta: [
    ...GREEK_UNIT_TEMPLATE_VARIANTS.beta.map(t => _scaleUnitToAspect(t, 0.58, 1.0)),
    _scaleUnitToAspect(GREEK_UNIT_TEMPLATES.beta, 0.72, 1.0)
  ]
};

const REFERENCE_DISTRACTOR_CLOUDS = [
  _scaleUnitToAspect(_buildLatinADistractor(), 0.58, 1.0),
  _scaleUnitToAspect(_buildLatinADistractor(), 0.78, 1.0),
  _scaleUnitToAspect(_buildLatinADistractor(), 1.0, 1.0),
  _scaleUnitToAspect(_buildLatinACursiveDistractor(), 0.60, 1.0),
  _scaleUnitToAspect(_buildLatinACursiveDistractor(), 1.0, 1.0),
  _scaleUnitToAspect(_buildLatinBDistractor(), 0.74, 1.0),
  _scaleUnitToAspect(_buildLatinUpperBTopDownDistractor(), 0.62, 1.0),
  _scaleUnitToAspect(_buildLatinUpperBBottomUpDistractor(), 0.62, 1.0),
  _scaleUnitToAspect(_buildLatinDDistractor(), 0.74, 1.0),
  _scaleUnitToAspect(_buildDigit3Distractor(), 0.72, 1.0),
  _scaleUnitToAspect(_buildDigit8Distractor(), 0.68, 1.0)
];

// ------------------------------------------------------------
// Riconoscitori simboli matematici a 1 tratto: (), [], {}, ∑
// ------------------------------------------------------------

function fitParenScore(pts, metrics, side) {
  const { minX, minY, w, h } = metrics;
  const tpl = evalUnitCurve(buildRoundParenUnit(side), minX, minY, w, h);
  let sumSq = 0;
  for (let i = 0; i < pts.length; i++) {
    let minD2 = Infinity;
    for (let j = 0; j < tpl.length - 1; j++) {
      const d2 = distSqPointToSegment(pts[i].x, pts[i].y, tpl[j].x, tpl[j].y, tpl[j + 1].x, tpl[j + 1].y);
      if (d2 < minD2) minD2 = d2;
    }
    sumSq += minD2;
  }
  return Math.sqrt(sumSq / pts.length) / Math.max(metrics.diag, 1);
}

function fitCurlyBraceScore(pts, metrics, side) {
  const { minX, minY, w, h } = metrics;
  const tpl = evalUnitCurve(buildCurlyBraceUnit(side), minX, minY, w, h);
  let sumSq = 0;
  for (let i = 0; i < pts.length; i++) {
    let minD2 = Infinity;
    for (let j = 0; j < tpl.length - 1; j++) {
      const d2 = distSqPointToSegment(pts[i].x, pts[i].y, tpl[j].x, tpl[j].y, tpl[j + 1].x, tpl[j + 1].y);
      if (d2 < minD2) minD2 = d2;
    }
    sumSq += minD2;
  }
  return Math.sqrt(sumSq / pts.length) / Math.max(metrics.diag, 1);
}

function fitSquareBracketScore(pts, metrics, side) {
  const { minX, minY, w, h } = metrics;
  const unitVerts = buildSquareBracketUnit(side);
  const verts = evalUnitCurve(unitVerts, minX, minY, w, h);
  const idealLen = h + 2 * w;
  const ratio = metrics.pathLen / Math.max(idealLen, 1);
  if (ratio < 0.82 || ratio > 1.24) return Infinity;

  let sumSq = 0;
  for (let i = 0; i < pts.length; i++) {
    let minD2 = Infinity;
    for (let j = 0; j < verts.length - 1; j++) {
      const d2 = distSqPointToSegment(pts[i].x, pts[i].y, verts[j].x, verts[j].y, verts[j + 1].x, verts[j + 1].y);
      if (d2 < minD2) minD2 = d2;
    }
    sumSq += minD2;
  }
  const start = pts[0];
  const end = pts[pts.length - 1];
  const expectedOpenX = side === '[' ? metrics.maxX : metrics.minX;
  const endNearOpen =
    (Math.abs(start.x - expectedOpenX) <= Math.max(10, w * 0.35)) &&
    (Math.abs(end.x - expectedOpenX) <= Math.max(10, w * 0.35));
  if (!endNearOpen) return Infinity;

  return Math.sqrt(sumSq / pts.length) / Math.max(metrics.diag, 1);
}

export function matchSummationOrUpperSigma(pts) {
  const m = computeMetrics(pts);
  if (m.h < 22 || m.w < 12) return null;
  const aspect = m.w / Math.max(m.h, 1);
  if (aspect < 0.42 || aspect > 1.75) return null;

  // Trova il vertice centrale (punta della V centrale della ∑)
  let midBest = null;
  let maxMidX = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const relY = (p.y - m.minY) / m.h;
    if (relY >= 0.30 && relY <= 0.70 && p.x > maxMidX) {
      maxMidX = p.x;
      midBest = p;
    }
  }
  if (!midBest) return null;
  const notchFrac = (midBest.x - m.minX) / m.w;
  if (notchFrac < 0.30 || notchFrac > 0.92) return null;

  const verts = [
    { x: m.maxX, y: m.minY },
    { x: m.minX, y: m.minY },
    { x: m.minX + Math.max(0.45, Math.min(0.68, notchFrac)) * m.w, y: m.cy },
    { x: m.minX, y: m.maxY },
    { x: m.maxX, y: m.maxY }
  ];

  let idealLen = 0;
  for (let i = 1; i < verts.length; i++) {
    idealLen += Math.hypot(verts[i].x - verts[i - 1].x, verts[i].y - verts[i - 1].y);
  }
  const pathRatio = m.pathLen / Math.max(idealLen, 1);
  if (pathRatio < 0.82 || pathRatio > 1.26) return null;

  // Verifica che tutti e 5 i vertici chiave siano toccati in ordine (V0->V1->V2->V3->V4 oppure inverso)
  const tol = Math.max(14, m.diag * 0.22);
  const findFirstWithin = (v, fromIdx) => {
    let bestIdx = -1;
    let bestD = tol;
    for (let i = fromIdx; i < pts.length; i++) {
      const d = Math.hypot(pts[i].x - v.x, pts[i].y - v.y);
      if (d <= bestD) {
        bestD = d;
        bestIdx = i;
      } else if (bestIdx !== -1 && d > tol * 1.35) {
        break;
      }
    }
    return bestIdx;
  };
  const checkOrder = (orderedVerts) => {
    let cursor = 0;
    for (const v of orderedVerts) {
      const idx = findFirstWithin(v, cursor);
      if (idx === -1) return false;
      cursor = idx;
    }
    return true;
  };
  if (!checkOrder(verts) && !checkOrder([...verts].reverse())) {
    return null;
  }

  let sumSq = 0;
  let maxD2 = 0;
  for (let i = 0; i < pts.length; i++) {
    let minD2 = Infinity;
    for (let j = 0; j < verts.length - 1; j++) {
      const d2 = distSqPointToSegment(pts[i].x, pts[i].y, verts[j].x, verts[j].y, verts[j + 1].x, verts[j + 1].y);
      if (d2 < minD2) minD2 = d2;
    }
    sumSq += minD2;
    if (minD2 > maxD2) maxD2 = minD2;
  }

  const rmsRel = Math.sqrt(sumSq / pts.length) / Math.max(m.diag, 1);
  const maxRel = Math.sqrt(maxD2) / Math.max(m.diag, 1);
  if (rmsRel > 0.085 || maxRel > 0.18) return null;

  return {
    id: 'summation',
    symbol: '∑',
    label: 'Sommatoria (∑)',
    icon: '∑',
    points: buildCornerPolyline(verts, 5)
  };
}

export function recognizeMathSymbolSingleStroke(pts) {
  if (!Array.isArray(pts) || pts.length < 6) return null;
  const m = computeMetrics(pts);

  // 1. Sommatoria ∑ (controlla prima delle parentesi)
  const sumMatch = matchSummationOrUpperSigma(pts);
  if (sumMatch) return sumMatch;

  // 2. Parentesi (), [], {} — alte e sottili, verticali, aperte tra cima e fondo
  if (m.h < 24 || m.h > 460 || m.w < 6) return null;
  const aspectHW = m.h / Math.max(m.w, 1);
  if (aspectHW < 1.32 || aspectHW > 12) return null;

  const p0 = pts[0];
  const pLast = pts[pts.length - 1];
  const ySpan = Math.abs(pLast.y - p0.y);
  if (ySpan < m.h * 0.70) return null;
  if (Math.hypot(pLast.x - p0.x, pLast.y - p0.y) / Math.max(m.pathLen, 1) < 0.38) return null;

  // Assicuriamoci che non abbia backtracking verticale pesante
  const goingDown = pLast.y >= p0.y;
  let wrongDirLen = 0;
  for (let i = 1; i < pts.length; i++) {
    const dy = pts[i].y - pts[i - 1].y;
    if (goingDown ? dy < -3 : dy > 3) wrongDirLen += Math.abs(dy);
  }
  if (wrongDirLen > m.h * 0.14) return null;

  // Confronta i 6 candidati: [, ], {, }, (, )
  const candidates = [];

  for (const side of ['[', ']']) {
    const err = fitSquareBracketScore(pts, m, side);
    if (err <= 0.075) {
      const verts = evalUnitCurve(buildSquareBracketUnit(side), m.minX, m.minY, m.w, m.h);
      candidates.push({
        id: side === '[' ? 'bracket_left' : 'bracket_right',
        symbol: side,
        label: `Parentesi quadra ${side}`,
        icon: side,
        score: err,
        points: buildCornerPolyline(verts, 5)
      });
    }
  }

  // Per distinguere `{}` da `()` calcoliamo anche la curvatura ai quarti vs centro
  const res = resamplePath(pts, 32);
  const ordered = goingDown ? res : [...res].reverse();
  const q1 = ordered[Math.floor(ordered.length * 0.20)];
  const mid = ordered[Math.floor(ordered.length * 0.50)];
  const q3 = ordered[Math.floor(ordered.length * 0.80)];
  const openX = (ordered[0].x + ordered[ordered.length - 1].x) * 0.5;

  for (const side of ['{', '}']) {
    const isLeft = side === '{';
    const err = fitCurlyBraceScore(pts, m, side);
    // Verifica la cuspide centrale verso spine e i quarti più vicini al centro/lato aperto
    const cuspOk = isLeft
      ? (mid.x <= m.minX + m.w * 0.30 && openX >= m.maxX - m.w * 0.36 && q1.x > mid.x + m.w * 0.16 && q3.x > mid.x + m.w * 0.16)
      : (mid.x >= m.maxX - m.w * 0.30 && openX <= m.minX + m.w * 0.36 && q1.x < mid.x - m.w * 0.16 && q3.x < mid.x - m.w * 0.16);
    if (cuspOk && err <= 0.095) {
      const renderW = Math.min(Math.max(m.w, Math.min(18, m.h * 0.18)), Math.max(12, m.h * 0.26));
      const renderX = m.cx - renderW * 0.5;
      candidates.push({
        id: isLeft ? 'brace_left' : 'brace_right',
        symbol: side,
        label: `Parentesi graffa ${side}`,
        icon: side,
        score: err * 0.90,
        points: evalUnitCurve(buildCurlyBraceUnit(side), renderX, m.minY, renderW, m.h)
      });
    }
  }

  for (const side of ['(', ')']) {
    const isLeft = side === '(';
    const err = fitParenScore(pts, m, side);
    const arcOk = isLeft
      ? (mid.x <= m.minX + m.w * 0.25 && openX >= m.maxX - m.w * 0.30 && q1.x <= openX - m.w * 0.42 && q3.x <= openX - m.w * 0.42)
      : (mid.x >= m.maxX - m.w * 0.25 && openX <= m.minX + m.w * 0.30 && q1.x >= openX + m.w * 0.42 && q3.x >= openX + m.w * 0.42);
    if (arcOk && err <= 0.080) {
      const renderW = Math.min(Math.max(m.w, Math.min(12, m.h * 0.12)), Math.max(8, m.h * 0.175));
      const renderX = m.cx - renderW * 0.5;
      candidates.push({
        id: isLeft ? 'paren_left' : 'paren_right',
        symbol: side,
        label: `Parentesi tonda ${side}`,
        icon: side,
        score: err,
        points: evalUnitCurve(buildRoundParenRenderUnit(side), renderX, m.minY, renderW, m.h)
      });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0];
}

// ------------------------------------------------------------
// Riconoscitori lettere greche a 1 tratto
// ------------------------------------------------------------

function _scoreSeqChamfer(normUser, normRev, tpl, { allowReverse = false, chamferOnly = false, seqWeight = 0.52 } = {}) {
  const dChamfer = chamferBoxDistance(normUser, tpl);
  if (chamferOnly) return dChamfer;
  const dFwd = normalizedRmsDistance(normUser, tpl);
  const dRev = allowReverse ? normalizedRmsDistance(normRev, tpl) : Infinity;
  const dSeq = Math.min(dFwd, dRev);
  return dSeq * seqWeight + dChamfer * (1 - seqWeight);
}

function _bestDistractorScore(normUser, normRev) {
  let best = Infinity;
  for (let i = 0; i < LATIN_DIGIT_DISTRACTORS.length; i++) {
    const d = LATIN_DIGIT_DISTRACTORS[i];
    const sSeq = _scoreSeqChamfer(normUser, normRev, d.pts, { allowReverse: true, chamferOnly: false });
    if (sSeq < best) best = sSeq;
  }
  return best;
}

export function recognizeGreekSingleStroke(pts) {
  if (!Array.isArray(pts) || pts.length < 6) return null;
  const m = computeMetrics(pts);
  if (m.diag < 14 || m.diag > 280) return null;
  if (m.diag < 20 && m.pathLen < m.diag * 1.85) return null;
  if (m.w < 7 || m.h < 7) return null;

  const aspectWH = m.w / Math.max(m.h, 1);
  const res = resamplePath(pts, TEMPLATE_SAMPLES);
  const normUser = normalizeUnitBox(res, TEMPLATE_SAMPLES);
  const normRev = [...normUser].reverse();
  const aspectUser = normalizeAspectCloud(pts, CLOUD_SAMPLES);
  const hasRealCross = hasSelfIntersection(res);
  const selfCross = hasRealCross || hasNearSelfTouch(normUser, 12, 0.12);

  const p0 = pts[0];
  const pEnd = pts[pts.length - 1];
  const rel0 = { x: (p0.x - m.minX) / m.w, y: (p0.y - m.minY) / m.h };
  const relEnd = { x: (pEnd.x - m.minX) / m.w, y: (pEnd.y - m.minY) / m.h };
  const closureRatio = Math.hypot(pEnd.x - p0.x, pEnd.y - p0.y) / Math.max(m.pathLen, 1);
  const interiorPts = normUser.filter(p => p.x >= 0.28 && p.x <= 0.72 && p.y >= 0.30 && p.y <= 0.70);

  // Calcola una sola volta lo score contro tutti i distrattori latini/cifre
  const distractorBest = _bestDistractorScore(normUser, normRev);
  let refDistractorBest = Infinity;
  for (let i = 0; i < REFERENCE_DISTRACTOR_CLOUDS.length; i++) {
    const dc = symPointCloudDistance(aspectUser, REFERENCE_DISTRACTOR_CLOUDS[i]);
    if (dc < refDistractorBest) refDistractorBest = dc;
  }

  const candidates = [];

  // 1. Δ (Delta maiuscola a base orizzontale)
  if (m.diag >= 20 && aspectWH >= 0.55 && aspectWH <= 1.85 && closureRatio <= 0.18) {
    const basePts = pts.filter(p => p.y >= m.maxY - m.h * 0.18);
    const apexPts = pts.filter(p => p.y <= m.minY + m.h * 0.20);
    if (basePts.length >= 2 && apexPts.length >= 1) {
      let minBx = Infinity, maxBx = -Infinity;
      for (const p of basePts) {
        if (p.x < minBx) minBx = p.x;
        if (p.x > maxBx) maxBx = p.x;
      }
      const apexMidX = apexPts.reduce((acc, p) => acc + p.x, 0) / apexPts.length;
      if ((maxBx - minBx) >= m.w * 0.65 && Math.abs(apexMidX - m.cx) <= m.w * 0.24) {
        const triVerts = [
          { x: m.cx, y: m.minY },
          { x: m.maxX, y: m.maxY },
          { x: m.minX, y: m.maxY },
          { x: m.cx, y: m.minY }
        ];
        let sumSq = 0;
        for (const p of pts) {
          const d0 = distSqPointToSegment(p.x, p.y, triVerts[0].x, triVerts[0].y, triVerts[1].x, triVerts[1].y);
          const d1 = distSqPointToSegment(p.x, p.y, triVerts[1].x, triVerts[1].y, triVerts[2].x, triVerts[2].y);
          const d2 = distSqPointToSegment(p.x, p.y, triVerts[2].x, triVerts[2].y, triVerts[0].x, triVerts[0].y);
          sumSq += Math.min(d0, d1, d2);
        }
        const rmsRel = Math.sqrt(sumSq / pts.length) / m.diag;
        if (rmsRel <= 0.078) {
          candidates.push({
            id: 'delta_upper',
            symbol: 'Δ',
            label: 'Lettera greca: Δ',
            icon: 'Δ',
            score: rmsRel,
            skipDistractorMargin: true,
            points: buildCornerPolyline(triVerts, 5)
          });
        }
      }
    }
  }

  // Helper stile $Q/$P con peso direzione + Chamfer + nuvola di punti di riferimento e margine sui distrattori latini
  const tryTemplate = (key, maxDist, cfg) => {
    if (m.diag < (cfg.minDiag || 20)) return;
    if (aspectWH < cfg.minAspect || aspectWH > cfg.maxAspect) return;
    if (cfg.check && !cfg.check()) return;
    const variants = GREEK_UNIT_TEMPLATE_VARIANTS[key] || [GREEK_UNIT_TEMPLATES[key]];
    const renderTpl = GREEK_UNIT_TEMPLATES[key];
    let bestDist = Infinity;

    for (const tpl of variants) {
      const score = _scoreSeqChamfer(normUser, normRev, tpl, {
        allowReverse: Boolean(cfg.allowReverse),
        chamferOnly: Boolean(cfg.chamferOnly),
        seqWeight: cfg.seqWeight ?? 0.52
      });
      if (score < bestDist) bestDist = score;
    }

    let bestCloud = Infinity;
    const refClouds = GREEK_REFERENCE_CLOUDS[key];
    if (refClouds && refClouds.length > 0) {
      for (let i = 0; i < refClouds.length; i++) {
        const dCloud = symPointCloudDistance(aspectUser, refClouds[i]);
        if (dCloud < bestCloud) bestCloud = dCloud;
      }
      // Se la geometria topologica è confermata e la nuvola di riferimento $P matcha bene,
      // attenua lievemente penalità di sfasamento temporale lungo la sequenza.
      if (bestCloud < 0.095) {
        bestDist = Math.min(bestDist, bestDist * 0.62 + bestCloud * 0.42);
      }
    }

    if (bestDist <= maxDist || (cfg.maxCloud && bestCloud <= cfg.maxCloud)) {
      const effectiveScore = cfg.chamferOnly ? bestDist * 1.25 : Math.min(bestDist, bestCloud <= (cfg.maxCloud || 0) ? bestCloud * 1.35 : bestDist);
      const refCloudBeatsDistractors = Number.isFinite(bestCloud) && (refDistractorBest - bestCloud >= 0.012);
      candidates.push({
        id: key,
        symbol: cfg.symbol,
        label: `Lettera greca: ${cfg.symbol}`,
        icon: cfg.symbol,
        score: effectiveScore,
        chamferOnly: Boolean(cfg.chamferOnly),
        refCloudBeatsDistractors,
        points: cfg.build ? cfg.build() : evalUnitCurve(renderTpl, m.minX, m.minY, m.w, m.h)
      });
    }
  };

  // α: ansa aperta in basso/destra con incrocio reale o strettoia netta sulla linguetta alta (rifiuta 'a' corsiva non incrociata e cerchi)
  const hasRightPinch = hasNearSelfTouch(normUser, 8, 0.092);
  const alphaCrossOrPinch = hasRealCross || (closureRatio >= 0.14 && hasRightPinch && rel0.y <= 0.24 && rel0.x >= 0.48);
  const alphaCloseWithRealCross = hasRealCross && closureRatio >= 0.025 && rel0.x >= 0.44 && relEnd.x >= 0.44;
  tryTemplate('alpha', 0.152, {
    symbol: 'α',
    minDiag: 14,
    minAspect: 0.40,
    maxAspect: 2.25,
    allowReverse: true,
    seqWeight: 0.36,
    maxCloud: 0.080,
    check: () => alphaCrossOrPinch && (
      alphaCloseWithRealCross ||
      (closureRatio >= 0.08 && (
        (rel0.x >= 0.40 && relEnd.x >= 0.42) ||
        (relEnd.x >= 0.48 && relEnd.y >= 0.50)
      ))
    )
  });

  // β: stelo verticale/inclinato a sinistra (dal basso, dall'alto o da metà) + due pance a destra con strozzatura centrale
  // e prolungamento inferiore netto dello stelo sotto entrambe le pance (rifiuta la 'B' maiuscola).
  tryTemplate('beta', 0.148, {
    symbol: 'β',
    minDiag: 16,
    minAspect: 0.28,
    maxAspect: 1.15,
    allowReverse: false,
    seqWeight: 0.30,
    maxCloud: 0.078,
    check: () => {
      if (m.h < m.w * 0.85 || rel0.x > 0.45) return false;
      // Verifica spina dorsale continua sul lato sinistro
      const hasStemUpper = normUser.some(p => p.x <= 0.34 && p.y >= 0.10 && p.y <= 0.46);
      const hasStemLower = normUser.some(p => p.x <= 0.34 && p.y >= 0.54 && p.y <= 0.94);
      if (!hasStemUpper || !hasStemLower) return false;
      // Verifica due pance distinte (superiore poi inferiore) e strozzatura intermedia
      let upperMaxX = -1, upperIdx = -1;
      let lowerMaxX = -1, lowerIdx = -1;
      for (let i = 0; i < normUser.length; i++) {
        const p = normUser[i];
        if (p.y >= 0.04 && p.y <= 0.46 && p.x > upperMaxX) {
          upperMaxX = p.x;
          upperIdx = i;
        }
        if (p.y >= 0.50 && p.y <= 0.95 && p.x > lowerMaxX) {
          lowerMaxX = p.x;
          lowerIdx = i;
        }
      }
      if (upperMaxX < 0.56 || lowerMaxX < 0.56 || upperIdx < 0 || lowerIdx <= upperIdx) return false;
      let minWaistX = Infinity;
      let waistIdx = upperIdx;
      for (let i = upperIdx; i <= lowerIdx; i++) {
        if (normUser[i].x < minWaistX) {
          minWaistX = normUser[i].x;
          waistIdx = i;
        }
      }
      // La β richiede il gambo sinistro che fuoriesce chiaramente sotto la pancia inferiore (la 'B' maiuscola appoggia sulla stessa base)
      let stemBotRelY = -1;
      for (let i = 0; i < upperIdx; i++) {
        if (normUser[i].x <= 0.42 && normUser[i].y > stemBotRelY) {
          stemBotRelY = normUser[i].y;
        }
      }
      let lowerBellyBotRelY = -1;
      for (let i = waistIdx + 1; i < normUser.length; i++) {
        if (normUser[i].y > lowerBellyBotRelY) {
          lowerBellyBotRelY = normUser[i].y;
        }
      }
      if (stemBotRelY < 0.88 || lowerBellyBotRelY < 0 || lowerBellyBotRelY >= 0.96 || (stemBotRelY - lowerBellyBotRelY) < 0.055) {
        return false;
      }
      if (rel0.y <= 0.24 && relEnd.y >= 0.88 && relEnd.x <= 0.28 && minWaistX <= 0.24) return false;
      return minWaistX <= 0.80 && minWaistX <= Math.min(upperMaxX, lowerMaxX) - 0.10;
    }
  });

  // γ: occhiello stretto in basso con incrocio chiaro e due rami in alto
  tryTemplate('gamma', 0.128, {
    symbol: 'γ',
    minAspect: 0.42,
    maxAspect: 1.65,
    allowReverse: true,
    check: () => selfCross && rel0.y <= 0.42 && relEnd.y <= 0.42 && Math.abs(relEnd.x - rel0.x) >= 0.36
  });

  // δ: pancia inferiore + risalita ad S con ricciolo in alto a destra
  tryTemplate('deltaLower', 0.132, {
    symbol: 'δ',
    minAspect: 0.38,
    maxAspect: 1.32,
    allowReverse: false,
    check: () => closureRatio >= 0.16 && relEnd.y <= 0.32 && relEnd.x >= 0.48 && rel0.y >= 0.28
  });

  // ε: doppia C aperta a destra (con rientranza centrale ben pronunciata)
  tryTemplate('epsilon', 0.122, {
    symbol: 'ε',
    minAspect: 0.38,
    maxAspect: 1.28,
    allowReverse: true,
    check: () => {
      if (closureRatio < 0.24 || rel0.x < 0.48 || relEnd.x < 0.48) return false;
      const midPts = res.slice(Math.floor(TEMPLATE_SAMPLES * 0.32), Math.floor(TEMPLATE_SAMPLES * 0.68));
      const maxMidX = Math.max(...midPts.map(p => (p.x - m.minX) / m.w));
      return maxMidX >= 0.48;
    }
  });

  // ζ: zeta corsiva (con coda curva in basso, non Z spigolosa)
  tryTemplate('zeta', 0.132, {
    symbol: 'ζ',
    minAspect: 0.34,
    maxAspect: 1.22,
    allowReverse: false,
    check: () => rel0.y <= 0.28 && relEnd.y >= 0.72
  });

  // θ a 1 tratto: ovale completo + barra orizzontale centrale interna
  tryTemplate('theta', 0.095, {
    symbol: 'θ',
    minAspect: 0.46,
    maxAspect: 1.48,
    chamferOnly: true,
    check: () => {
      if (interiorPts.length < 3) return false;
      const endpointNearBar = Math.abs(relEnd.y - 0.5) <= 0.24 || Math.abs(rel0.y - 0.5) <= 0.24;
      if (!endpointNearBar && closureRatio > 0.20) return false;
      const hasTopArc = normUser.some(p => p.y <= 0.14 && p.x >= 0.24 && p.x <= 0.76);
      const hasBotArc = normUser.some(p => p.y >= 0.86 && p.x >= 0.24 && p.x <= 0.76);
      const hasLeftArc = normUser.some(p => p.x <= 0.16 && p.y >= 0.24 && p.y <= 0.76);
      const hasRightArc = normUser.some(p => p.x >= 0.84 && p.y >= 0.24 && p.y <= 0.76);
      if (!hasTopArc || !hasBotArc || !hasLeftArc || !hasRightArc) return false;
      // Richiede una corsa orizzontale contigua nella fascia centrale y ≈ 0.5
      let maxRunSpan = 0;
      let runMinX = Infinity, runMaxX = -Infinity;
      for (const p of normUser) {
        if (Math.abs(p.y - 0.5) <= 0.16) {
          if (p.x < runMinX) runMinX = p.x;
          if (p.x > runMaxX) runMaxX = p.x;
          const span = runMaxX - runMinX;
          if (span > maxRunSpan) maxRunSpan = span;
        } else {
          runMinX = Infinity;
          runMaxX = -Infinity;
        }
      }
      return maxRunSpan >= 0.52;
    },
    build: () => {
      const rx = m.w * 0.48;
      const ry = m.h * 0.48;
      const oval = sampleEllipse(m.cx, m.cy, rx, ry, 36, Math.PI, Math.PI * 3);
      return [...oval, ...buildCornerPolyline([{ x: m.cx - rx, y: m.cy }, { x: m.cx + rx, y: m.cy }], 5)];
    }
  });

  // λ a 1 tratto: stelo diagonale + gamba sinistra
  tryTemplate('lambda', 0.125, {
    symbol: 'λ',
    minAspect: 0.42,
    maxAspect: 1.55,
    allowReverse: true,
    check: () => (
      (rel0.y <= 0.28 && relEnd.y >= 0.70 && relEnd.x <= 0.44) ||
      (rel0.y >= 0.70 && rel0.x <= 0.44 && relEnd.y >= 0.70 && relEnd.x >= 0.60)
    )
  });

  // μ a 1 tratto: gambetta lunga sinistra + U + codina destra
  tryTemplate('mu', 0.130, {
    symbol: 'μ',
    minAspect: 0.48,
    maxAspect: 1.85,
    allowReverse: false,
    check: () => rel0.x <= 0.34 && relEnd.x >= 0.62 && (rel0.y >= 0.62 || rel0.y <= 0.30)
  });

  // π a 1 tratto: tetto alto piatto + 2 gambe verticali distinte
  tryTemplate('pi', 0.132, {
    symbol: 'π',
    minAspect: 0.55,
    maxAspect: 2.05,
    allowReverse: true,
    check: () => {
      if (closureRatio < 0.16) return false;
      const hasBottomCenterBridge = normUser.some(p => p.x >= 0.34 && p.x <= 0.66 && p.y >= 0.82);
      if (hasBottomCenterBridge) return false;
      const topPts = normUser.filter(p => p.y <= 0.28);
      if (topPts.length < 5) return false;
      const minTopX = Math.min(...topPts.map(p => p.x));
      const maxTopX = Math.max(...topPts.map(p => p.x));
      const hasLeftLeg = normUser.some(p => p.x <= 0.42 && p.y >= 0.70);
      const hasRightLeg = normUser.some(p => p.x >= 0.58 && p.y >= 0.70);
      return (maxTopX - minTopX) >= 0.64 && hasLeftLeg && hasRightLeg;
    }
  });

  // σ: cerchio/ovale chiuso + coda orizzontale netta in alto a destra
  tryTemplate('sigmaLower', 0.125, {
    symbol: 'σ',
    minAspect: 0.55,
    maxAspect: 1.75,
    allowReverse: false,
    check: () => {
      const topRight = normUser.filter(p => p.y <= 0.32 && p.x >= 0.76);
      const leftBelly = normUser.some(p => p.x <= 0.18 && p.y >= 0.34 && p.y <= 0.82);
      return leftBelly && topRight.length >= 3 && ((relEnd.y <= 0.34 && relEnd.x >= 0.72) || (rel0.y <= 0.34 && rel0.x >= 0.72));
    }
  });

  // φ a 1 tratto: barra verticale centrale + ovale attorno
  tryTemplate('phi', 0.095, {
    symbol: 'φ',
    minAspect: 0.45,
    maxAspect: 1.55,
    chamferOnly: true,
    check: () => {
      if (interiorPts.length < 3) return false;
      const hasLeftRim = normUser.some(p => p.x <= 0.16 && p.y >= 0.25 && p.y <= 0.75);
      const hasRightRim = normUser.some(p => p.x >= 0.84 && p.y >= 0.25 && p.y <= 0.75);
      if (!hasLeftRim || !hasRightRim) return false;
      let maxRunSpan = 0;
      let runMinY = Infinity, runMaxY = -Infinity;
      for (const p of normUser) {
        if (Math.abs(p.x - 0.5) <= 0.16) {
          if (p.y < runMinY) runMinY = p.y;
          if (p.y > runMaxY) runMaxY = p.y;
          const span = runMaxY - runMinY;
          if (span > maxRunSpan) maxRunSpan = span;
        } else {
          runMinY = Infinity;
          runMaxY = -Infinity;
        }
      }
      return maxRunSpan >= 0.66;
    }
  });

  // ψ a 1 tratto: coppa U + asta verticale centrale
  tryTemplate('psi', 0.132, {
    symbol: 'ψ',
    minAspect: 0.52,
    maxAspect: 1.85,
    allowReverse: false,
    check: () => (
      (rel0.x <= 0.32 && rel0.y <= 0.38 && relEnd.y >= 0.72 && relEnd.x >= 0.30 && relEnd.x <= 0.70) ||
      (rel0.y <= 0.24 && rel0.x >= 0.34 && rel0.x <= 0.66 && relEnd.y <= 0.40 && (relEnd.x <= 0.32 || relEnd.x >= 0.68))
    )
  });

  // ω: doppia U morbida con picco centrale evidente
  tryTemplate('omegaLower', 0.122, {
    symbol: 'ω',
    minAspect: 0.72,
    maxAspect: 2.35,
    allowReverse: true,
    check: () => {
      if (closureRatio < 0.25) return false;
      const midPts = normUser.slice(Math.floor(TEMPLATE_SAMPLES * 0.34), Math.floor(TEMPLATE_SAMPLES * 0.66));
      const minMidY = Math.min(...midPts.map(p => p.y));
      return rel0.y <= 0.40 && relEnd.y <= 0.40 && minMidY <= 0.68;
    }
  });

  // Ω: ferro di cavallo + 2 piedini orizzontali in basso
  tryTemplate('omegaUpper', 0.128, {
    symbol: 'Ω',
    minAspect: 0.60,
    maxAspect: 1.85,
    allowReverse: true,
    check: () => rel0.x <= 0.34 && rel0.y >= 0.68 && relEnd.x >= 0.66 && relEnd.y >= 0.68
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.score - b.score);
  const best = candidates[0];

  // Rifiuto per competizione: se il tratto assomiglia quanto o più a un carattere latino / cifra
  // (margine richiesto >= 0.012 rispetto al miglior distrattore), lascia intatto il testo libero.
  // Il cloud $P sblocca solo i quasi-pareggi di rapporto d'aspetto, mai se un distrattore vince nettamente in sequenza.
  const canUseRefCloudBypass = best.refCloudBeatsDistractors && best.score <= distractorBest;
  if (!best.skipDistractorMargin && !canUseRefCloudBypass && Number.isFinite(distractorBest)) {
    const margin = distractorBest - best.score;
    if (margin < 0.012 || best.score > distractorBest * 0.89) {
      return null;
    }
  }

  return best;
}

// ------------------------------------------------------------
// Riconoscimento lettere greche multi-tratto (θ, φ, ψ, π, λ)
// ------------------------------------------------------------

function isStraightBar(pts, { minLen = 12, maxRmsFactor = 0.11, minPathRatio = 0.85 } = {}) {
  if (!Array.isArray(pts) || pts.length < 2) return null;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < minLen) return null;
  let pathLen = 0;
  for (let i = 1; i < pts.length; i++) {
    pathLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  if (len / Math.max(pathLen, 1) < minPathRatio) return null;
  if (pts.length >= 3) {
    let sumSq = 0;
    for (let i = 0; i < pts.length; i++) {
      sumSq += distSqPointToSegment(pts[i].x, pts[i].y, a.x, a.y, b.x, b.y);
    }
    const rms = Math.sqrt(sumSq / pts.length);
    if (rms > Math.max(4.0, len * maxRmsFactor)) return null;
  }
  const m = computeMetrics(pts);
  const angleDeg = Math.atan2(Math.abs(dy), Math.abs(dx)) * 180 / Math.PI;
  return { a, b, len, angleDeg, ...m };
}

function isClosedOvalStroke(pts) {
  if (!Array.isArray(pts) || pts.length < 8) return null;
  const m = computeMetrics(pts);
  if (m.diag < 16 || m.diag > 280 || m.w < 9 || m.h < 9) return null;
  const aspect = m.w / m.h;
  if (aspect < 0.38 || aspect > 2.35) return null;
  const closure = Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y);
  if (closure / Math.max(m.pathLen, 1) > 0.28) return null;

  const rx = m.w * 0.5;
  const ry = m.h * 0.5;
  let errSum = 0;
  for (const p of pts) {
    const r = Math.hypot((p.x - m.cx) / rx, (p.y - m.cy) / ry);
    errSum += (r - 1) ** 2;
  }
  const rmsEll = Math.sqrt(errSum / pts.length);
  if (rmsEll > 0.32) return null;
  return { ...m, rx, ry };
}

function isUCupStroke(pts) {
  if (!Array.isArray(pts) || pts.length < 6) return null;
  const m = computeMetrics(pts);
  if (m.diag < 16 || m.diag > 280 || m.w < 10 || m.h < 9) return null;
  const p0 = pts[0];
  const p1 = pts[pts.length - 1];
  const topThresh = m.minY + m.h * 0.42;
  if (p0.y > topThresh || p1.y > topThresh) return null;
  if (Math.abs(p1.x - p0.x) < m.w * 0.48) return null;
  // Il punto più basso deve trovarsi nella zona centrale
  let lowest = pts[0];
  for (const p of pts) if (p.y > lowest.y) lowest = p;
  if (Math.abs(lowest.x - m.cx) > m.w * 0.34) return null;
  return m;
}

function _matchThetaGeometry(oval, bar) {
  if (!oval || !bar || bar.angleDeg > 20) return false;
  if (Math.abs(bar.cy - oval.cy) > oval.h * 0.22) return false;
  if (bar.minX > oval.cx - oval.w * 0.18 || bar.maxX < oval.cx + oval.w * 0.18) return false;
  if (bar.w < oval.w * 0.55 || bar.w > oval.w * 1.38) return false;
  return true;
}

function _matchPhiGeometry(oval, bar) {
  if (!oval || !bar || bar.angleDeg < 68) return false;
  if (Math.abs(bar.cx - oval.cx) > oval.w * 0.22) return false;
  if (bar.minY > oval.cy - oval.h * 0.18 || bar.maxY < oval.cy + oval.h * 0.18) return false;
  if (bar.h < oval.h * 0.72 || bar.h > oval.h * 2.15) return false;
  return true;
}

function _matchPsiGeometry(ucup, bar) {
  if (!ucup || !bar || bar.angleDeg < 68) return false;
  if (Math.abs(bar.cx - ucup.cx) > ucup.w * 0.22) return false;
  if (bar.maxY < ucup.maxY - 2) return false;
  if (bar.minY > ucup.minY + ucup.h * 0.32) return false;
  return true;
}

function _matchPiTriple(roof, legA, legB) {
  if (!roof || roof.angleDeg > 18 || roof.w < 16) return null;
  if (!legA || legA.angleDeg < 66 || !legB || legB.angleDeg < 66) return null;
  for (const leg of [legA, legB]) {
    if (leg.cx < roof.minX - 6 || leg.cx > roof.maxX + 6) return null;
    if (Math.abs(leg.minY - roof.cy) > Math.max(12, roof.w * 0.36)) return null;
    if (leg.maxY <= roof.cy + 10) return null;
  }
  const sep = Math.abs(legA.cx - legB.cx);
  if (sep < roof.w * 0.26 || sep > roof.w * 0.94) return null;
  const hRatio = Math.min(legA.h, legB.h) / Math.max(legA.h, legB.h);
  if (hRatio < 0.58) return null;

  const leftLeg = legA.cx < legB.cx ? legA : legB;
  const rightLeg = legA.cx < legB.cx ? legB : legA;
  const roofY = roof.cy;
  const footY = Math.max(leftLeg.maxY, rightLeg.maxY);
  const legSpread = rightLeg.cx - leftLeg.cx;
  const overhang = Math.max(5, Math.min(14, legSpread * 0.28));
  const roofX0 = Math.min(roof.minX, leftLeg.cx - overhang);
  const roofX1 = Math.max(roof.maxX, rightLeg.cx + overhang);

  return {
    leftLeg,
    rightLeg,
    leftPoints: buildCornerPolyline([{ x: leftLeg.cx, y: roofY }, { x: leftLeg.cx, y: footY }], 5),
    rightPoints: buildCornerPolyline([{ x: rightLeg.cx, y: roofY }, { x: rightLeg.cx, y: footY }], 5),
    roofPoints: buildCornerPolyline([{ x: roofX0, y: roofY }, { x: roofX1, y: roofY }], 5)
  };
}

function _matchLambdaGeometry(mainBar, slashBar) {
  if (!mainBar || !slashBar) return null;
  if (mainBar.angleDeg < 32 || mainBar.angleDeg > 78 || mainBar.len < 22) return null;
  if (slashBar.angleDeg < 32 || slashBar.angleDeg > 78 || slashBar.len < 14) return null;

  const mainTop = (mainBar.b.y - mainBar.a.y) >= 0 ? mainBar.a : mainBar.b;
  const mainBot = (mainBar.b.y - mainBar.a.y) >= 0 ? mainBar.b : mainBar.a;
  if (mainBot.x <= mainTop.x + 6) return null;

  const slashTop = (slashBar.b.y - slashBar.a.y) >= 0 ? slashBar.a : slashBar.b;
  const slashBot = (slashBar.b.y - slashBar.a.y) >= 0 ? slashBar.b : slashBar.a;
  if (slashBot.x >= slashTop.x - 5) return null;

  const dMidSq = distSqPointToSegment(slashTop.x, slashTop.y, mainTop.x, mainTop.y, mainBot.x, mainBot.y);
  const tol = Math.max(9, mainBar.len * 0.16);
  if (dMidSq > tol * tol) return null;

  const vx = mainBot.x - mainTop.x;
  const vy = mainBot.y - mainTop.y;
  const tProj = ((slashTop.x - mainTop.x) * vx + (slashTop.y - mainTop.y) * vy) / (vx * vx + vy * vy);
  if (tProj < 0.28 || tProj > 0.68) return null;

  const junction = {
    x: mainTop.x + vx * tProj,
    y: mainTop.y + vy * tProj
  };
  if (slashBot.y < junction.y + mainBar.h * 0.30) return null;

  return {
    mainPoints: buildCornerPolyline([mainTop, mainBot], 5),
    slashPoints: buildCornerPolyline([junction, slashBot], 5)
  };
}

function isBetaDoubleBelliesStroke(pts) {
  if (!Array.isArray(pts) || pts.length < 8) return null;
  const m = computeMetrics(pts);
  if (m.diag < 16 || m.diag > 280 || m.w < 7 || m.h < 14) return null;
  const aspect = m.w / Math.max(m.h, 1);
  if (aspect < 0.22 || aspect > 1.08) return null;

  const res = resamplePath(pts, 36);
  const norm = normalizeUnitBox(res, 36);
  const p0 = norm[0];
  const pEnd = norm[norm.length - 1];
  // La curva a doppia pancia inizia in alto e finisce in basso a sinistra/centro (oppure inversa)
  const topToBot = p0.y <= 0.34 && pEnd.y >= 0.64;
  const botToTop = p0.y >= 0.64 && pEnd.y <= 0.34;
  if (!topToBot && !botToTop) return null;
  const ordered = topToBot ? norm : [...norm].reverse();
  if (ordered[0].x > 0.56) return null;

  let upperMaxX = -1, upperIdx = -1;
  let lowerMaxX = -1, lowerIdx = -1;
  for (let i = 0; i < ordered.length; i++) {
    const p = ordered[i];
    if (p.y >= 0.05 && p.y <= 0.48 && p.x > upperMaxX) {
      upperMaxX = p.x;
      upperIdx = i;
    }
    if (p.y >= 0.52 && p.y <= 0.95 && p.x > lowerMaxX) {
      lowerMaxX = p.x;
      lowerIdx = i;
    }
  }
  if (upperMaxX < 0.65 || lowerMaxX < 0.65 || upperIdx < 0 || lowerIdx <= upperIdx) return null;
  let minWaistX = Infinity;
  let waistPt = ordered[upperIdx];
  for (let i = upperIdx; i <= lowerIdx; i++) {
    if (ordered[i].x < minWaistX) {
      minWaistX = ordered[i].x;
      waistPt = ordered[i];
    }
  }
  if (minWaistX > 0.62 || minWaistX > Math.min(upperMaxX, lowerMaxX) - 0.14) return null;

  const rawOrdered = topToBot ? pts : [...pts].reverse();
  return {
    ...m,
    startPt: rawOrdered[0],
    endPt: rawOrdered[rawOrdered.length - 1],
    waistX: m.minX + waistPt.x * m.w,
    waistY: m.minY + waistPt.y * m.h
  };
}

function _matchBetaTwoStroke(stemBar, bellies) {
  if (!stemBar || !bellies || stemBar.angleDeg < 60) return null;
  if (stemBar.h < 18 || bellies.h < stemBar.h * 0.52 || bellies.h > stemBar.h * 1.25) return null;

  // Stelo sul lato sinistro e attaccato/adiacente alle pance (rifiuta cifre separate come "1 3")
  const stemTopY = Math.min(stemBar.a.y, stemBar.b.y);
  const stemBotY = Math.max(stemBar.a.y, stemBar.b.y);
  const stemTopX = stemBar.a.y <= stemBar.b.y ? stemBar.a.x : stemBar.b.x;
  const stemBotX = stemBar.a.y <= stemBar.b.y ? stemBar.b.x : stemBar.a.x;
  const stemXAtY = (y) => {
    const span = Math.max(1, stemBotY - stemTopY);
    const t = Math.max(0, Math.min(1, (y - stemTopY) / span));
    return stemTopX + (stemBotX - stemTopX) * t;
  };

  if (bellies.maxX <= stemBar.cx + Math.max(10, stemBar.h * 0.24)) return null;
  if (bellies.minY < stemTopY - stemBar.h * 0.18) return null;
  if (bellies.maxY > stemBotY + stemBar.h * 0.20) return null;
  // Nella β a 2 tratti lo stelo sporge nettamente sotto i due rigonfiamenti (altrimenti è una 'B' maiuscola)
  const bottomProtrusion = stemBotY - bellies.maxY;
  if (bottomProtrusion < Math.max(3.2, stemBar.h * 0.085)) return null;

  const attachTol = Math.max(10, bellies.w * 0.42);
  const distStart = Math.abs(bellies.startPt.x - stemXAtY(bellies.startPt.y));
  const distEnd = Math.abs(bellies.endPt.x - stemXAtY(bellies.endPt.y));
  const distWaist = Math.abs(bellies.waistX - stemXAtY(bellies.waistY));
  // Almeno la partenza in alto e o la vita o il ritorno in basso devono appoggiarsi allo stelo
  if (distStart > attachTol) return null;
  if (distEnd > attachTol * 1.35 && distWaist > attachTol * 1.25) return null;

  const topY = Math.min(stemTopY, bellies.minY);
  const botY = stemBotY;
  const xLeft = Math.min(stemTopX, stemBotX);
  const xRight = bellies.maxX;
  const boxW = Math.max(10, xRight - xLeft);
  const boxH = Math.max(18, botY - topY);

  const stemPoints = buildCornerPolyline([
    { x: xLeft + boxW * 0.04, y: botY },
    { x: xLeft + boxW * 0.18, y: topY + boxH * 0.18 }
  ], 5);
  const topBelly = sampleCubicBezier(
    { x: xLeft + boxW * 0.18, y: topY + boxH * 0.18 },
    { x: xLeft + boxW * 0.24, y: topY },
    { x: xLeft + boxW * 0.88, y: topY },
    { x: xLeft + boxW * 0.84, y: topY + boxH * 0.24 },
    14
  );
  const midWaist = sampleCubicBezier(
    { x: xLeft + boxW * 0.84, y: topY + boxH * 0.24 },
    { x: xLeft + boxW * 0.80, y: topY + boxH * 0.40 },
    { x: xLeft + boxW * 0.40, y: topY + boxH * 0.43 },
    { x: xLeft + boxW * 0.36, y: topY + boxH * 0.44 },
    8
  );
  const botBelly = sampleCubicBezier(
    { x: xLeft + boxW * 0.36, y: topY + boxH * 0.44 },
    { x: xLeft + boxW * 0.98, y: topY + boxH * 0.46 },
    { x: xLeft + boxW * 0.98, y: topY + boxH * 0.86 },
    { x: xLeft + boxW * 0.18, y: topY + boxH * 0.78 },
    16
  );
  const bellyPoints = [...topBelly, ...midWaist.slice(1), ...botBelly.slice(1)]
    .map(p => ({ x: p.x, y: p.y, pressure: 0.5 }));

  return { stemPoints, bellyPoints };
}

export function recognizeGreekMultiStroke(newPts, existingStrokes) {
  if (!Array.isArray(newPts) || !Array.isArray(existingStrokes) || existingStrokes.length === 0) {
    return null;
  }

  const lookbackStart = Math.max(0, existingStrokes.length - 3);
  const bar = isStraightBar(newPts, { minLen: 12 });
  const newOval = !bar ? isClosedOvalStroke(newPts) : null;
  const newCup = (!bar && !newOval) ? isUCupStroke(newPts) : null;
  const newBetaBellies = (!bar && !newOval && !newCup) ? isBetaDoubleBelliesStroke(newPts) : null;

  const buildPhiClean = (oval, vBar) => {
    const padY = Math.max(oval.h * 0.22, 6);
    const topY = Math.min(vBar.minY, oval.minY - padY);
    const botY = Math.max(vBar.maxY, oval.maxY + padY);
    return {
      ovalPts: sampleEllipse(oval.cx, oval.cy, oval.rx, oval.ry, 40, 0, Math.PI * 2),
      barPts: buildCornerPolyline([{ x: oval.cx, y: topY }, { x: oval.cx, y: botY }], 5)
    };
  };

  const buildPsiClean = (ucup, vBar) => {
    const cleanCup = sampleCubicBezier(
      { x: ucup.minX, y: ucup.minY },
      { x: ucup.minX, y: ucup.maxY + ucup.h * 0.18 },
      { x: ucup.maxX, y: ucup.maxY + ucup.h * 0.18 },
      { x: ucup.maxX, y: ucup.minY },
      28
    ).map(p => ({ x: p.x, y: p.y, pressure: 0.5 }));
    const topY = Math.min(vBar.minY, ucup.minY - Math.max(4, ucup.h * 0.18));
    const botY = Math.max(vBar.maxY, ucup.maxY + Math.max(6, ucup.h * 0.32));
    return {
      cupPts: cleanCup,
      barPts: buildCornerPolyline([{ x: ucup.cx, y: topY }, { x: ucup.cx, y: botY }], 5)
    };
  };

  // --- Ordine standard β in 2 tratti: stelo esistente + doppia pancia nuova ---
  if (newBetaBellies) {
    for (let i = existingStrokes.length - 1; i >= lookbackStart; i--) {
      const oldBar = isStraightBar(existingStrokes[i]?.points, { minLen: 16 });
      const betaMatch = _matchBetaTwoStroke(oldBar, newBetaBellies);
      if (!betaMatch) continue;
      return {
        id: 'beta_2stroke',
        symbol: 'β',
        label: 'Lettera greca: β',
        icon: 'β',
        updates: [{ strokeIndex: i, points: betaMatch.stemPoints }],
        points: betaMatch.bellyPoints
      };
    }
  }

  // --- Ordine inverso: il tratto appena disegnato è l'ovale o la U ---
  if (newOval) {
    for (let i = existingStrokes.length - 1; i >= lookbackStart; i--) {
      const oldBar = isStraightBar(existingStrokes[i]?.points, { minLen: 12 });
      if (!oldBar) continue;

      if (_matchThetaGeometry(newOval, oldBar)) {
        return {
          id: 'theta_2stroke',
          symbol: 'θ',
          label: 'Lettera greca: θ',
          icon: 'θ',
          updates: [
            {
              strokeIndex: i,
              points: buildCornerPolyline([{ x: newOval.minX, y: newOval.cy }, { x: newOval.maxX, y: newOval.cy }], 5)
            }
          ],
          points: sampleEllipse(newOval.cx, newOval.cy, newOval.rx, newOval.ry, 40, 0, Math.PI * 2)
        };
      }
      if (_matchPhiGeometry(newOval, oldBar)) {
        const clean = buildPhiClean(newOval, oldBar);
        return {
          id: 'phi_2stroke',
          symbol: 'φ',
          label: 'Lettera greca: φ',
          icon: 'φ',
          updates: [{ strokeIndex: i, points: clean.barPts }],
          points: clean.ovalPts
        };
      }
    }
  }

  if (newCup) {
    for (let i = existingStrokes.length - 1; i >= lookbackStart; i--) {
      const oldBar = isStraightBar(existingStrokes[i]?.points, { minLen: 12 });
      if (!oldBar || !_matchPsiGeometry(newCup, oldBar)) continue;
      const clean = buildPsiClean(newCup, oldBar);
      return {
        id: 'psi_2stroke',
        symbol: 'ψ',
        label: 'Lettera greca: ψ',
        icon: 'ψ',
        updates: [{ strokeIndex: i, points: clean.barPts }],
        points: clean.cupPts
      };
    }
  }

  if (!bar) return null;

  // --- Ordine inverso β in 2 tratti: doppia pancia esistente + stelo verticale nuovo ---
  if (bar.angleDeg >= 60 && bar.h >= 18) {
    for (let i = existingStrokes.length - 1; i >= lookbackStart; i--) {
      const oldBellies = isBetaDoubleBelliesStroke(existingStrokes[i]?.points);
      const betaMatch = _matchBetaTwoStroke(bar, oldBellies);
      if (!betaMatch) continue;
      return {
        id: 'beta_2stroke',
        symbol: 'β',
        label: 'Lettera greca: β',
        icon: 'β',
        updates: [{ strokeIndex: i, points: betaMatch.bellyPoints }],
        points: betaMatch.stemPoints
      };
    }
  }

  // --- Ordine standard con barra nuova: θ, φ, ψ ---
  if (bar.angleDeg <= 26) {
    for (let i = existingStrokes.length - 1; i >= lookbackStart; i--) {
      const oval = isClosedOvalStroke(existingStrokes[i]?.points);
      if (!_matchThetaGeometry(oval, bar)) continue;
      return {
        id: 'theta_2stroke',
        symbol: 'θ',
        label: 'Lettera greca: θ',
        icon: 'θ',
        updates: [
          {
            strokeIndex: i,
            points: sampleEllipse(oval.cx, oval.cy, oval.rx, oval.ry, 40, 0, Math.PI * 2)
          }
        ],
        points: buildCornerPolyline([
          { x: oval.minX, y: oval.cy },
          { x: oval.maxX, y: oval.cy }
        ], 5)
      };
    }
  }

  if (bar.angleDeg >= 64) {
    for (let i = existingStrokes.length - 1; i >= lookbackStart; i--) {
      const oval = isClosedOvalStroke(existingStrokes[i]?.points);
      if (_matchPhiGeometry(oval, bar)) {
        const clean = buildPhiClean(oval, bar);
        return {
          id: 'phi_2stroke',
          symbol: 'φ',
          label: 'Lettera greca: φ',
          icon: 'φ',
          updates: [{ strokeIndex: i, points: clean.ovalPts }],
          points: clean.barPts
        };
      }

      const ucup = isUCupStroke(existingStrokes[i]?.points);
      if (_matchPsiGeometry(ucup, bar)) {
        const clean = buildPsiClean(ucup, bar);
        return {
          id: 'psi_2stroke',
          symbol: 'ψ',
          label: 'Lettera greca: ψ',
          icon: 'ψ',
          updates: [{ strokeIndex: i, points: clean.cupPts }],
          points: clean.barPts
        };
      }
    }
  }

  // --- 4. π in 3 tratti (qualsiasi ordine: tetto ultimo OPPURE una gamba per ultima) ---
  if (bar.angleDeg <= 22 && bar.w >= 14) {
    const legCands = [];
    for (let i = existingStrokes.length - 1; i >= lookbackStart; i--) {
      const leg = isStraightBar(existingStrokes[i]?.points, { minLen: 12 });
      if (leg && leg.angleDeg >= 60) legCands.push({ idx: i, leg });
    }
    for (let a = 0; a < legCands.length - 1; a++) {
      for (let b = a + 1; b < legCands.length; b++) {
        const match = _matchPiTriple(bar, legCands[a].leg, legCands[b].leg);
        if (!match) continue;
        const leftIsA = legCands[a].leg.cx < legCands[b].leg.cx;
        const leftIdx = leftIsA ? legCands[a].idx : legCands[b].idx;
        const rightIdx = leftIsA ? legCands[b].idx : legCands[a].idx;
        return {
          id: 'pi_3stroke',
          symbol: 'π',
          label: 'Lettera greca: π',
          icon: 'π',
          updates: [
            { strokeIndex: leftIdx, points: match.leftPoints },
            { strokeIndex: rightIdx, points: match.rightPoints }
          ],
          points: match.roofPoints
        };
      }
    }
  } else if (bar.angleDeg >= 60) {
    const roofCands = [];
    const legCands = [];
    for (let i = existingStrokes.length - 1; i >= lookbackStart; i--) {
      const sBar = isStraightBar(existingStrokes[i]?.points, { minLen: 12 });
      if (!sBar) continue;
      if (sBar.angleDeg <= 22 && sBar.w >= 14) roofCands.push({ idx: i, bar: sBar });
      else if (sBar.angleDeg >= 60) legCands.push({ idx: i, leg: sBar });
    }
    for (const rc of roofCands) {
      for (const lc of legCands) {
        const match = _matchPiTriple(rc.bar, bar, lc.leg);
        if (!match) continue;
        const newIsLeft = bar.cx < lc.leg.cx;
        return {
          id: 'pi_3stroke',
          symbol: 'π',
          label: 'Lettera greca: π',
          icon: 'π',
          updates: [
            { strokeIndex: rc.idx, points: match.roofPoints },
            { strokeIndex: lc.idx, points: newIsLeft ? match.rightPoints : match.leftPoints }
          ],
          points: newIsLeft ? match.leftPoints : match.rightPoints
        };
      }
    }
  }

  // --- 5. λ a 2 tratti (qualsiasi ordine tra diagonale `\` e gamba `/`) ---
  if (bar.angleDeg >= 28 && bar.angleDeg <= 80) {
    for (let i = existingStrokes.length - 1; i >= lookbackStart; i--) {
      const oldBar = isStraightBar(existingStrokes[i]?.points, { minLen: 12 });
      if (!oldBar) continue;

      // Ordine A: `\` esistente + `/` nuovo
      const matchA = _matchLambdaGeometry(oldBar, bar);
      if (matchA) {
        return {
          id: 'lambda_2stroke',
          symbol: 'λ',
          label: 'Lettera greca: λ',
          icon: 'λ',
          updates: [{ strokeIndex: i, points: matchA.mainPoints }],
          points: matchA.slashPoints
        };
      }

      // Ordine B: `/` esistente + `\` nuovo
      const matchB = _matchLambdaGeometry(bar, oldBar);
      if (matchB) {
        return {
          id: 'lambda_2stroke',
          symbol: 'λ',
          label: 'Lettera greca: λ',
          icon: 'λ',
          updates: [{ strokeIndex: i, points: matchB.slashPoints }],
          points: matchB.mainPoints
        };
      }
    }
  }

  return null;
}
