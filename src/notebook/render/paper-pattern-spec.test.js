import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPaperPatternPrimitives } from './paper-pattern-spec.js';

test('ruled pattern starts at y=60 and spans full page width with step 32', () => {
  const spec = buildPaperPatternPrimitives('ruled', 794, 1123);
  assert.equal(spec.kind, 'ruled');
  assert.equal(spec.dots.length, 0);
  assert.ok(spec.lines.length > 0);
  assert.deepEqual(spec.lines[0], { x1: 0, y1: 60, x2: 794, y2: 60 });
  assert.deepEqual(spec.lines[1], { x1: 0, y1: 92, x2: 794, y2: 92 });
  assert.ok(spec.lines[spec.lines.length - 1].y1 < 1123);
});

test('grid pattern produces full-span 25px grid lines from origin', () => {
  const spec = buildPaperPatternPrimitives('grid', 794, 1123);
  assert.equal(spec.kind, 'grid');
  assert.equal(spec.dots.length, 0);
  assert.deepEqual(spec.lines[0], { x1: 0, y1: 0, x2: 0, y2: 1123 });
  assert.deepEqual(spec.lines[1], { x1: 25, y1: 0, x2: 25, y2: 1123 });
  const horizontals = spec.lines.filter(l => l.y1 === l.y2);
  assert.deepEqual(horizontals[0], { x1: 0, y1: 0, x2: 794, y2: 0 });
  assert.deepEqual(horizontals[1], { x1: 0, y1: 25, x2: 794, y2: 25 });
});

test('dots pattern uses 20px X step, 24px Y step and radius 1.2', () => {
  const spec = buildPaperPatternPrimitives('dots', 794, 1123);
  assert.equal(spec.kind, 'dots');
  assert.equal(spec.lines.length, 0);
  assert.deepEqual(spec.dots[0], { x: 20, y: 20, r: 1.2 });
  assert.deepEqual(spec.dots[1], { x: 20, y: 44, r: 1.2 });
});

test('blank or unknown pattern returns empty primitives', () => {
  const spec = buildPaperPatternPrimitives('blank', 794, 1123);
  assert.equal(spec.kind, 'blank');
  assert.equal(spec.lines.length, 0);
  assert.equal(spec.dots.length, 0);
});
