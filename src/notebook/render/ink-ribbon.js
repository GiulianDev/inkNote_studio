/**
 * @module features/render/ink-ribbon
 *
 * Primitive di tracciamento poligonale/continuo per inchiostro:
 * buffer cerchi giunti, surface scratch per opacity senza accumulo,
 * segmenti rastremati e nastro continuo senza sovrapposizioni ai giunti.
 */

import {
  computePlatformSegmentSteps,
  prepareSegmentCurve,
  evalSegmentCurveInto
} from './stroke-geometry.js';
import { getPenCapabilities } from '../platform/profiles/index.js';
import { fastHypot } from '../../shared/core/helpers.js';
import { createCanvasSurface } from './canvas-factory.js';

const _ribbonPtB = { x: 0, y: 0 };
const _ribbonSegCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };

let _circleBuf = new Float32Array(6144); // 2048 * (x, y, r)

export function getInkCircleBuffer(neededFloats = 0) {
  if (neededFloats <= _circleBuf.length) return _circleBuf;
  let nextLen = _circleBuf.length * 2;
  while (nextLen < neededFloats) nextLen *= 2;
  _circleBuf = new Float32Array(nextLen);
  return _circleBuf;
}

let _strokeScratchCanvas = null;
let _strokeScratchCtx = null;
let _scratchDirtyW = 0;
let _scratchDirtyH = 0;

export function acquireClearedStrokeScratch(reqW, reqH, maxDim = 2048) {
  if (reqW <= 0 || reqH <= 0 || reqW > maxDim || reqH > maxDim) return null;
  if (reqW * reqH > 10_000_000) return null;

  if (!_strokeScratchCanvas) {
    _strokeScratchCanvas = createCanvasSurface(Math.max(256, reqW), Math.max(256, reqH));
    if (!_strokeScratchCanvas) return null;
    _strokeScratchCtx = _strokeScratchCanvas.getContext('2d');
    _scratchDirtyW = 0;
    _scratchDirtyH = 0;
  } else if (_strokeScratchCanvas.width < reqW || _strokeScratchCanvas.height < reqH) {
    _strokeScratchCanvas.width = Math.max(_strokeScratchCanvas.width, reqW);
    _strokeScratchCanvas.height = Math.max(_strokeScratchCanvas.height, reqH);
    _strokeScratchCtx = _strokeScratchCanvas.getContext('2d');
    _scratchDirtyW = 0;
    _scratchDirtyH = 0;
  }

  if (!_strokeScratchCtx) return null;

  const clearW = Math.min(_strokeScratchCanvas.width, Math.max(_scratchDirtyW, reqW));
  const clearH = Math.min(_strokeScratchCanvas.height, Math.max(_scratchDirtyH, reqH));
  if (clearW > 0 && clearH > 0) {
    _strokeScratchCtx.save();
    _strokeScratchCtx.setTransform(1, 0, 0, 1, 0, 0);
    _strokeScratchCtx.clearRect(0, 0, clearW, clearH);
    _strokeScratchCtx.restore();
  }
  _scratchDirtyW = reqW;
  _scratchDirtyH = reqH;

  return { canvas: _strokeScratchCanvas, ctx: _strokeScratchCtx };
}

export function addTaperedSegmentPolygon(ctx, p0, p1, w0, w1, minWidth = 0.22) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  const len = fastHypot(dx, dy);
  if (len < 0.01) return;
  const nx = -dy / len, ny = dx / len;
  const hw0 = Math.max(w0, minWidth) / 2, hw1 = Math.max(w1, minWidth) / 2;
  ctx.moveTo(p0.x + nx * hw0, p0.y + ny * hw0);
  ctx.lineTo(p1.x + nx * hw1, p1.y + ny * hw1);
  ctx.lineTo(p1.x - nx * hw1, p1.y - ny * hw1);
  ctx.lineTo(p0.x - nx * hw0, p0.y - ny * hw0);
  ctx.closePath();
}

export function addTaperedSegmentCircle(ctx, p0, w0, minWidth = 0.22) {
  const hw0 = Math.max(w0, minWidth) / 2;
  ctx.moveTo(p0.x + hw0, p0.y);
  ctx.arc(p0.x, p0.y, hw0, 0, Math.PI * 2);
}

