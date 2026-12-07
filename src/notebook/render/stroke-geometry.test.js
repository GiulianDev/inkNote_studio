import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  setNonEnumerable,
  getRawStrokeBBox,
  getStrokeBBox,
  getStrokeBBoxRect,
  invalidateStrokeBBox,
  invalidateStrokePacked,
  translateStrokeInPlace,
  mergeDirtyBBox,
  clampDirtyRect,
  bboxesOverlap,
  computePolygonBBox,
  isPointInPolygon,
  getSelectionBBoxFromItems,
  computeSegmentSteps,
  computePlatformSegmentSteps,
  computeCurveWeight,
  prepareSegmentCurve,
  evalSegmentCurveInto
} from './stroke-geometry.js';
import {
  buildContinuousInkRibbonGeometry,
  fillContinuousInkRibbon
} from './ink-ribbon.js';

describe('stroke-geometry: bbox cache & non-enumerability', () => {
  it('computes and caches non-enumerable _bbox, recomputes when points grow', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      points: [
        { x: 10, y: 20 },
        { x: 50, y: 40 },
        { x: 30, y: 80 }
      ]
    };

    const b1 = getRawStrokeBBox(stroke);
    assert.deepEqual(b1, { minX: 10, maxX: 50, minY: 20, maxY: 80, len: 3 });
    // Cached object identity reused when length is unchanged
    assert.equal(getRawStrokeBBox(stroke), b1);
    // Non-enumerable: must not pollute Object.keys or JSON serialization
    assert.equal(Object.prototype.hasOwnProperty.call(stroke, '_bbox'), true);
    assert.equal(Object.keys(stroke).includes('_bbox'), false);
    assert.equal(JSON.parse(JSON.stringify(stroke))._bbox, undefined);

    // Growing points automatically invalidates via len mismatch
    stroke.points.push({ x: 120, y: 5 });
    const b2 = getRawStrokeBBox(stroke);
    assert.notEqual(b2, b1);
    assert.deepEqual(b2, { minX: 10, maxX: 120, minY: 5, maxY: 80, len: 4 });
  });

  it('returns padded bbox and unclamped integer rect', () => {
    const stroke = {
      tool: 'pen',
      points: [{ x: 4.2, y: 8.7 }, { x: 20.1, y: 30.3 }]
    };
    const padded = getStrokeBBox(stroke, 10);
    assert.deepEqual(padded, {
      minX: 4.2 - 10,
      maxX: 20.1 + 10,
      minY: 8.7 - 10,
      maxY: 30.3 + 10
    });

    const rect = getStrokeBBoxRect(stroke, 12);
    assert.deepEqual(rect, {
      x: Math.floor(4.2 - 12),
      y: Math.floor(8.7 - 12),
      w: Math.ceil(20.1 + 12) - Math.floor(4.2 - 12),
      h: Math.ceil(30.3 + 12) - Math.floor(8.7 - 12)
    });
  });

  it('handles empty or null strokes safely', () => {
    assert.equal(getRawStrokeBBox(null), null);
    assert.equal(getRawStrokeBBox({ points: [] }), null);
    assert.equal(getStrokeBBox({ points: [] }, 10), null);
    assert.equal(getStrokeBBoxRect({ points: [] }, 10), null);
  });
});

