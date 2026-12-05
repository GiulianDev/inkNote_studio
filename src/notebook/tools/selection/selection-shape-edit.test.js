import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectEditableShapeGeometry,
  rebuildShapeStrokePoints,
  applyVertexEditToVertices,
  getShapeSelectionFrameBox,
  getSelectionControlsLayout,
  hitTestSelectionControlAtScale,
  getOppositeEdgeHandle,
  computePureRotationDeltaAngle,
  computeRotatedSelectionItems,
  computeUniformScaleFromCorner,
  computeAxisScaleFromEdge,
  isPointInSelectionDragArea
} from './selection-shape-edit.js';
import { detectGeometricShape } from '../shapes/geometric-shapes.js';
import { buildStraightLinePoints } from '../shapes/line-snap.js';

function makeRectPoints(x0, y0, x1, y1) {
  return rebuildShapeStrokePoints('rectangle', [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 }
  ]);
}

function makeTriPoints(v0, v1, v2) {
  return rebuildShapeStrokePoints('triangle', [v0, v1, v2]);
}

test('detectEditableShapeGeometry detects lines, triangles, rectangles, and deformed quads while rejecting circles and multi-strokes', () => {
  const lineStroke = { tool: 'pen', points: buildStraightLinePoints({ x: 50, y: 80 }, { x: 250, y: 140 }) };
  const lineGeo = detectEditableShapeGeometry([lineStroke]);
  assert.equal(lineGeo?.kind, 'line');
  assert.equal(lineGeo?.closed, false);
  assert.equal(lineGeo?.vertices.length, 2);
  assert.deepEqual(lineGeo.vertices[0], { x: 50, y: 80 });
  assert.deepEqual(lineGeo.vertices[1], { x: 250, y: 140 });

  const triStroke = {
    tool: 'pen',
    points: makeTriPoints({ x: 200, y: 100 }, { x: 320, y: 260 }, { x: 90, y: 260 })
  };
  const triGeo = detectEditableShapeGeometry([triStroke]);
  assert.equal(triGeo?.kind, 'triangle');
  assert.equal(triGeo?.closed, true);
  assert.equal(triGeo?.vertices.length, 3);

  const rectStroke = { tool: 'pen', points: makeRectPoints(100, 120, 280, 230) };
  const rectGeo = detectEditableShapeGeometry([rectStroke]);
  assert.equal(rectGeo?.kind, 'rectangle');
  assert.equal(rectGeo?.closed, true);
  assert.equal(rectGeo?.vertices.length, 4);

  // Deformed quad (dragging one corner of a rectangle) stays editable with 4 vertices
  const edited = applyVertexEditToVertices(rectGeo.vertices, 1, { x: 310, y: 95 }, { kind: 'rectangle' });
  const quadStroke = { tool: 'pen', points: rebuildShapeStrokePoints('quad', edited.vertices) };
  const quadGeo = detectEditableShapeGeometry([quadStroke]);
  assert.equal(quadGeo?.kind, 'quad');
  assert.equal(quadGeo?.vertices.length, 4);

  // Circle must NOT be detected as polygon vertices
  const circlePts = [];
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    circlePts.push({ x: 200 + Math.cos(a) * 60, y: 200 + Math.sin(a) * 60, pressure: 0.5 });
  }
  const circleShape = detectGeometricShape(circlePts);
  assert.equal(circleShape?.kind, 'circle');
  assert.equal(detectEditableShapeGeometry([{ tool: 'pen', points: circleShape.points }]), null);

  // Multi-stroke or textbox present -> null
  assert.equal(detectEditableShapeGeometry([lineStroke, triStroke]), null);
  assert.equal(detectEditableShapeGeometry([lineStroke], [{ x: 10, y: 10, width: 100, height: 30 }]), null);
});

test('applyVertexEditToVertices snaps lines cleanly within 2.5 deg and leaves other angles free', () => {
  const base = [{ x: 100, y: 200 }, { x: 300, y: 200 }];
  const nearHoriz = applyVertexEditToVertices(base, 1, { x: 300, y: 204 }, { kind: 'line' });
  assert.equal(nearHoriz.snappedAxis, 'h');
  assert.equal(nearHoriz.vertices[1].y, 200);

  const angled = applyVertexEditToVertices(base, 1, { x: 300, y: 260 }, { kind: 'line' });
  assert.equal(angled.snappedAxis, null);
  assert.deepEqual(angled.vertices[1], { x: 300, y: 260 });
});

