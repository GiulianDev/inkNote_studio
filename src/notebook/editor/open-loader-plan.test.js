import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  countPageWorkUnits,
  shouldYieldPageBatch,
  getPoolRenderOrder,
  formatNotebookOpeningTitle
} from './open-loader-plan.js';

describe('open-loader-plan pure helpers', () => {
  it('estimates work units from strokes and text boxes with safe defaults', () => {
    assert.equal(countPageWorkUnits(null), 1);
    assert.equal(countPageWorkUnits({ strokes: [], textBoxes: [] }), 1);
    assert.equal(
      countPageWorkUnits({
        strokes: new Array(120).fill(0),
        textBoxes: [{}, {}]
      }),
      125
    );
  });

  it('yields on dense small notebooks as well as multi-page batches', () => {
    // 5-page heavy notebook: yields when work units exceed budget even below 8 pages
    assert.equal(
      shouldYieldPageBatch({ index: 1, total: 5, pendingWorkUnits: 400 }),
      true
    );
    // Light notebook below page batch threshold doesn't yield yet
    assert.equal(
      shouldYieldPageBatch({ index: 2, total: 20, pendingWorkUnits: 12 }),
      false
    );
    // Page batch boundary triggers yield
    assert.equal(
      shouldYieldPageBatch({ index: 7, total: 20, pendingWorkUnits: 16 }),
      true
    );
    // Never yields on the final page
    assert.equal(
      shouldYieldPageBatch({ index: 19, total: 20, pendingWorkUnits: 999 }),
      false
    );
  });

  it('orders pool rendering active-page-first then alternating neighbors outward', () => {
    assert.deepEqual(getPoolRenderOrder(0, 0, 2), []);
    assert.deepEqual(getPoolRenderOrder(0, 1, 2), [0]);
    assert.deepEqual(getPoolRenderOrder(0, 5, 2), [0, 1, 2]);
    assert.deepEqual(getPoolRenderOrder(3, 7, 2), [3, 2, 4, 1, 5]);
    assert.deepEqual(getPoolRenderOrder(6, 7, 2), [6, 5, 4]);
  });

  it('formats notebook opening loader title cleanly', () => {
    assert.equal(formatNotebookOpeningTitle(''), 'Apertura quaderno...');
    assert.equal(formatNotebookOpeningTitle('   '), 'Apertura quaderno...');
    assert.equal(formatNotebookOpeningTitle('Analisi Matematica I'), 'Apertura "Analisi Matematica I"');
  });
});
