/**
 * @module features/render/pencil-grain
 *
 * Motore di resa grafite/pastello per il tool Matita (tile carta,
 * nastro single-pass, scaglie di grafite deterministiche e anteprima).
 */

import {
  computePlatformSegmentSteps,
  prepareSegmentCurve,
  evalSegmentCurveInto
} from './stroke-geometry.js';
import { state } from '../../shared/core/state.js';
import { parseHexRgb } from './canvas-helpers.js';
import { fastHypot } from '../../shared/core/helpers.js';
import { computeTiltNorm } from '../tools/ink-calibration.js';
import { getPenCapabilities } from '../platform/profiles/index.js';
import { createCanvasSurface } from './canvas-factory.js';

const _pencilPtB = { x: 0, y: 0 };
const _pencilSegCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };
const _graphiteTileCache = new Map();

export function computeStrokeSeed(stroke) {
  const p0 = stroke?.points && stroke.points[0];
  if (!p0) return 0x5F3759DF;
  return (((p0.x * 100) | 0) ^ ((p0.y * 100) | 0) ^ (((stroke.size || 0) * 97) | 0) ^ 0x5F3759DF) >>> 0;
}

function _getGraphiteTileCanvas(hexColor) {
  const key = (hexColor || '#000000').toLowerCase();
  if (_graphiteTileCache.has(key)) return _graphiteTileCache.get(key);

  const size = 96;
  const canvas = createCanvasSurface(size, size);
  if (!canvas) return null;
  const gctx = canvas.getContext('2d');
  if (!gctx) return null;

  const rgb = parseHexRgb(key) || { r: 15, g: 23, b: 42 };
  const img = gctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let h1 = (((x * 374761393) + (y * 668265263)) ^ 0x5bf03635) >>> 0;
      h1 = ((h1 ^ (h1 >> 13)) * 1274126177) >>> 0;
      const fine = ((h1 >>> 24) & 255) / 255;

      const cx = x >> 1;
      const cy = y >> 1;
      let h2 = (((cx * 1597334677) + (cy * 3812015801)) ^ 0x9e3779b9) >>> 0;
      h2 = ((h2 ^ (h2 >> 15)) * 2246822519) >>> 0;
      const coarse = ((h2 >>> 24) & 255) / 255;

      const tooth = 0.5 + 0.25 * Math.sin(x * 0.65 + y * 0.35) + 0.25 * Math.cos(x * 0.38 - y * 0.72);
      const grain = fine * 0.48 + coarse * 0.30 + tooth * 0.22;

      const shaped = Math.pow(grain, 1.35);
      const alpha = Math.round((0.26 + shaped * 0.70) * 255);

      const idx = (y * size + x) * 4;
      data[idx] = rgb.r;
      data[idx + 1] = rgb.g;
      data[idx + 2] = rgb.b;
      data[idx + 3] = alpha;
    }
  }
  gctx.putImageData(img, 0, 0);

  if (_graphiteTileCache.size >= 24) {
    const oldest = _graphiteTileCache.keys().next().value;
    _graphiteTileCache.delete(oldest);
  }
  _graphiteTileCache.set(key, canvas);
  return canvas;
}

function _graphitePatternFor(ctx, resolvedColor) {
  const tile = _getGraphiteTileCanvas(resolvedColor);
  if (!tile) return null;
  try { return ctx.createPattern(tile, 'repeat'); } catch { return null; }
}

function _traceSinglePassRibbon(ctx, spine) {
  const m = spine.length;
  if (m === 0) return;
  if (m === 1) {
    const s = spine[0];
    ctx.beginPath();
    ctx.arc(s.x, s.y, Math.max(s.w, 0.8) * 0.5, 0, Math.PI * 2);
    return;
  }

  const leftX = new Float32Array(m);
  const leftY = new Float32Array(m);
  const rightX = new Float32Array(m);
  const rightY = new Float32Array(m);

  let lastNx = 0, lastNy = 1;
  for (let i = 0; i < m; i++) {
    const prev = spine[i > 0 ? i - 1 : 0];
    const next = spine[i < m - 1 ? i + 1 : m - 1];
    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const tLen = fastHypot(tx, ty);
    let nx = lastNx, ny = lastNy;
    if (tLen > 0.01) {
      nx = -ty / tLen;
      ny = tx / tLen;
      lastNx = nx;
      lastNy = ny;
    }
    const hw = Math.max(spine[i].w, 0.8) * 0.5;
    leftX[i] = spine[i].x + nx * hw;
    leftY[i] = spine[i].y + ny * hw;
    rightX[i] = spine[i].x - nx * hw;
    rightY[i] = spine[i].y - ny * hw;
  }

  ctx.beginPath();
  ctx.moveTo(leftX[0], leftY[0]);
  for (let i = 1; i < m; i++) {
    ctx.lineTo(leftX[i], leftY[i]);
  }
  const tail = spine[m - 1];
  const tailPrev = spine[m - 2];
  const endAng = Math.atan2(tail.y - tailPrev.y, tail.x - tailPrev.x);
  ctx.arc(tail.x, tail.y, Math.max(tail.w, 0.8) * 0.5, endAng + Math.PI * 0.5, endAng - Math.PI * 0.5, true);
  for (let i = m - 1; i >= 0; i--) {
    ctx.lineTo(rightX[i], rightY[i]);
  }
  const head = spine[0];
  const headNext = spine[1];
  const startAng = Math.atan2(headNext.y - head.y, headNext.x - head.x);
  ctx.arc(head.x, head.y, Math.max(head.w, 0.8) * 0.5, startAng - Math.PI * 0.5, startAng + Math.PI * 0.5, true);
  ctx.closePath();
}

