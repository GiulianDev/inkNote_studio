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

const CAP_STEPS = 5;
const CAP_COS = new Float64Array(CAP_STEPS - 1);
const CAP_SIN = new Float64Array(CAP_STEPS - 1);
for (let k = 1; k < CAP_STEPS; k++) {
  const a = (k / CAP_STEPS) * Math.PI;
  CAP_COS[k - 1] = Math.cos(a);
  CAP_SIN[k - 1] = Math.sin(a);
}

let _spineCap = 1024;
let _spineX = new Float64Array(_spineCap);
let _spineY = new Float64Array(_spineCap);
let _spineR = new Float64Array(_spineCap);
let _spineLen = 0;

let _segCap = 1024;
let _segTx = new Float64Array(_segCap);
let _segTy = new Float64Array(_segCap);

let _contourCap = 3072;
let _leftX = new Float64Array(_contourCap);
let _leftY = new Float64Array(_contourCap);
let _rightX = new Float64Array(_contourCap);
let _rightY = new Float64Array(_contourCap);

let _sharpCap = 512;
let _sharpX = new Float64Array(_sharpCap);
let _sharpY = new Float64Array(_sharpCap);
let _sharpR = new Float64Array(_sharpCap);

const _ribbonRes = {
  isDot: false,
  dotX: 0,
  dotY: 0,
  dotR: 0,
  leftLen: 0,
  rightLen: 0,
  sharpLen: 0,
  startX: 0,
  startY: 0,
  startR: 0,
  startTx: 0,
  startTy: 0,
  endX: 0,
  endY: 0,
  endR: 0,
  endTx: 0,
  endTy: 0
};

function _growSpine(minCap) {
  let nextCap = _spineCap;
  while (nextCap < minCap) nextCap *= 2;
  const nx = new Float64Array(nextCap);
  const ny = new Float64Array(nextCap);
  const nr = new Float64Array(nextCap);
  if (_spineLen > 0) {
    nx.set(_spineX.subarray(0, _spineLen));
    ny.set(_spineY.subarray(0, _spineLen));
    nr.set(_spineR.subarray(0, _spineLen));
  }
  _spineX = nx;
  _spineY = ny;
  _spineR = nr;
  _spineCap = nextCap;
}

function _ensureSegCap(minCap) {
  if (minCap <= _segCap) return;
  let nextCap = _segCap;
  while (nextCap < minCap) nextCap *= 2;
  _segTx = new Float64Array(nextCap);
  _segTy = new Float64Array(nextCap);
  _segCap = nextCap;
}

function _ensureContourCap(minContourCap, minSharpCap) {
  if (minContourCap > _contourCap) {
    let nextCap = _contourCap;
    while (nextCap < minContourCap) nextCap *= 2;
    _leftX = new Float64Array(nextCap);
    _leftY = new Float64Array(nextCap);
    _rightX = new Float64Array(nextCap);
    _rightY = new Float64Array(nextCap);
    _contourCap = nextCap;
  }
  if (minSharpCap > _sharpCap) {
    let nextCap = _sharpCap;
    while (nextCap < minSharpCap) nextCap *= 2;
    _sharpX = new Float64Array(nextCap);
    _sharpY = new Float64Array(nextCap);
    _sharpR = new Float64Array(nextCap);
    _sharpCap = nextCap;
  }
}

function _pushSpineNode(x, y, r) {
  if (_spineLen > 0) {
    const px = _spineX[_spineLen - 1];
    const py = _spineY[_spineLen - 1];
    const dx = x - px;
    const dy = y - py;
    if (dx * dx + dy * dy < 0.16) return; // < 0.40px evita inversioni micro-tangenti
  }
  if (_spineLen >= _spineCap) _growSpine(_spineLen + 16);
  _spineX[_spineLen] = x;
  _spineY[_spineLen] = y;
  _spineR[_spineLen] = r;
  _spineLen++;
}