describe('stroke-geometry: translateStrokeInPlace & invalidation', () => {
  it('shifts points, _bbox, _hlPts, and _cacheCanvas.bbox without clearing bitmap ref', () => {
    const fakeCanvas = { tag: 'bitmap' };
    const stroke = {
      tool: 'highlighter',
      points: [{ x: 10, y: 15 }, { x: 40, y: 55 }]
    };
    getRawStrokeBBox(stroke);
    setNonEnumerable(stroke, '_hlPts', [{ x: 11, y: 14 }, { x: 39, y: 56 }]);
    setNonEnumerable(stroke, '_hlPtsLen', 2);
    setNonEnumerable(stroke, '_postSmoothCache', {
      key: '2|50|hybrid|desktop|100',
      points: [{ x: 10, y: 15 }, { x: 40, y: 55 }]
    });
    setNonEnumerable(stroke, '_cacheCanvas', {
      canvas: fakeCanvas,
      bbox: { x: -10, y: -5, w: 80, h: 90 }
    });
    setNonEnumerable(stroke, '_liveWidths', { len: 2, baseWidths: [3, 4] });
    setNonEnumerable(stroke, '_renderVectorsCache', { key: 'k', widths: [3, 4] });

    translateStrokeInPlace(stroke, 25, -10);

    assert.deepEqual(stroke.points, [{ x: 35, y: 5 }, { x: 65, y: 45 }]);
    assert.deepEqual(stroke._bbox, { minX: 35, maxX: 65, minY: 5, maxY: 45, len: 2 });
    assert.deepEqual(stroke._hlPts, [{ x: 36, y: 4 }, { x: 64, y: 46 }]);
    assert.deepEqual(stroke._postSmoothCache.points, [{ x: 35, y: 5 }, { x: 65, y: 45 }]);
    assert.equal(stroke._cacheCanvas.canvas, fakeCanvas);
    assert.deepEqual(stroke._cacheCanvas.bbox, { x: 15, y: -15, w: 80, h: 90 });

    invalidateStrokeBBox(stroke);
    assert.equal(stroke._bbox, null);
    assert.equal(stroke._hlPts, null);
    assert.equal(stroke._hlPtsLen, 0);
    assert.equal(stroke._postSmoothCache, null);
    assert.equal(stroke._liveWidths, null);
    assert.equal(stroke._renderVectorsCache, null);
  });
});

