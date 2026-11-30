import test from 'node:test';
import assert from 'node:assert/strict';

import { computePdfTextBoxPlacements } from './pdf-text-layout.js';

test('computePdfTextBoxPlacements leaves unrotated text at angle 0 with matching Y-up baseline', () => {
  const tb = { x: 100, y: 200, width: 200, height: 40, fontSize: 20, align: 'left', angle: 0 };
  const placements = computePdfTextBoxPlacements(tb, {
    lines: ['Ciao'],
    sx: 0.75,
    sy: 0.75,
    pdfHeight: 841.89,
    measureLineWidth: () => 30
  });
  assert.equal(placements.length, 1);
  assert.equal(placements[0].rotateDeg, 0);
  assert.equal(placements[0].x, (100 + 6) * 0.75);
  assert.equal(placements[0].size, 15);
  assert.ok(placements[0].y < 841.89);
});

test('computePdfTextBoxPlacements rotates anchor around box center and inverts canvas CW angle for PDF CCW degrees', () => {
  const tb = { x: 100, y: 200, width: 200, height: 100, fontSize: 20, align: 'left', angle: Math.PI / 2 };
  const placements = computePdfTextBoxPlacements(tb, {
    lines: ['Ruotato'],
    sx: 1,
    sy: 1,
    pdfHeight: 1000,
    measureLineWidth: () => 50
  });
  assert.equal(placements.length, 1);
  // Canvas +90 deg (CW) maps to PDF -90 deg (CCW negative)
  assert.ok(Math.abs(placements[0].rotateDeg - (-90)) < 1e-6);
  // Box center is (200, 250). Original text anchor is above-left of center:
  // after +90 deg CW around center in Y-down, anchor moves to above-right of center
  assert.ok(placements[0].x > 200);
});