function _drawPencilFlakesFromSpine(ctx, spine, resolvedColor, opacity, baseSeed, stepStartIdx = 0) {
  const m = spine.length;
  if (m === 0) return;

  const bandCoords = [[], [], []];
  let accumDist = 0;
  let lastAnchorIdx = 0;
  let burstIdx = stepStartIdx;

  for (let i = 0; i < m; i++) {
    const s = spine[i];
    if (i > 0) {
      accumDist += fastHypot(s.x - spine[i - 1].x, s.y - spine[i - 1].y);
      if (accumDist < 2.0 && i < m - 1) continue;
    }

    const anchor = spine[lastAnchorIdx];
    const spanLen = Math.max(2.0, fastHypot(s.x - anchor.x, s.y - anchor.y));
    const midX = i > 0 ? (anchor.x + s.x) * 0.5 : s.x;
    const midY = i > 0 ? (anchor.y + s.y) * 0.5 : s.y;
    lastAnchorIdx = i;
    accumDist = 0;

    const prev = spine[i > 0 ? i - 1 : 0];
    const next = spine[i < m - 1 ? i + 1 : m - 1];
    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const tLen = fastHypot(tx, ty) || 1;
    const ux = tx / tLen;
    const uy = ty / tLen;
    const nx = -uy;
    const ny = ux;

    const hw = Math.max(s.w, 1.0) * 0.5;
    const p = s.p != null ? s.p : 0.5;
    const t = s.t != null ? s.t : 0;

    let rng = (baseSeed ^ ((burstIdx++) * 2654435761)) >>> 0;
    const nextRand = () => {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      return rng / 0xFFFFFFFF;
    };

    const innerCount = Math.max(2, Math.round((spanLen / 2.2) * (1.2 + p * 1.8 + t * 2.2)));
    for (let k = 0; k < innerCount; k++) {
      const alongOff = (nextRand() - 0.5) * spanLen * 1.1;
      const perpOff = (nextRand() - 0.5) * 1.9 * hw;
      const gx = midX + ux * alongOff + nx * perpOff;
      const gy = midY + uy * alongOff + ny * perpOff;
      const gW = 0.55 + nextRand() * (0.65 + Math.min(0.85, hw * 0.14));
      const gH = gW * (0.65 + nextRand() * 0.55);
      const band = p > 0.65 ? (nextRand() > 0.45 ? 2 : 1) : (p > 0.30 ? (nextRand() > 0.5 ? 1 : 0) : 0);
      bandCoords[band].push(gx - gW * 0.5, gy - gH * 0.5, gW, gH);
    }

    const outerCount = Math.max(1, Math.round((spanLen / 2.4) * (0.6 + p * 0.9 + t * 3.4)));
    for (let k = 0; k < outerCount; k++) {
      const side = nextRand() > 0.5 ? 1 : -1;
      const spread = 0.80 + nextRand() * (0.45 + t * 0.82);
      const alongOff = (nextRand() - 0.5) * spanLen * 1.15;
      const gx = midX + ux * alongOff + nx * (side * hw * spread);
      const gy = midY + uy * alongOff + ny * (side * hw * spread);
      const fW = 0.45 + nextRand() * (0.75 + t * 0.45);
      const fH = fW * (0.65 + nextRand() * 0.6);
      const band = nextRand() > 0.72 ? 1 : 0;
      bandCoords[band].push(gx - fW * 0.5, gy - fH * 0.5, fW, fH);
    }
  }

  const bandAlphas = [0.13, 0.26, 0.42];
  ctx.fillStyle = resolvedColor;
  for (let b = 0; b < 3; b++) {
    const arr = bandCoords[b];
    if (arr.length === 0) continue;
    ctx.globalAlpha = opacity * bandAlphas[b];
    ctx.beginPath();
    for (let j = 0; j < arr.length; j += 4) {
      ctx.rect(arr[j], arr[j + 1], arr[j + 2], arr[j + 3]);
    }
    ctx.fill();
  }
}

