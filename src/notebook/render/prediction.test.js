import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PREDICTION_ALPHA,
  acquirePredictionContext,
  computePredictionPolylinePoints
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
});
