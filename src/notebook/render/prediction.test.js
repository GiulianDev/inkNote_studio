import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PREDICTION_ALPHA,
  acquirePredictionContext,
  computeDynamicPredictionHorizonMs,
  computePredictionPolylinePoints,
  computeKinematicPredictionPoints,
  computeTaperedPredictionSegments
} from './prediction.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';

describe('prediction context & polyline bridging', () => {
  it('requests desynchronized 2D context for low-latency presentation with safe fallback', () => {
    assert.ok(PREDICTION_ALPHA >= 0.75 && PREDICTION_ALPHA <= 0.9);

    const calls = [];
    const desyncCanvas = {
      getContext(type, opts) {
        calls.push({ type, opts });
        return { kind: 'desync-ctx' };
      }
    };
    const ctx = acquirePredictionContext(desyncCanvas);
    assert.deepEqual(ctx, { kind: 'desync-ctx' });
    assert.deepEqual(calls, [{ type: '2d', opts: { desynchronized: true } }]);

    const fallbackCalls = [];
    const fallbackCanvas = {
      getContext(type, opts) {
        fallbackCalls.push({ type, opts });
        if (opts && opts.desynchronized) throw new Error('unsupported');
        return { kind: 'fallback-ctx' };
      }
    };
    const fallbackCtx = acquirePredictionContext(fallbackCanvas);
    assert.deepEqual(fallbackCtx, { kind: 'fallback-ctx' });
    assert.equal(fallbackCalls.length, 2);
  });

  it('bridges last flushed point, pending coalesced points, and predicted client events accurately', () => {
    const rect = { left: 100, top: 50, width: PAGE_WIDTH * 2, height: PAGE_HEIGHT * 2 };
    const lastPoint = { x: 100, y: 120 };
    const bridgePoints = [{ x: 108, y: 124 }, { x: 115, y: 130 }];
    // Rect is 2x screen size, so client delta (240, 270) maps to page (120, 135)
    const predictedEvents = [
      { clientX: 100 + 125 * 2, clientY: 50 + 138 * 2 },
      { clientX: 100 + 134 * 2, clientY: 50 + 144 * 2 }
    ];

    const poly = computePredictionPolylinePoints(lastPoint, bridgePoints, predictedEvents, rect);
    assert.ok(poly);
    assert.deepEqual(poly.pts, [
      [100, 120],
      [108, 124],
      [115, 130],
      [125, 138],
      [134, 144]
    ]);
    assert.equal(poly.minX, 100);
    assert.equal(poly.maxX, 134);
    assert.equal(poly.minY, 120);
    assert.equal(poly.maxY, 144);

    assert.equal(computePredictionPolylinePoints(lastPoint, [], [], rect), null);
  });

  it('synthesizes clamped kinematic lookahead points only when moving consistently', () => {
    const moving = [
      { x: 100, y: 100, timeStamp: 1000 },
      { x: 108, y: 102, timeStamp: 1008 },
      { x: 117, y: 104, timeStamp: 1016 }
    ];
    const kin = computeKinematicPredictionPoints(moving, []);
    assert.equal(kin.length, 2);
    assert.ok(kin[0][0] > 117 && kin[1][0] > kin[0][0]);
    assert.ok(Math.hypot(kin[1][0] - 117, kin[1][1] - 104) <= 28.01);

    // Stationary micro-jitter must not emit fake lookahead
    const stationary = [
      { x: 100, y: 100, timeStamp: 1000 },
      { x: 100.3, y: 100.2, timeStamp: 1008 }
    ];
    assert.deepEqual(computeKinematicPredictionPoints(stationary, []), []);

    // Sharp reversal must suppress overshoot
    const reversal = [
      { x: 100, y: 100, timeStamp: 1000 },
      { x: 120, y: 100, timeStamp: 1008 },
      { x: 110, y: 100, timeStamp: 1016 }
    ];
    assert.deepEqual(computeKinematicPredictionPoints(reversal, []), []);
  });

  it('produces smooth midpoint quadratic segments with progressive tip tapering for pen', () => {
    const pts = [[0, 0], [10, 2], [22, 10], [34, 24]];
    const segs = computeTaperedPredictionSegments(pts, 4.0, { tool: 'pen' });
    assert.equal(segs.length, 3);
    assert.equal(segs[0].width, 4.0);
    assert.ok(segs[1].width < segs[0].width);
    assert.ok(segs[2].width < segs[1].width);
    // Continuity from segment end to next segment start
    assert.equal(segs[0].x1, segs[1].x0);
    assert.equal(segs[1].x1, segs[2].x0);

    // Highlighter stays constant width
    const hlSegs = computeTaperedPredictionSegments(pts, 12.0, { tool: 'highlighter' });
    assert.ok(hlSegs.every((s) => s.width === 12.0));
  });

  it('adapts kinematic prediction horizon dynamically to display refresh interval and stabilizer tier', () => {
    const h60 = computeDynamicPredictionHorizonMs({ frameMedianDtMs: 16.67, stabilization: 0.30 });
    const h120 = computeDynamicPredictionHorizonMs({ frameMedianDtMs: 8.33, stabilization: 0.30 });
    const h240 = computeDynamicPredictionHorizonMs({ frameMedianDtMs: 4.17, stabilization: 0.30 });
    const h60Calligraphic = computeDynamicPredictionHorizonMs({ frameMedianDtMs: 16.67, stabilization: 0.95 });

    assert.ok(h60 > 13 && h60 < 16, `expected ~14.7ms at 60Hz, got ${h60}`);
    assert.ok(h120 > 6.8 && h120 < 9.0, `expected ~7.3ms at 120Hz, got ${h120}`);
    assert.ok(h240 >= 6.5 && h240 <= h120, '240Hz stays bounded without overshoot');
    assert.ok(h60Calligraphic > h60 + 2.5, 'high calligraphic stabilizer compensates slightly with extended lookahead');
  });
});