export function renderPencilDot(ctx, pt, w, resolvedColor, opacity, seed) {
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const pattern = _graphitePatternFor(ctx, resolvedColor);
  const p = pt.pressure != null ? pt.pressure : 0.5;
  const r = Math.max(w * 0.5, 0.75);
  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = opacity * (pattern ? (0.58 + p * 0.25) : 0.48);
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
  ctx.fill();

  const tilt = computeTiltNorm(pt);
  _drawPencilFlakesFromSpine(ctx, [{ x: pt.x, y: pt.y, w, p, t: tilt }], resolvedColor, opacity, seed, 0);
  ctx.restore();
}

function _buildPencilSpine(pts, widths, fromIdx, toIdx, smoothness, opts = null) {
  const spine = [];
  const caps = opts?.caps || getPenCapabilities();
  const plat = opts?.platformFamily || state.platform?.family;
  for (let i = Math.max(1, fromIdx); i <= toIdx; i++) {
    const p0 = pts[i >= 2 ? i - 2 : 0];
    const p1 = pts[i - 1];
    const p2 = pts[i];
    const p3 = pts[i + 1 < pts.length ? i + 1 : pts.length - 1];
    const w1 = widths[i - 1], w2 = widths[i];
    const pr1 = p1.pressure != null ? p1.pressure : 0.5;
    const pr2 = p2.pressure != null ? p2.pressure : 0.5;
    const t1Norm = computeTiltNorm(p1), t2Norm = computeTiltNorm(p2);
    const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
    const steps = computePlatformSegmentSteps(segLen, smoothness, plat, caps);
    if (spine.length === 0) {
      spine.push({ x: p1.x, y: p1.y, w: w1, p: pr1, t: t1Norm });
    }
    if (steps === 1) {
      spine.push({ x: p2.x, y: p2.y, w: w2, p: pr2, t: t2Norm });
      continue;
    }
    prepareSegmentCurve(_pencilSegCurve, p0, p1, p2, p3, segLen, smoothness);
    for (let s = 0; s < steps; s++) {
      const f = (s + 1) / steps;
      evalSegmentCurveInto(_pencilPtB, p1, p2, _pencilSegCurve, f);
      spine.push({
        x: _pencilPtB.x,
        y: _pencilPtB.y,
        w: w1 + (w2 - w1) * f,
        p: pr1 + (pr2 - pr1) * f,
        t: t1Norm + (t2Norm - t1Norm) * f
      });
    }
  }
  return spine;
}

export function renderPencilIncrementalSegment(ctx, stroke, pts, batchWidths, firstSegEnd, n, smoothness, resolvedColor) {
  const spine = _buildPencilSpine(pts, batchWidths, firstSegEnd, n - 1, smoothness);
  if (spine.length === 0) return;

  const pattern = _graphitePatternFor(ctx, resolvedColor);
  ctx.globalCompositeOperation = 'source-over';
  _traceSinglePassRibbon(ctx, spine);
  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = pattern ? 0.56 : 0.42;
  ctx.fill();
  _drawPencilFlakesFromSpine(ctx, spine, resolvedColor, 1.0, computeStrokeSeed(stroke), firstSegEnd * 4);
}

export function renderPencilGraphiteStroke(ctx, stroke, pts, widths, smoothness, resolvedColor, opacity, opts = null) {
  const spine = _buildPencilSpine(pts, widths, 1, pts.length - 1, smoothness, opts);
  if (spine.length === 0) return;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const pattern = _graphitePatternFor(ctx, resolvedColor);
  let sumP = 0;
  for (let i = 0; i < spine.length; i++) sumP += spine[i].p;
  const avgP = sumP / spine.length;

  _traceSinglePassRibbon(ctx, spine);
  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = opacity * (pattern ? (0.48 + avgP * 0.28) : 0.42);
  ctx.fill();

  _drawPencilFlakesFromSpine(ctx, spine, resolvedColor, opacity, computeStrokeSeed(stroke), 0);
  ctx.restore();
}

export function renderPencilPreviewStroke(ctx, pts, widths, resolvedColor, opacity = 1.0) {
  if (!pts || pts.length === 0) return;
  if (pts.length === 1) {
    renderPencilDot(ctx, pts[0], widths[0], resolvedColor, opacity, 0x5F3759DF);
    return;
  }
  const spine = pts.map((pt, idx) => ({
    x: pt.x,
    y: pt.y,
    w: widths[idx] != null ? widths[idx] : 3,
    p: pt.pressure != null ? pt.pressure : 0.5,
    t: computeTiltNorm(pt)
  }));
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const pattern = _graphitePatternFor(ctx, resolvedColor);
  let sumP = 0;
  for (let i = 0; i < spine.length; i++) sumP += spine[i].p;
  const avgP = sumP / spine.length;
  _traceSinglePassRibbon(ctx, spine);
  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = opacity * (pattern ? (0.48 + avgP * 0.28) : 0.42);
  ctx.fill();
  _drawPencilFlakesFromSpine(ctx, spine, resolvedColor, opacity, 0x5F3759DF, 0);
  ctx.restore();
}