function _computeContinuousRibbonBuffers(renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null) {
  const n = renderPts ? renderPts.length : 0;
  if (n === 0) return null;

  const minR = Math.max(0.10, minRenderWidth * 0.5);
  _spineLen = 0;

  const caps = capsOverride || getPenCapabilities();
  _pushSpineNode(renderPts[0].x, renderPts[0].y, Math.max(minR, widths[0] * 0.5));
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
      _pushSpineNode(p2.x, p2.y, Math.max(minR, w2 * 0.5));
      continue;
    }
    prepareSegmentCurve(_ribbonSegCurve, p0, p1, p2, p3, segLen, smoothness);
    for (let s = 0; s < steps; s++) {
      const t1 = (s + 1) / steps;
      const wb = w1 + (w2 - w1) * t1;
      evalSegmentCurveInto(_ribbonPtB, p1, p2, _ribbonSegCurve, t1);
      _pushSpineNode(_ribbonPtB.x, _ribbonPtB.y, Math.max(minR, wb * 0.5));
    }
  }

  // Preserva sempre la punta finale esatta senza creare micro-segmenti degeneri
  const lastP = renderPts[n - 1];
  const lastR = Math.max(minR, widths[n - 1] * 0.5);
  if (_spineLen >= 2) {
    const tailIdx = _spineLen - 1;
    if (fastHypot(lastP.x - _spineX[tailIdx], lastP.y - _spineY[tailIdx]) < 0.40) {
      _spineX[tailIdx] = lastP.x;
      _spineY[tailIdx] = lastP.y;
      _spineR[tailIdx] = lastR;
    } else {
      if (_spineLen >= _spineCap) _growSpine(_spineLen + 1);
      _spineX[_spineLen] = lastP.x;
      _spineY[_spineLen] = lastP.y;
      _spineR[_spineLen] = lastR;
      _spineLen++;
    }
  }

  const m = _spineLen;
  if (m < 2) {
    const cx = m > 0 ? _spineX[0] : renderPts[0].x;
    const cy = m > 0 ? _spineY[0] : renderPts[0].y;
    const cr = m > 0 ? _spineR[0] : Math.max(minR, widths[0] * 0.5);
    _ribbonRes.isDot = true;
    _ribbonRes.dotX = cx;
    _ribbonRes.dotY = cy;
    _ribbonRes.dotR = Math.max(cr, 0.45);
    _ribbonRes.leftLen = 0;
    _ribbonRes.rightLen = 0;
    _ribbonRes.sharpLen = 0;
    return _ribbonRes;
  }

  _ensureSegCap(m - 1);
  for (let i = 0; i < m - 1; i++) {
    const dx = _spineX[i + 1] - _spineX[i];
    const dy = _spineY[i + 1] - _spineY[i];
    const len = fastHypot(dx, dy) || 1;
    _segTx[i] = dx / len;
    _segTy[i] = dy / len;
  }

  _ensureContourCap(m * 3 + 4, m);
  let lLen = 0;
  let rLen = 0;
  let sLen = 0;

  const startTx = _segTx[0];
  const startTy = _segTy[0];
  const n0x = -startTy;
  const n0y = startTx;
  const startX = _spineX[0];
  const startY = _spineY[0];
  const startR = _spineR[0];

  _leftX[lLen] = startX + n0x * startR;
  _leftY[lLen] = startY + n0y * startR;
  lLen++;
  _rightX[rLen] = startX - n0x * startR;
  _rightY[rLen] = startY - n0y * startR;
  rLen++;

  for (let i = 1; i < m - 1; i++) {
    const px = _spineX[i];
    const py = _spineY[i];
    const r = _spineR[i];
    const tx0 = _segTx[i - 1], ty0 = _segTy[i - 1];
    const tx1 = _segTx[i], ty1 = _segTy[i];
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
        _leftX[lLen] = px + mx * miterR;
        _leftY[lLen] = py + my * miterR;
        lLen++;
        _rightX[rLen] = px - mx * miterR;
        _rightY[rLen] = py - my * miterR;
        rLen++;
        continue;
      }
    }

    const cross = tx0 * ty1 - ty0 * tx1;
    let mx = nAx + nBx;
    let my = nAy + nBy;
    const ml = fastHypot(mx, my);
    if (ml > 1e-4) { mx /= ml; my /= ml; }
    else { mx = tx0; my = ty0; }

    _leftX[lLen] = px + nAx * r;
    _leftY[lLen] = py + nAy * r;
    lLen++;
    if (cross > 0 && ml > 1e-4) {
      _leftX[lLen] = px + mx * r;
      _leftY[lLen] = py + my * r;
      lLen++;
    }
    _leftX[lLen] = px + nBx * r;
    _leftY[lLen] = py + nBy * r;
    lLen++;

    _rightX[rLen] = px - nAx * r;
    _rightY[rLen] = py - nAy * r;
    rLen++;
    if (cross <= 0 && ml > 1e-4) {
      _rightX[rLen] = px - mx * r;
      _rightY[rLen] = py - my * r;
      rLen++;
    }
    _rightX[rLen] = px - nBx * r;
    _rightY[rLen] = py - nBy * r;
    rLen++;

    if (dot <= 0.15 && r >= 1.5) {
      _sharpX[sLen] = px;
      _sharpY[sLen] = py;
      _sharpR[sLen] = r;
      sLen++;
    }
  }

  const endIdx = m - 1;
  const endTx = _segTx[m - 2];
  const endTy = _segTy[m - 2];
  const nLx = -endTy;
  const nLy = endTx;
  const endX = _spineX[endIdx];
  const endY = _spineY[endIdx];
  const endR = _spineR[endIdx];

  _leftX[lLen] = endX + nLx * endR;
  _leftY[lLen] = endY + nLy * endR;
  lLen++;
  _rightX[rLen] = endX - nLx * endR;
  _rightY[rLen] = endY - nLy * endR;
  rLen++;

  _ribbonRes.isDot = false;
  _ribbonRes.leftLen = lLen;
  _ribbonRes.rightLen = rLen;
  _ribbonRes.sharpLen = sLen;
  _ribbonRes.startX = startX;
  _ribbonRes.startY = startY;
  _ribbonRes.startR = startR;
  _ribbonRes.startTx = startTx;
  _ribbonRes.startTy = startTy;
  _ribbonRes.endX = endX;
  _ribbonRes.endY = endY;
  _ribbonRes.endR = endR;
  _ribbonRes.endTx = endTx;
  _ribbonRes.endTy = endTy;
  return _ribbonRes;
}