describe('stroke-geometry: broad-phase polygon & selection bbox', () => {
  it('detects bbox overlap and polygon inclusion accurately', () => {
    const square = [
      { x: 100, y: 100 },
      { x: 200, y: 100 },
      { x: 200, y: 200 },
      { x: 100, y: 200 }
    ];
    const polyBox = computePolygonBBox(square);
    assert.deepEqual(polyBox, { minX: 100, maxX: 200, minY: 100, maxY: 200 });

    assert.equal(bboxesOverlap(polyBox, { minX: 210, maxX: 260, minY: 110, maxY: 180 }), false);
    assert.equal(bboxesOverlap(polyBox, { minX: 210, maxX: 260, minY: 110, maxY: 180 }, 12), true);
    assert.equal(bboxesOverlap(polyBox, { minX: 150, maxX: 260, minY: 150, maxY: 260 }), true);

    assert.equal(isPointInPolygon({ x: 150, y: 150 }, square), true);
    assert.equal(isPointInPolygon({ x: 99, y: 150 }, square), false);
  });

  it('combines strokes and textBoxes in getSelectionBBoxFromItems', () => {
    const strokes = [
      { points: [{ x: 20, y: 30 }, { x: 80, y: 90 }] }
    ];
    const textBoxes = [
      { x: 100, y: 10, width: 150, height: 40 }
    ];
    const box = getSelectionBBoxFromItems(strokes, textBoxes, 5);
    assert.deepEqual(box, {
      minX: 15,
      maxX: 255,
      minY: 5,
      maxY: 95,
      width: 240,
      height: 90
    });
    assert.equal(getSelectionBBoxFromItems([], []), null);
  });

  it('computes segment interpolation steps within expected bounds', () => {
    assert.equal(computeSegmentSteps(1, 0), 1);
    assert.equal(computeSegmentSteps(6, 0), 1);
    assert.ok(computeSegmentSteps(12, 1) >= 4);
    assert.ok(computeSegmentSteps(6, 0.5) >= 3);
  });

  it('invalidates _packedCache on translateStrokeInPlace, invalidateStrokeBBox, and invalidateStrokePacked', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      points: [{ x: 10, y: 20 }]
    };
    setNonEnumerable(stroke, '_packedCache', { count: 1 });
    assert.ok(stroke._packedCache);
    assert.equal(Object.keys(stroke).includes('_packedCache'), false);

    translateStrokeInPlace(stroke, 5, -5);
    assert.equal(stroke._packedCache, null);

    setNonEnumerable(stroke, '_packedCache', { count: 1 });
    invalidateStrokeBBox(stroke);
    assert.equal(stroke._packedCache, null);

    setNonEnumerable(stroke, '_packedCache', { count: 1 });
    invalidateStrokePacked(stroke);
    assert.equal(stroke._packedCache, null);
  });

  it('merges and clamps dirtyRect bounds safely', () => {
    let dirty = mergeDirtyBBox(null, 20, 60, 30, 90);
    dirty = mergeDirtyBBox(dirty, -15, 50, 40, 1200);
    assert.deepEqual(dirty, { minX: -15, maxX: 60, minY: 30, maxY: 1200 });

    const clamped = clampDirtyRect(dirty, 794, 1123);
    assert.deepEqual(clamped, { minX: 0, maxX: 60, minY: 30, maxY: 1123 });

    assert.equal(clampDirtyRect({ minX: 800, maxX: 900, minY: 10, maxY: 50 }, 794, 1123), null);
    assert.equal(clampDirtyRect(null, 794, 1123), null);
  });

  it('recomputes selection bbox after in-place coordinate shift when invalidateStrokeBBox is called', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      points: [
        { x: 100, y: 120 },
        { x: 180, y: 200 }
      ]
    };

    // Populate _bbox at original position (e.g. offset clamping before shift)
    const originalBox = getSelectionBBoxFromItems([stroke], [], 0);
    assert.deepEqual(originalBox, {
      minX: 100,
      maxX: 180,
      minY: 120,
      maxY: 200,
      width: 80,
      height: 80
    });

    // Mutate points in-place keeping length identical (as _pasteItemsIntoPage does)
    for (const pt of stroke.points) {
      pt.x += 20;
      pt.y += 20;
    }
    invalidateStrokeBBox(stroke);

    const shiftedBox = getSelectionBBoxFromItems([stroke], [], 0);
    assert.deepEqual(shiftedBox, {
      minX: 120,
      maxX: 200,
      minY: 140,
      maxY: 220,
      width: 80,
      height: 80
    });
  });

  it('keeps fillContinuousInkRibbon Canvas2D output identical to buildContinuousInkRibbonGeometry across buffer growth', () => {
    // 1. Force Float64Array buffer growth beyond initial 1024 spine capacity
    const hugePts = [];
    const hugeWidths = [];
    for (let i = 0; i < 650; i++) {
      hugePts.push({ x: 10 + i * 8, y: 100 + Math.sin(i * 0.25) * 18 });
      hugeWidths.push(3.5 + (i % 5) * 0.4);
    }
    const noopCtx = {
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      closePath() {},
      fill() {}
    };
    fillContinuousInkRibbon(noopCtx, hugePts, hugeWidths, 0.8, 'desktop', 0.22);

    // 2. Smooth curve after large buffer growth: zero stale buffer leakage
    const smallPts = [
      { x: 20, y: 20 },
      { x: 60, y: 24 },
      { x: 95, y: 45 },
      { x: 70, y: 95 },
      { x: 35, y: 115 }
    ];
    const smallWidths = [4.0, 4.4, 5.0, 4.2, 3.8];

    const recordedPaths = [];
    let activePath = null;
    const mockCtx = {
      beginPath() {
        activePath = [];
      },
      moveTo(x, y) {
        activePath.push({ op: 'M', x, y });
      },
      lineTo(x, y) {
        activePath.push({ op: 'L', x, y });
      },
      arc(x, y, r) {
        activePath.push({ op: 'A', x, y, r });
      },
      closePath() {
        activePath.push({ op: 'Z' });
      },
      fill() {
        recordedPaths.push(activePath);
      }
    };

    fillContinuousInkRibbon(mockCtx, smallPts, smallWidths, 0.85, 'desktop', 0.22);
    const geom = buildContinuousInkRibbonGeometry(smallPts, smallWidths, 0.85, 'desktop', 0.22);

    assert.equal(geom.dot, null);
    assert.ok(geom.outline && geom.outline.length > 10);
    assert.equal(recordedPaths.length, 1);

    const outlineOps = recordedPaths[0];
    assert.equal(outlineOps[outlineOps.length - 1].op, 'Z');
    const tracedOutlinePts = outlineOps.slice(0, -1).map((o) => ({ x: o.x, y: o.y }));
    assert.deepEqual(tracedOutlinePts, geom.outline);

    // 3. Sharp hairpin reversal emits matching sharpCaps circles + outline
    recordedPaths.length = 0;
    const hairpinPts = [
      { x: 20, y: 40 },
      { x: 85, y: 40 },
      { x: 25, y: 44 }
    ];
    const hairpinWidths = [5.0, 5.0, 5.0];
    fillContinuousInkRibbon(mockCtx, hairpinPts, hairpinWidths, 0.2, 'desktop', 0.22);
    const hairpinGeom = buildContinuousInkRibbonGeometry(hairpinPts, hairpinWidths, 0.2, 'desktop', 0.22);
    assert.ok(hairpinGeom.sharpCaps.length >= 1, 'expected sharp corner cap on hairpin turn');
    assert.equal(recordedPaths.length, 2, 'expected outline fill + sharpCaps fill');
    assert.deepEqual(
      recordedPaths[0].slice(0, -1).map((o) => ({ x: o.x, y: o.y })),
      hairpinGeom.outline
    );
    assert.deepEqual(
      recordedPaths[1].filter((o) => o.op === 'A').map((o) => ({ x: o.x, y: o.y, r: o.r })),
      hairpinGeom.sharpCaps
    );

    // 4. Collapsed dot case
    recordedPaths.length = 0;
    const dotPts = [{ x: 42, y: 84 }, { x: 42.1, y: 84.1 }];
    const dotWidths = [2.4, 2.4];
    fillContinuousInkRibbon(mockCtx, dotPts, dotWidths, 0.85, 'desktop', 0.22);
    const dotGeom = buildContinuousInkRibbonGeometry(dotPts, dotWidths, 0.85, 'desktop', 0.22);
    assert.ok(dotGeom.dot);
    assert.equal(recordedPaths.length, 1);
    assert.deepEqual(recordedPaths[0], [{ op: 'A', x: dotGeom.dot.x, y: dotGeom.dot.y, r: dotGeom.dot.r }]);
  });

  it('bypasses Catmull-Rom curve subdivision at smoothing=0 and keeps Centripetal Catmull-Rom loop-free when > 0', () => {
    assert.equal(computeSegmentSteps(1.0, 0), 1);
    assert.equal(computeSegmentSteps(12, 0), 1, 'smoothing=0 must render raw 1:1 segments');
    assert.equal(computeCurveWeight(0), 0);

    assert.ok(computeSegmentSteps(2.0, 0.85) >= 2);
    assert.ok(computeSegmentSteps(6.0, 0.20) >= 3);
    assert.ok(computeSegmentSteps(18, 0.25) >= 4);
    assert.ok(computeSegmentSteps(25, 0.80) >= 5);
    assert.equal(computePlatformSegmentSteps(34, 0.9, 'desktop'), 6);
    assert.equal(computePlatformSegmentSteps(40, 0.85, 'ios'), 5);

    assert.ok(computeCurveWeight(0.01) > 0 && computeCurveWeight(0.01) < 0.20, 'low smoothing=1% Catmull-Rom weight must start gently near 0');
    assert.ok(computeCurveWeight(0.01) < computeCurveWeight(0.25) && computeCurveWeight(0.25) < computeCurveWeight(0.50));
    assert.ok(computeCurveWeight(0.50) > 0.60 && computeCurveWeight(1.0) === 1.0);

    const cCurve = {};
    const cOut = {};
    const cp0 = { x: 0, y: 20 };
    const cp1 = { x: 20, y: 0 };
    const cp2 = { x: 40, y: 0 };
    const cp3 = { x: 60, y: 20 };

    prepareSegmentCurve(cCurve, cp0, cp1, cp2, cp3, 20, 0);
    evalSegmentCurveInto(cOut, cp1, cp2, cCurve, 0.5);
    assert.ok(Math.abs(cOut.y) < 1e-6, `smoothing=0 must keep exact chord midpoint (got y=${cOut.y})`);

    prepareSegmentCurve(cCurve, cp0, cp1, cp2, cp3, 20, 0.5);
    assert.equal(cCurve.linear, false);
    evalSegmentCurveInto(cOut, cp1, cp2, cCurve, 0.5);
    assert.ok(cOut.y < -0.5, `smoothing > 0 spline midpoint must arch smoothly (got y=${cOut.y})`);

    // Extreme uneven segment ratio: 35px -> 3px -> 38px must never create cusps or loops
    const p0 = { x: 0, y: 0 };
    const p1 = { x: 35, y: 0 };
    const p2 = { x: 38, y: 2 };
    const p3 = { x: 76, y: 38 };
    const curve = {};
    const out = {};
    prepareSegmentCurve(curve, p0, p1, p2, p3, Math.hypot(3, 2), 0.95);
    let prevX = p1.x;
    for (let i = 1; i <= 8; i++) {
      evalSegmentCurveInto(out, p1, p2, curve, i / 8);
      assert.ok(out.x >= prevX - 0.05 && out.x <= p2.x + 0.3, `monotonic non-looping x (got ${out.x} vs prev ${prevX})`);
      assert.ok(out.y >= -0.4 && out.y <= 2.4, `bounded centripetal y (got ${out.y})`);
      prevX = out.x;
    }
  });
});