export function drawTaperedSegment(ctx, p0, p1, w0, w1, minWidth = 0.22) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  const len = fastHypot(dx, dy);
  if (len < 0.01) {
    const w = Math.max((w0 + w1) / 2, minWidth);
    ctx.beginPath(); ctx.arc(p0.x, p0.y, w / 2, 0, Math.PI * 2); ctx.fill();
    return;
  }
  const nx = -dy / len, ny = dx / len;
  const hw0 = Math.max(w0, minWidth) / 2, hw1 = Math.max(w1, minWidth) / 2;
  ctx.beginPath();
  ctx.moveTo(p0.x + nx * hw0, p0.y + ny * hw0);
  ctx.lineTo(p1.x + nx * hw1, p1.y + ny * hw1);
  ctx.lineTo(p1.x - nx * hw1, p1.y - ny * hw1);
  ctx.lineTo(p0.x - nx * hw0, p0.y - ny * hw0);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath(); ctx.arc(p0.x, p0.y, hw0, 0, Math.PI * 2); ctx.fill();
}

export function buildContinuousInkRibbonGeometry(renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null) {
  const n = renderPts.length;
  const minR = Math.max(0.10, minRenderWidth * 0.5);
  const spine = [];
  const pushNode = (x, y, w) => {
    const r = Math.max(minR, w * 0.5);
    const len = spine.length;
    if (len > 0) {
      const prev = spine[len - 1];
      const dSq = (x - prev.x) * (x - prev.x) + (y - prev.y) * (y - prev.y);
      if (dSq < 0.3025) return; // < 0.55px evita inversioni micro-tangenti
    }
    spine.push({ x, y, r });
  };

  const caps = capsOverride || getPenCapabilities();
  pushNode(renderPts[0].x, renderPts[0].y, widths[0]);
  for (let i = 1; i < n; i++) {
    const p0 = renderPts[i >= 2 ? i - 2 : 0];
    const p1 = renderPts[i - 1];
    const p2 = renderPts[i];
    const p3 = renderPts[i + 1 < n ? i + 1 : n - 1];
    const w1 = widths[i - 1];
    const w2 = widths[i];
    const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
    const steps = computePlatformSegmentSteps(segLen, smoothness, platform, caps);
    if (steps === 1) {
      pushNode(p2.x, p2.y, w2);
      continue;
    }
    prepareSegmentCurve(_ribbonSegCurve, p0, p1, p2, p3, segLen, smoothness);
    for (let s = 0; s < steps; s++) {
      const t1 = (s + 1) / steps;
      const wb = w1 + (w2 - w1) * t1;
      evalSegmentCurveInto(_ribbonPtB, p1, p2, _ribbonSegCurve, t1);
      pushNode(_ribbonPtB.x, _ribbonPtB.y, wb);
    }
  }

  // Preserva sempre la punta finale esatta senza creare micro-segmenti degeneri
  const lastP = renderPts[n - 1];
  const lastR = Math.max(minR, widths[n - 1] * 0.5);
  if (spine.length >= 2) {
    const tail = spine[spine.length - 1];
    if (fastHypot(lastP.x - tail.x, lastP.y - tail.y) < 0.55) {
      tail.x = lastP.x;
      tail.y = lastP.y;
      tail.r = lastR;
    } else {
      spine.push({ x: lastP.x, y: lastP.y, r: lastR });
    }
  }

  const m = spine.length;
  if (m < 2) {
    const c = spine[0] || { x: renderPts[0].x, y: renderPts[0].y, r: Math.max(minR, widths[0] * 0.5) };
    return {
      dot: { x: c.x, y: c.y, r: Math.max(c.r, 0.45) },
      outline: null,
      sharpCaps: []
    };
  }

  const segTx = new Float64Array(m - 1);
  const segTy = new Float64Array(m - 1);
  for (let i = 0; i < m - 1; i++) {
    const dx = spine[i + 1].x - spine[i].x;
    const dy = spine[i + 1].y - spine[i].y;
    const len = fastHypot(dx, dy) || 1;
    segTx[i] = dx / len;
    segTy[i] = dy / len;
  }

  const leftPts = [];
  const rightPts = [];
  const sharpCaps = [];

  const n0x = -segTy[0];
  const n0y = segTx[0];
  leftPts.push({ x: spine[0].x + n0x * spine[0].r, y: spine[0].y + n0y * spine[0].r });
  rightPts.push({ x: spine[0].x - n0x * spine[0].r, y: spine[0].y - n0y * spine[0].r });

  for (let i = 1; i < m - 1; i++) {
    const p = spine[i];
    const r = p.r;
    const tx0 = segTx[i - 1], ty0 = segTy[i - 1];
    const tx1 = segTx[i], ty1 = segTy[i];
    const nAx = -ty0, nAy = tx0;
    const nBx = -ty1, nBy = tx1;
    const dot = tx0 * tx1 + ty0 * ty1;

    if (dot > 0.55) {
      let mx = nAx + nBx;
      let my = nAy + nBy;
      const ml = fastHypot(mx, my);
      if (ml > 1e-4) {
        mx /= ml;
        my /= ml;
        const cosHalf = Math.max(0.78, mx * nAx + my * nAy);
        const miterR = r / cosHalf;
        leftPts.push({ x: p.x + mx * miterR, y: p.y + my * miterR });
        rightPts.push({ x: p.x - mx * miterR, y: p.y - my * miterR });
        continue;
      }
    }

    const cross = tx0 * ty1 - ty0 * tx1;
    let mx = nAx + nBx;
    let my = nAy + nBy;
    const ml = fastHypot(mx, my);
    if (ml > 1e-4) { mx /= ml; my /= ml; }
    else { mx = tx0; my = ty0; }

    leftPts.push({ x: p.x + nAx * r, y: p.y + nAy * r });
    if (cross > 0 && ml > 1e-4) {
      leftPts.push({ x: p.x + mx * r, y: p.y + my * r });
    }
    leftPts.push({ x: p.x + nBx * r, y: p.y + nBy * r });

    rightPts.push({ x: p.x - nAx * r, y: p.y - nAy * r });
    if (cross <= 0 && ml > 1e-4) {
      rightPts.push({ x: p.x - mx * r, y: p.y - my * r });
    }
    rightPts.push({ x: p.x - nBx * r, y: p.y - nBy * r });

    if (dot <= 0.15 && r >= 1.5) {
      sharpCaps.push(p);
    }
  }

  const endIdx = m - 1;
  const nLx = -segTy[m - 2];
  const nLy = segTx[m - 2];
  const endTx = segTx[m - 2];
  const endTy = segTy[m - 2];
  const endP = spine[endIdx];
  leftPts.push({ x: endP.x + nLx * endP.r, y: endP.y + nLy * endP.r });
  rightPts.push({ x: endP.x - nLx * endP.r, y: endP.y - nLy * endP.r });

  const outline = [];
  for (let i = 0; i < leftPts.length; i++) {
    outline.push(leftPts[i]);
  }

  const capSteps = 5;
  for (let k = 1; k < capSteps; k++) {
    const a = (k / capSteps) * Math.PI;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    outline.push({
      x: endP.x + (nLx * ca + endTx * sa) * endP.r,
      y: endP.y + (nLy * ca + endTy * sa) * endP.r
    });
  }

  for (let i = rightPts.length - 1; i >= 0; i--) {
    outline.push(rightPts[i]);
  }

  const startP = spine[0];
  const startTx = segTx[0];
  const startTy = segTy[0];
  for (let k = 1; k < capSteps; k++) {
    const a = (k / capSteps) * Math.PI;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    outline.push({
      x: startP.x + (-n0x * ca - startTx * sa) * startP.r,
      y: startP.y + (-n0y * ca - startTy * sa) * startP.r
    });
  }

  return { dot: null, outline, sharpCaps };
}

export function fillContinuousInkRibbon(targetCtx, renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null) {
  const geom = buildContinuousInkRibbonGeometry(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride);
  if (geom.dot) {
    targetCtx.beginPath();
    targetCtx.arc(geom.dot.x, geom.dot.y, geom.dot.r, 0, Math.PI * 2);
    targetCtx.fill();
    return;
  }

  const { outline, sharpCaps } = geom;
  if (!outline || outline.length < 2) return;

  targetCtx.beginPath();
  targetCtx.moveTo(outline[0].x, outline[0].y);
  for (let i = 1; i < outline.length; i++) {
    targetCtx.lineTo(outline[i].x, outline[i].y);
  }
  targetCtx.closePath();
  targetCtx.fill();

  if (sharpCaps.length > 0) {
    targetCtx.beginPath();
    for (let i = 0; i < sharpCaps.length; i++) {
      const c = sharpCaps[i];
      targetCtx.moveTo(c.x + c.r, c.y);
      targetCtx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
    }
    targetCtx.fill();
  }
}