export function buildContinuousInkRibbonGeometry(renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null) {
  const res = _computeContinuousRibbonBuffers(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride);
  if (!res) {
    return { dot: null, outline: null, sharpCaps: [] };
  }
  if (res.isDot) {
    return {
      dot: { x: res.dotX, y: res.dotY, r: res.dotR },
      outline: null,
      sharpCaps: []
    };
  }

  const outline = new Array(res.leftLen + res.rightLen + (CAP_STEPS - 1) * 2);
  let idx = 0;
  for (let i = 0; i < res.leftLen; i++) {
    outline[idx++] = { x: _leftX[i], y: _leftY[i] };
  }

  const nLx = -res.endTy;
  const nLy = res.endTx;
  for (let k = 0; k < CAP_STEPS - 1; k++) {
    const ca = CAP_COS[k];
    const sa = CAP_SIN[k];
    outline[idx++] = {
      x: res.endX + (nLx * ca + res.endTx * sa) * res.endR,
      y: res.endY + (nLy * ca + res.endTy * sa) * res.endR
    };
  }

  for (let i = res.rightLen - 1; i >= 0; i--) {
    outline[idx++] = { x: _rightX[i], y: _rightY[i] };
  }

  const n0x = -res.startTy;
  const n0y = res.startTx;
  for (let k = 0; k < CAP_STEPS - 1; k++) {
    const ca = CAP_COS[k];
    const sa = CAP_SIN[k];
    outline[idx++] = {
      x: res.startX + (-n0x * ca - res.startTx * sa) * res.startR,
      y: res.startY + (-n0y * ca - res.startTy * sa) * res.startR
    };
  }

  const sharpCaps = new Array(res.sharpLen);
  for (let i = 0; i < res.sharpLen; i++) {
    sharpCaps[i] = { x: _sharpX[i], y: _sharpY[i], r: _sharpR[i] };
  }

  return { dot: null, outline, sharpCaps };
}

export function fillContinuousInkRibbon(targetCtx, renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null) {
  const res = _computeContinuousRibbonBuffers(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride);
  if (!res) return;

  if (res.isDot) {
    targetCtx.beginPath();
    targetCtx.arc(res.dotX, res.dotY, res.dotR, 0, Math.PI * 2);
    targetCtx.fill();
    return;
  }

  const leftLen = res.leftLen;
  const rightLen = res.rightLen;
  if (leftLen < 1 || rightLen < 1) return;

  targetCtx.beginPath();
  targetCtx.moveTo(_leftX[0], _leftY[0]);
  for (let i = 1; i < leftLen; i++) {
    targetCtx.lineTo(_leftX[i], _leftY[i]);
  }

  const endX = res.endX;
  const endY = res.endY;
  const endR = res.endR;
  const endTx = res.endTx;
  const endTy = res.endTy;
  const nLx = -endTy;
  const nLy = endTx;
  for (let k = 0; k < CAP_STEPS - 1; k++) {
    const ca = CAP_COS[k];
    const sa = CAP_SIN[k];
    targetCtx.lineTo(
      endX + (nLx * ca + endTx * sa) * endR,
      endY + (nLy * ca + endTy * sa) * endR
    );
  }

  for (let i = rightLen - 1; i >= 0; i--) {
    targetCtx.lineTo(_rightX[i], _rightY[i]);
  }

  const startX = res.startX;
  const startY = res.startY;
  const startR = res.startR;
  const startTx = res.startTx;
  const startTy = res.startTy;
  const n0x = -startTy;
  const n0y = startTx;
  for (let k = 0; k < CAP_STEPS - 1; k++) {
    const ca = CAP_COS[k];
    const sa = CAP_SIN[k];
    targetCtx.lineTo(
      startX + (-n0x * ca - startTx * sa) * startR,
      startY + (-n0y * ca - startTy * sa) * startR
    );
  }

  targetCtx.closePath();
  targetCtx.fill();

  const sharpLen = res.sharpLen;
  if (sharpLen > 0) {
    targetCtx.beginPath();
    for (let i = 0; i < sharpLen; i++) {
      const cx = _sharpX[i];
      const cy = _sharpY[i];
      const cr = _sharpR[i];
      targetCtx.moveTo(cx + cr, cy);
      targetCtx.arc(cx, cy, cr, 0, Math.PI * 2);
    }
    targetCtx.fill();
  }
}
