import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeStrokeBitmapSpec,
  getStrokeBitmap,
  installStrokeBitmapEntry,
  invalidateStrokeBitmap,
  clearStrokeCache,
  getStrokeCacheStats
} from './stroke-cache.js';

function makeStroke(count = 12, extra = {}) {
  const points = [];
  for (let i = 0; i < count; i++) {
    points.push({ x: 20 + i * 5, y: 30 + i * 2, pressure: 0.5 });
  }
  return {
    tool: 'pen',
    color: '#000000',
    size: 3,
    opacity: 1,
    style: 'solid',
    smoothing: 0.5,
    points,
    ...extra
  };
}

describe('stroke-cache ImageBitmap lifecycle', () => {
  afterEach(() => {
    clearStrokeCache();
  });

  it('computes spec only for cacheable strokes >= 10 points', () => {
    const shortStroke = makeStroke(5);
    assert.equal(computeStrokeBitmapSpec(shortStroke, 1.5, false, 0.5), null);

    const longStroke = makeStroke(12);
    const spec = computeStrokeBitmapSpec(longStroke, 1.5, false, 0.5);
    assert.ok(spec);
    assert.ok(spec.pxW > 0 && spec.pxH > 0);
    assert.equal(spec.len, 12);
    assert.equal(spec.opaqueAlpha, true);
  });

  it('installs, retrieves, and closes ImageBitmap-like surface on invalidation and clear', () => {
    const stroke = makeStroke(14);
    const spec = computeStrokeBitmapSpec(stroke, 1.5, false, 0.5);
    let closedCount = 0;
    const fakeBitmap = {
      width: spec.pxW,
      height: spec.pxH,
      close() { closedCount++; }
    };

    const installed = installStrokeBitmapEntry(stroke, fakeBitmap, spec);
    assert.ok(installed);
    assert.equal(getStrokeBitmap(stroke, 1.5, false, 0.5), installed);
    assert.equal(getStrokeCacheStats().entries, 1);

    invalidateStrokeBitmap(stroke);
    assert.equal(closedCount, 1);
    assert.equal(getStrokeBitmap(stroke, 1.5, false, 0.5), null);
    assert.equal(getStrokeCacheStats().entries, 0);
  });

  it('immediately closes surface if stroke length changed before worker install', () => {
    const stroke = makeStroke(12);
    const spec = computeStrokeBitmapSpec(stroke, 1, false, 0.5);
    stroke.points.push({ x: 99, y: 99, pressure: 0.5 });

    let closedCount = 0;
    const staleBitmap = {
      width: spec.pxW,
      height: spec.pxH,
      close() { closedCount++; }
    };

    const res = installStrokeBitmapEntry(stroke, staleBitmap, spec);
    assert.equal(res, null);
    assert.equal(closedCount, 1);
  });
});
