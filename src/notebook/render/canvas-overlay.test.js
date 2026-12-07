import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  markOverlayDirty,
  shouldRebaseAfterInitialDot,
  computeOverlayStrokeDirtyPad,
  trackOverlayDirtyPoints,
  clearOverlayBBox,
  clearHdLiveBBox,
  clearActiveOverlayDirtyRect,
  clearCommittedStrokeOverlay,
  clearOverlay
} from './canvas-overlay.js';

function createMockCtx() {
  const clearCalls = [];
  return {
    clearCalls,
    save() {},
    restore() {},
    setTransform() {},
    clearRect(x, y, w, h) {
      clearCalls.push({ x, y, w, h });
    }
  };
}

describe('canvas-overlay selective rebase & dirty bbox clearing', () => {
  it('skips frame-2 overlay rebase for solid marker/pen and highlighter, keeps it for pencil and dashed lines', () => {
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'marker', style: 'solid' }), false);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'pen', style: 'solid' }), false);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'marker' }), false);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'highlighter', style: 'solid' }), false);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'highlighter', style: 'dashed' }), false);

    assert.equal(shouldRebaseAfterInitialDot({ tool: 'pencil', style: 'solid' }), true);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'marker', style: 'dashed' }), true);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'pen', style: 'dotted' }), true);
  });

  it('tracks dirty bounding boxes non-enumerably and incrementally without mutating stroke keys', () => {
    const stroke = {
      tool: 'marker',
      size: 4,
      inkParams: { heavyMul: 3.4 },
      points: [{ x: 120, y: 180, pressure: 0.5 }]
    };

    const bbox1 = trackOverlayDirtyPoints(stroke, stroke.points, { target: 'overlay', fromIdx: 0 });
    const pad = computeOverlayStrokeDirtyPad(stroke);
    assert.ok(pad >= 28);
    assert.deepEqual(bbox1, {
      minX: 120 - pad,
      maxX: 120 + pad,
      minY: 180 - pad,
      maxY: 180 + pad
    });
    assert.equal(Object.keys(stroke).includes('_overlayDirtyBBox'), false);

    stroke.points.push({ x: 240, y: 210, pressure: 0.7 });
    const bbox2 = trackOverlayDirtyPoints(stroke, stroke.points, { target: 'overlay', fromIdx: 0 });
    assert.equal(bbox2.minX, 120 - pad);
    assert.equal(bbox2.maxX, 240 + pad);
    assert.equal(bbox2.minY, 180 - pad);
    assert.equal(bbox2.maxY, 210 + pad);
  });

  it('clears only the clamped dirty rect on overlayCtx and optionally preserves CSS styles during rebase', () => {
    const overlayCtx = createMockCtx();
    const overlayCanvas = {
      width: 1588,
      height: 2246,
      style: { opacity: '0.5', mixBlendMode: 'multiply' }
    };
    const pageData = { overlayCtx, overlayCanvas, overlayDpr: 2 };
    const stroke = {
      tool: 'pencil',
      size: 4,
      points: [{ x: 100, y: 120, pressure: 0.5 }]
    };
    trackOverlayDirtyPoints(stroke, stroke.points, { target: 'overlay' });

    clearActiveOverlayDirtyRect(pageData, stroke, { target: 'overlay', resetStyles: false });

    assert.equal(overlayCtx.clearCalls.length, 1);
    const c = overlayCtx.clearCalls[0];
    assert.ok(c.w < overlayCanvas.width && c.h < overlayCanvas.height);
    assert.equal(overlayCanvas.style.opacity, '0.5');
    assert.equal(overlayCanvas.style.mixBlendMode, 'multiply');
    assert.equal(stroke._overlayDirtyBBox, null);

    // Clamp against canvas edges
    overlayCtx.clearCalls.length = 0;
    clearOverlayBBox(pageData, { minX: -20, maxX: 50, minY: 1100, maxY: 1200 }, { resetStyles: true });
    assert.deepEqual(overlayCtx.clearCalls[0], {
      x: 0,
      y: 2200,
      w: 100,
      h: 46
    });
    assert.equal(overlayCanvas.style.opacity, '');
    assert.equal(overlayCanvas.style.mixBlendMode, '');
  });

  it('clears only the region-relative dirty rect on _hdLiveCanvas during HD rebase', () => {
    const hdLiveCtx = createMockCtx();
    const pageData = {
      _hdLiveActive: true,
      _hdLiveCtx: hdLiveCtx,
      _hdLiveCanvas: { width: 1200, height: 900, style: { opacity: '0.8', mixBlendMode: '' } },
      _hdRegion: { x: 100, y: 200, w: 300, h: 225, dpr: 4 }
    };

    clearHdLiveBBox(pageData, { minX: 150, maxX: 190, minY: 220, maxY: 260 }, { resetStyles: false });
    assert.deepEqual(hdLiveCtx.clearCalls, [
      { x: 200, y: 80, w: 160, h: 160 }
    ]);
    assert.equal(pageData._hdLiveCanvas.style.opacity, '0.8');
  });

  it('clears only dirty bbox, resets styles, and resets _overlayDirty on clearCommittedStrokeOverlay & clearOverlay', () => {
    const overlayCtx = createMockCtx();
    const overlayCanvas = {
      width: 1588,
      height: 2246,
      style: { opacity: '0.4', mixBlendMode: 'multiply' }
    };
    const pageData = { overlayCtx, overlayCanvas, overlayDpr: 2 };
    const stroke = {
      tool: 'marker',
      size: 3,
      _useHdLive: false,
      points: [
        { x: 300, y: 400, pressure: 0.5 },
        { x: 360, y: 420, pressure: 0.6 }
      ]
    };
    markOverlayDirty(pageData);
    assert.equal(pageData._overlayDirty, true);
    trackOverlayDirtyPoints(stroke, stroke.points, { target: 'overlay' });

    clearCommittedStrokeOverlay(pageData, stroke);

    assert.equal(overlayCtx.clearCalls.length, 1);
    const call = overlayCtx.clearCalls[0];
    assert.ok(call.w < 400 && call.h < 300, `expected tight dirty clear, got ${call.w}x${call.h}`);
    assert.equal(overlayCanvas.style.opacity, '');
    assert.equal(overlayCanvas.style.mixBlendMode, '');
    assert.equal(stroke._overlayDirtyBBox, null);
    assert.equal(pageData._overlayDirty, false);

    markOverlayDirty(pageData);
    clearOverlay(pageData);
    assert.equal(pageData._overlayDirty, false);
  });
});