test('getSelectionControlsLayout separates polygon vertex handles from padded outer corner grips and prioritizes vertex hit-test', () => {
  const realBBox = { minX: 100, maxX: 260, minY: 120, maxY: 220, width: 160, height: 100 };
  const shapeGeo = {
    kind: 'rectangle',
    closed: true,
    vertices: [
      { x: 100, y: 120 },
      { x: 260, y: 120 },
      { x: 260, y: 220 },
      { x: 100, y: 220 }
    ]
  };
  const frameBox = getShapeSelectionFrameBox(realBBox, 1, shapeGeo);
  assert.equal(frameBox.minX, 86);
  assert.equal(frameBox.maxX, 274);

  const controls = getSelectionControlsLayout({ frameBox, scale: 1, shapeGeo });
  assert.equal(controls.vertices.length, 4);
  assert.equal(hitTestSelectionControlAtScale({ x: 100, y: 120 }, controls, 1), 'vertex:0');
  assert.equal(hitTestSelectionControlAtScale({ x: 86, y: 106 }, controls, 1), 'nw');
  assert.equal(hitTestSelectionControlAtScale({ x: 274, y: 106 }, controls, 1), 'ne');
  assert.equal(hitTestSelectionControlAtScale({ x: 86, y: 234 }, controls, 1), 'sw');
  assert.equal(hitTestSelectionControlAtScale({ x: 274, y: 234 }, controls, 1), 'se');
  assert.equal(hitTestSelectionControlAtScale(controls.rotate, controls, 1), 'rotate');
});

test('computeRotatedSelectionItems rotates rigidly without distorting edge lengths or angles', () => {
  const triPts = makeTriPoints({ x: 200, y: 100 }, { x: 300, y: 250 }, { x: 120, y: 250 });
  const center = { x: 210, y: 175 };
  const deltaAngle = computePureRotationDeltaAngle(center, Math.PI / 2, { x: 100, y: 175 }); // +90° clockwise
  assert.ok(Math.abs(deltaAngle - Math.PI / 2) < 1e-6);

  const rotated = computeRotatedSelectionItems({
    strokeSnapshots: [{ points: triPts }],
    textBoxSnapshots: [],
    center,
    deltaAngle: Math.PI / 3 // arbitrary 60° rotation
  });

  const beforeGeo = detectEditableShapeGeometry([{ tool: 'pen', points: triPts }]);
  const afterGeo = detectEditableShapeGeometry([{ tool: 'pen', points: rotated.strokes[0] }]);
  assert.equal(afterGeo?.kind, 'triangle');

  const edgeLens = (verts) => verts.map((v, i) => {
    const n = verts[(i + 1) % verts.length];
    return Math.hypot(n.x - v.x, n.y - v.y);
  });
  const lenBefore = edgeLens(beforeGeo.vertices);
  const lenAfter = edgeLens(afterGeo.vertices);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(lenBefore[i] - lenAfter[i]) < 0.05, `edge ${i} length should stay identical`);
  }
});

test('computeUniformScaleFromCorner scales proportionally from opposite corner without rotating', () => {
  const rectPts = makeRectPoints(100, 100, 200, 150);
  const res = computeUniformScaleFromCorner({
    pivot: { x: 100, y: 100 },
    anchor: { x: 200, y: 150 },
    targetPoint: { x: 300, y: 200 },
    strokeSnapshots: [{ points: rectPts }]
  });
  assert.ok(res);
  assert.ok(Math.abs(res.scale - 2) < 1e-6);
  const afterGeo = detectEditableShapeGeometry([{ tool: 'pen', points: res.strokes[0] }]);
  assert.equal(afterGeo?.kind, 'rectangle');
  assert.deepEqual(afterGeo.vertices[0], { x: 100, y: 100 });
  assert.deepEqual(afterGeo.vertices[2], { x: 300, y: 200 });
});

test('isPointInSelectionDragArea checks segment proximity for lines and frame bounds for closed shapes', () => {
  const lineGeo = {
    kind: 'line',
    closed: false,
    vertices: [{ x: 100, y: 100 }, { x: 300, y: 300 }]
  };
  // Midpoint on diagonal line is inside drag area; far off-diagonal AABB corner is outside
  assert.equal(isPointInSelectionDragArea({ x: 200, y: 200 }, { shapeGeo: lineGeo, scale: 1 }), true);
  assert.equal(isPointInSelectionDragArea({ x: 105, y: 295 }, { shapeGeo: lineGeo, scale: 1 }), false);
});

