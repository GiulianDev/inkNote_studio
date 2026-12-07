import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeDynamicExitTaper,
  computeFullStrokePointsAndWidths,
  drawIncrementalBatch,
  invalidateStrokeLiveWidths,
  invalidateStrokeRenderVectors
} from './stroke-renderer.js';
import { invalidateStrokeBBox, setNonEnumerable } from './stroke-geometry.js';

describe('dynamic exit taper on fountain pen strokes', () => {
  it('tapers fast lift-off flicks sharply while keeping slow firm stops full', () => {
    const firmStopPts = [
      { x: 0, y: 0, pressure: 0.65, speed: 3.0, pointerType: 'pen' },
      { x: 10, y: 0, pressure: 0.65, speed: 2.5, pointerType: 'pen' },
      { x: 18, y: 0, pressure: 0.65, speed: 1.5, pointerType: 'pen' },
      { x: 22, y: 0, pressure: 0.64, speed: 0.5, pointerType: 'pen' },
      { x: 23, y: 0, pressure: 0.64, speed: 0.2, pointerType: 'pen' }
    ];

    const fastFlickPts = [
      { x: 0, y: 0, pressure: 0.65, speed: 4.0, pointerType: 'pen' },
      { x: 14, y: 0, pressure: 0.60, speed: 6.5, pointerType: 'pen' },
      { x: 30, y: 0, pressure: 0.48, speed: 8.5, pointerType: 'pen' },
      { x: 48, y: 0, pressure: 0.22, speed: 10.5, pointerType: 'pen' },
      { x: 66, y: 0, pressure: 0.06, speed: 11.5, pointerType: 'pen' }
    ];

    const firmTipTaper = computeDynamicExitTaper(firmStopPts, 4, 'pen', true);
    const flickTipTaper = computeDynamicExitTaper(fastFlickPts, 4, 'pen', true);
    const flickPrevTaper = computeDynamicExitTaper(fastFlickPts, 3, 'pen', true);

    assert.ok(firmTipTaper >= 0.92, `firm stop should keep nearly full nib (got ${firmTipTaper})`);
    assert.ok(flickTipTaper <= 0.45, `fast flick should taper sharply (got ${flickTipTaper})`);
    assert.ok(flickPrevTaper > flickTipTaper && flickPrevTaper < 0.78);

    // Entry taper and includeExit=false behavior remain intact
    assert.equal(computeDynamicExitTaper(fastFlickPts, 0, 'pen', true), 0.86);
    assert.equal(computeDynamicExitTaper(fastFlickPts, 1, 'pen', true), 0.94);
    assert.equal(computeDynamicExitTaper(fastFlickPts, 4, 'pen', false), 1.0);
    assert.equal(computeDynamicExitTaper(fastFlickPts, 4, 'marker', true), 1.0);
  });

  it('produces narrower final rendered widths on fast flick strokes than firm stops', () => {
    const makeStroke = (points) => ({
      tool: 'pen',
      color: '#111111',
      size: 6,
      smoothing: 0.3,
      points
    });

    const firmRes = computeFullStrokePointsAndWidths(makeStroke([
      { x: 0, y: 0, pressure: 0.55, speed: 2.0, pointerType: 'pen' },
      { x: 10, y: 0, pressure: 0.55, speed: 1.5, pointerType: 'pen' },
      { x: 18, y: 0, pressure: 0.55, speed: 1.0, pointerType: 'pen' },
      { x: 22, y: 0, pressure: 0.55, speed: 0.4, pointerType: 'pen' },
      { x: 23, y: 0, pressure: 0.55, speed: 0.1, pointerType: 'pen' }
    ]), 'desktop', 0.3);

    const flickRes = computeFullStrokePointsAndWidths(makeStroke([
      { x: 0, y: 0, pressure: 0.55, speed: 4.0, pointerType: 'pen' },
      { x: 14, y: 0, pressure: 0.55, speed: 6.5, pointerType: 'pen' },
      { x: 30, y: 0, pressure: 0.55, speed: 8.5, pointerType: 'pen' },
      { x: 48, y: 0, pressure: 0.55, speed: 10.5, pointerType: 'pen' },
      { x: 66, y: 0, pressure: 0.55, speed: 11.5, pointerType: 'pen' }
    ]), 'desktop', 0.3);

    const firmLastW = firmRes.widths[firmRes.widths.length - 1];
    const flickLastW = flickRes.widths[flickRes.widths.length - 1];
    assert.ok(flickLastW < firmLastW * 0.65, `expected flick tip width (${flickLastW}) < 65% of firm stop (${firmLastW})`);
  });

  it('bypasses post-smoothing completely for snapped shapes/arrowheads with smoothing=0 even under polynomial 90%', () => {
    const circlePts = [];
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      circlePts.push({ x: 300 + Math.cos(a) * 80, y: 300 + Math.sin(a) * 80, pressure: 0.5 });
    }
    const circleStroke = {
      tool: 'pen',
      color: '#111111',
      size: 4,
      smoothing: 0,
      points: circlePts
    };
    const circleRes = computeFullStrokePointsAndWidths(circleStroke, 'desktop', 0.9, {
      defaultSmoothingAlgorithm: 'polynomial'
    });
    assert.equal(circleRes.smoothness, 0);
    assert.equal(circleRes.renderPts, circlePts, 'Recognized circle with smoothing=0 must bypass post-smoothing 1:1');

    const chevronPts = [
      { x: 200, y: 185, pressure: 0.5 },
      { x: 220, y: 200, pressure: 0.5 },
      { x: 200, y: 215, pressure: 0.5 }
    ];
    const arrowRes = computeFullStrokePointsAndWidths({
      tool: 'pen',
      color: '#111111',
      size: 4,
      smoothing: 0,
      points: chevronPts
    }, 'desktop', 0.9, {
      defaultSmoothingAlgorithm: 'polynomial'
    });
    assert.equal(arrowRes.smoothness, 0);
    assert.equal(arrowRes.renderPts, chevronPts);
    assert.deepEqual(arrowRes.renderPts[1], { x: 220, y: 200, pressure: 0.5 });
  });

  it('draws pure linear segments in drawIncrementalBatch (no post-smoothing curves during live writing)', () => {
    const stroke = {
      tool: 'marker',
      color: '#111111',
      size: 6,
      opacity: 1,
      style: 'solid',
      smoothing: 0.85,
      smoothingAlgorithm: 'polynomial',
      points: [
        { x: 20, y: 80, pressure: 0.5 },
        { x: 60, y: 40, pressure: 0.5 },
        { x: 100, y: 80, pressure: 0.5 },
        { x: 140, y: 40, pressure: 0.5 }
      ]
    };

    const paths = [];
    let current = null;
    const ctx = {
      save() {},
      restore() {},
      setTransform() {},
      setLineDash() {},
      beginPath() { current = []; paths.push(current); },
      moveTo(x, y) { current.push({ op: 'M', x, y }); },
      lineTo(x, y) { current.push({ op: 'L', x, y }); },
      arc(x, y, r) { current.push({ op: 'A', x, y, r }); },
      closePath() { current.push({ op: 'Z' }); },
      fill() {}
    };

    drawIncrementalBatch(ctx, stroke, 1, 1, 0, 0);

    // Polygon pass is the first beginPath(): strictly 3 linear quads (3 moveTo + 9 lineTo), zero spline subdivision
    assert.ok(paths.length >= 2);
    const polyOps = paths[0];
    const quadCount = polyOps.filter((o) => o.op === 'M').length;
    const lineCount = polyOps.filter((o) => o.op === 'L').length;
    assert.equal(quadCount, 3, 'live incremental batch must emit exactly 1 linear quad per raw point pair');
    assert.equal(lineCount, 9, 'live incremental batch must not subdivide segments into Bezier/Catmull-Rom arcs');
  });

  it('populates non-enumerable _liveWidths incrementally and reuses _renderVectorsCache identically across tools', () => {
    const createNoopCtx = () => ({
      save() {},
      restore() {},
      setTransform() {},
      setLineDash() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      closePath() {},
      fill() {}
    });

    for (const tool of ['marker', 'pen']) {
      const points = [];
      for (let i = 0; i < 12; i++) {
        points.push({
          x: 10 + i * 8,
          y: 25 + Math.sin(i * 0.4) * 5,
          pressure: 0.2 + (i % 5) * 0.14,
          tiltX: tool === 'pen' ? 28 : 0,
          tiltY: 0,
          speed: 2.5 + (i % 3),
          pointerType: 'pen'
        });
      }

      const liveStroke = {
        tool,
        color: '#111111',
        size: 5,
        opacity: 1,
        style: 'solid',
        smoothing: 0,
        smoothingAlgorithm: 'auto',
        points: points.slice(0, 5)
      };

      const ctx = createNoopCtx();
      drawIncrementalBatch(ctx, liveStroke, 1, 1, 0, 0);
      assert.ok(liveStroke._liveWidths);
      assert.equal(liveStroke._liveWidths.len, 5);
      assert.equal(Object.keys(liveStroke).includes('_liveWidths'), false);

      const firstBatchRef = liveStroke._liveWidths.baseWidths;
      for (let i = 5; i < points.length; i++) {
        liveStroke.points.push(points[i]);
      }
      drawIncrementalBatch(ctx, liveStroke, 5, 1, 0, 0);
      assert.equal(liveStroke._liveWidths.len, 12);
      assert.equal(liveStroke._liveWidths.baseWidths, firstBatchRef, '_liveWidths buffer must grow in place without reallocating');

      const cachedFull = computeFullStrokePointsAndWidths(liveStroke, 'desktop', 0);
      const uncachedFull = computeFullStrokePointsAndWidths({
        tool,
        color: '#111111',
        size: 5,
        opacity: 1,
        style: 'solid',
        smoothing: 0,
        smoothingAlgorithm: 'auto',
        points: points.map((p) => ({ ...p }))
      }, 'desktop', 0);

      assert.deepEqual(cachedFull.widths, uncachedFull.widths, `${tool} widths reusing _liveWidths must match fresh calculation bit-for-bit`);
      assert.ok(liveStroke._renderVectorsCache);
      assert.equal(Object.keys(liveStroke).includes('_renderVectorsCache'), false);

      // Repeat call (e.g. HD zoom layer or buildStrokeBitmap) must return exact cached widths array
      const secondFull = computeFullStrokePointsAndWidths(liveStroke, 'desktop', 0);
      assert.equal(secondFull.widths, cachedFull.widths);

      // Updating _postSmoothCache or changing platform must invalidate _renderVectorsCache automatically
      const iosFull = computeFullStrokePointsAndWidths(liveStroke, 'ios', 0);
      assert.notEqual(iosFull.widths, cachedFull.widths);

      const smoothedPts = points.map((p) => ({ ...p, x: p.x + 1 }));
      setNonEnumerable(liveStroke, '_postSmoothCache', {
        key: '12|50|auto|desktop|100',
        points: smoothedPts
      });
      liveStroke.smoothing = 0.5;
      invalidateStrokeRenderVectors(liveStroke);
      const postRes = computeFullStrokePointsAndWidths(liveStroke, 'desktop', 0.5);
      assert.equal(postRes.renderPts, smoothedPts);

      liveStroke.points[0].pressure = 0.95;
      invalidateStrokeLiveWidths(liveStroke);
      assert.equal(liveStroke._liveWidths, null);
      assert.equal(liveStroke._renderVectorsCache, null);

      invalidateStrokeBBox(liveStroke);
      assert.equal(liveStroke._postSmoothCache, null);
    }
  });
});
