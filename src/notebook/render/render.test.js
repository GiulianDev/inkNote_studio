import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import { setNonEnumerable } from './stroke-geometry.js';
import {
  installStrokeBitmapEntry,
  invalidateStrokeBitmap,
  shouldPrewarmStrokeInWorker
} from './stroke-cache.js';
import { computeStrokeBitmapSpec } from './stroke-bitmap-core.js';
import { drawStrokeWithCache, redrawPageCanvas } from './render.js';

function makePoints(count, xOffset = 20, yOffset = 30) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    pts.push({
      x: xOffset + i * 6,
      y: yOffset + Math.sin(i * 0.4) * 5,
      pressure: 0.45,
      tiltX: 0,
      tiltY: 0,
      speed: 2,
      timeStamp: 1000 + i * 8
    });
  }
  return pts;
}

function createMockMainCtx() {
  const ops = [];
  return {
    ops,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineWidth: 1,
    strokeStyle: '#000',
    fillStyle: '#000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save() { ops.push('save'); },
    restore() { ops.push('restore'); },
    setTransform() {},
    scale() {},
    translate() {},
    clearRect() { ops.push('clearRect'); },
    beginPath() {},
    closePath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    setLineDash() {},
    fillRect() {},
    stroke() { ops.push('stroke'); },
    fill() { ops.push('fill'); },
    drawImage() { ops.push('drawImage'); },
    getTransform() { return { a: 1, b: 0 }; }
  };
}

describe('deferred _cacheCanvas & skipCacheBuild', () => {
  it('skips pending post-smooth strokes in shouldPrewarmStrokeInWorker until ready and cached', () => {
    const shortStroke = { tool: 'pen', size: 3, points: makePoints(5) };
    assert.equal(shouldPrewarmStrokeInWorker(shortStroke, 1, false, 0, 'auto'), false);

    const pendingStroke = { tool: 'pen', size: 3, smoothing: 0.3, points: makePoints(14) };
    setNonEnumerable(pendingStroke, '_postSmoothPending', true);
    assert.equal(shouldPrewarmStrokeInWorker(pendingStroke, 1, false, 0.3, 'auto'), false);

    setNonEnumerable(pendingStroke, '_postSmoothPending', false);
    assert.equal(shouldPrewarmStrokeInWorker(pendingStroke, 1, false, 0.3, 'auto'), true);

    const spec = computeStrokeBitmapSpec(pendingStroke, 1, false, 0.3, 'auto');
    assert.ok(spec);
    const fakeBitmap = { width: spec.pxW, height: spec.pxH, close() {} };
    installStrokeBitmapEntry(pendingStroke, fakeBitmap, spec);
    assert.equal(shouldPrewarmStrokeInWorker(pendingStroke, 1, false, 0.3, 'auto'), false);

    invalidateStrokeBitmap(pendingStroke);
    assert.equal(shouldPrewarmStrokeInWorker(pendingStroke, 1, false, 0.3, 'auto'), true);
  });

  it('draws via renderFullStroke without allocating _cacheCanvas when skipCacheBuild=true and reuses existing bitmaps', () => {
    const prevShowRuled = state.paperType;
    try {
      const ctx = createMockMainCtx();
      const uncachedStroke = { tool: 'pen', size: 3, color: '#000000', opacity: 1, smoothing: 0, points: makePoints(16) };

      drawStrokeWithCache(ctx, uncachedStroke, 1, false, false, 1, true);
      assert.equal(uncachedStroke._cacheCanvas ?? null, null, 'skipCacheBuild must not build _cacheCanvas on main thread');
      assert.ok(uncachedStroke._renderVectorsCache, 'renderFullStroke still populates _renderVectorsCache');
      assert.ok(ctx.ops.includes('fill') || ctx.ops.includes('stroke'));
      assert.equal(ctx.ops.includes('drawImage'), false);

      // Once background worker installs _cacheCanvas, redrawPageCanvas with skipCacheBuild=true uses cached drawImage
      const cachedStroke = { tool: 'pen', size: 3, color: '#000000', opacity: 1, smoothing: 0, points: makePoints(16, 40, 80) };
      const spec = computeStrokeBitmapSpec(cachedStroke, 1, false, 0, 'auto');
      const fakeBitmap = { width: spec.pxW, height: spec.pxH, close() {} };
      installStrokeBitmapEntry(cachedStroke, fakeBitmap, spec);

      const pageCtx = createMockMainCtx();
      const pageData = {
        canvas: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
        ctx: pageCtx,
        dpr: 1,
        strokes: [cachedStroke, uncachedStroke],
        textBoxes: []
      };
      redrawPageCanvas(pageData, false, {
        skipBackground: true,
        skipTextBoxes: true,
        skipCacheBuild: true
      });
      assert.ok(pageCtx.ops.includes('drawImage'), 'already-cached stroke is blitted via drawImage');
      assert.equal(uncachedStroke._cacheCanvas ?? null, null, 'uncached stroke stays uncached on main thread');

      invalidateStrokeBitmap(cachedStroke);
    } finally {
      state.paperType = prevShowRuled;
    }
  });
});