test('computePureRotationDeltaAngle snaps magnetically near 45-degree multiples', () => {
  const center = { x: 200, y: 200 };
  const baseAngle = Math.PI / 2; // straight down from center
  // Move ~44° CCW from baseAngle -> should snap cleanly to +45° or -45°
  const near44Rad = baseAngle - (44 * Math.PI) / 180;
  const pt = { x: center.x + Math.cos(near44Rad) * 80, y: center.y + Math.sin(near44Rad) * 80 };
  const snapped = computePureRotationDeltaAngle(center, baseAngle, pt);
  assert.ok(Math.abs(snapped + Math.PI / 4) < 1e-6);
});

test('getSelectionControlsLayout places and hit-tests 4 edge midpoint handles (n, s, e, w) without colliding with corners or rotate', () => {
  const realBBox = { minX: 100, maxX: 260, minY: 120, maxY: 220, width: 160, height: 100 };
  const frameBox = getShapeSelectionFrameBox(realBBox, 1, null);
  const controls = getSelectionControlsLayout({ frameBox, scale: 1, shapeGeo: null });
  assert.deepEqual(controls.edges.n, { x: 180, y: 120 });
  assert.deepEqual(controls.edges.s, { x: 180, y: 220 });
  assert.deepEqual(controls.edges.w, { x: 100, y: 170 });
  assert.deepEqual(controls.edges.e, { x: 260, y: 170 });

  assert.equal(hitTestSelectionControlAtScale({ x: 180, y: 120 }, controls, 1), 'n');
  assert.equal(hitTestSelectionControlAtScale({ x: 180, y: 220 }, controls, 1), 's');
  assert.equal(hitTestSelectionControlAtScale({ x: 100, y: 170 }, controls, 1), 'w');
  assert.equal(hitTestSelectionControlAtScale({ x: 260, y: 170 }, controls, 1), 'e');
  assert.equal(hitTestSelectionControlAtScale(controls.rotate, controls, 1), 'rotate');
  assert.equal(getOppositeEdgeHandle('n'), 's');
  assert.equal(getOppositeEdgeHandle('e'), 'w');
});

test('computeAxisScaleFromEdge stretches or squashes horizontally/vertically while keeping opposite edge fixed', () => {
  const rectPts = makeRectPoints(100, 120, 200, 220);

  // Pull right edge ('e') from x=200 to x=350 (2.5x wider), height must remain 100
  const stretchedX = computeAxisScaleFromEdge({
    handle: 'e',
    pivot: { x: 100, y: 170 },
    anchor: { x: 200, y: 170 },
    targetPoint: { x: 350, y: 195 },
    strokeSnapshots: [{ points: rectPts }]
  });
  assert.ok(stretchedX);
  assert.ok(Math.abs(stretchedX.scaleX - 2.5) < 1e-6);
  assert.equal(stretchedX.scaleY, 1);
  const geoX = detectEditableShapeGeometry([{ tool: 'pen', points: stretchedX.strokes[0] }]);
  assert.equal(geoX?.kind, 'rectangle');
  assert.deepEqual(geoX.vertices[0], { x: 100, y: 120 });
  assert.deepEqual(geoX.vertices[2], { x: 350, y: 220 });

  // Pull top edge ('n') from y=120 down to y=170 (0.5x height), bottom y=220 and x span stay fixed
  const squashedY = computeAxisScaleFromEdge({
    handle: 'n',
    pivot: { x: 150, y: 220 },
    anchor: { x: 150, y: 120 },
    targetPoint: { x: 190, y: 170 },
    strokeSnapshots: [{ points: rectPts }]
  });
  assert.ok(squashedY);
  assert.equal(squashedY.scaleX, 1);
  assert.ok(Math.abs(squashedY.scaleY - 0.5) < 1e-6);
  const geoY = detectEditableShapeGeometry([{ tool: 'pen', points: squashedY.strokes[0] }]);
  assert.equal(geoY?.kind, 'rectangle');
  assert.deepEqual(geoY.vertices[0], { x: 100, y: 170 });
  assert.deepEqual(geoY.vertices[2], { x: 200, y: 220 });

  // Pulling past opposite side clamps cleanly to minimum span
  const clampedMin = computeAxisScaleFromEdge({
    handle: 'e',
    pivot: { x: 100, y: 170 },
    anchor: { x: 200, y: 170 },
    targetPoint: { x: 40, y: 170 },
    strokeSnapshots: [{ points: rectPts }],
    minSpanPx: 12
  });
  assert.ok(clampedMin);
  assert.ok(Math.abs(clampedMin.scaleX - 0.12) < 1e-6);
});
