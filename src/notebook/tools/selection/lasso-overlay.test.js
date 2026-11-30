import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getVisualBoundingBoxFromReal,
  isPointInBBox,
  getHandlePositions,
  hitTestHandleAtScale,
  findClosestPointInItems
} from './lasso-overlay.js';

test('getVisualBoundingBoxFromReal enforces minimum scaled box centered around small selection', () => {
  const expanded = getVisualBoundingBoxFromReal(
    { minX: 100, maxX: 108, minY: 200, maxY: 210, width: 8, height: 10 },
    2
  );
  // minSize = 40 / 2 = 20 around center (104, 205)
  assert.deepEqual(expanded, {
    minX: 94,
    maxX: 114,
    minY: 195,
    maxY: 215,
    width: 20,
    height: 20
  });

  const unchanged = getVisualBoundingBoxFromReal(
    { minX: 10, maxX: 110, minY: 20, maxY: 80, width: 100, height: 60 },
    1
  );
  assert.deepEqual(unchanged, {
    minX: 10,
    maxX: 110,
    minY: 20,
    maxY: 80,
    width: 100,
    height: 60
  });
});

test('isPointInBBox and hitTestHandleAtScale respect boundaries and zoom scale', () => {
  const bbox = { minX: 50, maxX: 150, minY: 60, maxY: 160, width: 100, height: 100 };
  assert.equal(isPointInBBox({ x: 50, y: 100 }, bbox), true);
  assert.equal(isPointInBBox({ x: 151, y: 100 }, bbox), false);

  const handles = getHandlePositions(bbox);
  assert.deepEqual(handles, {
    nw: { x: 50, y: 60 },
    se: { x: 150, y: 160 }
  });

  assert.equal(hitTestHandleAtScale({ x: 54, y: 64 }, bbox, 1), 'nw');
  assert.equal(hitTestHandleAtScale({ x: 145, y: 155 }, bbox, 1), 'se');
  // At 2x zoom hit radius is 8px, so distance sqrt(10^2 + 0) = 10 misses
  assert.equal(hitTestHandleAtScale({ x: 60, y: 60 }, bbox, 2), null);
});

test('findClosestPointInItems inspects both stroke points and textbox corners', () => {
  const closestStrokePt = findClosestPointInItems(
    { x: 11, y: 21 },
    [{ points: [{ x: 10, y: 20 }, { x: 80, y: 80 }] }],
    [{ x: 200, y: 200, width: 100, height: 40 }]
  );
  assert.deepEqual(closestStrokePt, { x: 10, y: 20 });

  const closestCorner = findClosestPointInItems(
    { x: 298, y: 242 },
    [{ points: [{ x: 10, y: 20 }] }],
    [{ x: 200, y: 200, width: 100, height: 40 }]
  );
  assert.deepEqual(closestCorner, { x: 300, y: 240 });

  // Rotated 90° clockwise around center (250, 220): width 100, height 40 -> corners span x:[230..270], y:[170..270]
  const rotatedCorner = findClosestPointInItems(
    { x: 268, y: 268 },
    [],
    [{ x: 200, y: 200, width: 100, height: 40, angle: Math.PI / 2 }]
  );
  assert.ok(Math.abs(rotatedCorner.x - 270) < 1e-6);
  assert.ok(Math.abs(rotatedCorner.y - 270) < 1e-6);
});
