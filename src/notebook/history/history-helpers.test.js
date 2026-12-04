import test from 'node:test';
import assert from 'node:assert/strict';
import { computeHistoryStateHash, shouldClearSelectionOnRestore } from './history-helpers.js';

function makeBasePage() {
  return {
    strokes: [
      {
        tool: 'pen',
        color: '#000000',
        size: 3,
        opacity: 1,
        style: 'solid',
        points: [
          { x: 10, y: 10, pressure: 0.5 },
          { x: 50, y: 50, pressure: 0.5 },
          { x: 100, y: 100, pressure: 0.5 }
        ]
      }
    ],
    textBoxes: [
      {
        id: 'tb_1',
        x: 120,
        y: 140,
        width: 200,
        height: 40,
        fontSize: 18,
        angle: 0,
        bold: false,
        italic: false,
        fontFamily: 'sans',
        align: 'left',
        color: '#000000',
        text: 'Ciao'
      }
    ]
  };
}

test('computeHistoryStateHash detects middle-point edits while keeping endpoints fixed', () => {
  const a = makeBasePage();
  const b = makeBasePage();
  b.strokes[0].points[1].x = 65;
  b.strokes[0].points[1].y = 32;

  const appearance = { bgPattern: 'ruled', paperColor: null, patternColor: null };
  assert.notEqual(computeHistoryStateHash(a, appearance), computeHistoryStateHash(b, appearance));
});

test('computeHistoryStateHash detects stroke tool changes and textbox angle changes', () => {
  const a = makeBasePage();
  const diffTool = makeBasePage();
  diffTool.strokes[0].tool = 'marker';

  const rotatedTb = makeBasePage();
  rotatedTb.textBoxes[0].angle = Math.PI / 4;

  const appearance = { bgPattern: 'ruled', paperColor: null, patternColor: null };
  const baseHash = computeHistoryStateHash(a, appearance);
  assert.notEqual(baseHash, computeHistoryStateHash(diffTool, appearance));
  assert.notEqual(baseHash, computeHistoryStateHash(rotatedTb, appearance));
});

test('computeHistoryStateHash detects paperColor and patternColor changes', () => {
  const page = makeBasePage();
  const hDefault = computeHistoryStateHash(page, { bgPattern: 'grid', paperColor: null, patternColor: null });
  const hPaper = computeHistoryStateHash(page, { bgPattern: 'grid', paperColor: '#fef3c7', patternColor: null });
  const hPattern = computeHistoryStateHash(page, { bgPattern: 'grid', paperColor: null, patternColor: '#94a3b8' });

  assert.notEqual(hDefault, hPaper);
  assert.notEqual(hDefault, hPattern);
  assert.notEqual(hPaper, hPattern);

  const hNoMargins = computeHistoryStateHash(page, {
    bgPattern: 'grid',
    paperColor: null,
    patternColor: null,
    showMargins: false
  });
  assert.notEqual(hDefault, hNoMargins);
});

test('shouldClearSelectionOnRestore triggers cleanup on active page selection or partial lassoPath', () => {
  assert.equal(shouldClearSelectionOnRestore({
    hasSelection: true,
    hasLassoPath: false,
    selectionPageId: 'p1',
    targetPageId: 'p1',
    targetPageIndex: 0,
    activePageIndex: 0
  }), true);

  assert.equal(shouldClearSelectionOnRestore({
    hasSelection: false,
    hasLassoPath: true,
    selectionPageId: null,
    targetPageId: 'p1',
    targetPageIndex: 0,
    activePageIndex: 0
  }), true);

  assert.equal(shouldClearSelectionOnRestore({
    hasSelection: true,
    hasLassoPath: false,
    selectionPageId: 'p2',
    targetPageId: 'p1',
    targetPageIndex: 0,
    activePageIndex: 0
  }), false);

  assert.equal(shouldClearSelectionOnRestore({
    hasSelection: false,
    hasLassoPath: false,
    selectionPageId: 'p1',
    targetPageId: 'p1',
    targetPageIndex: 0,
    activePageIndex: 0
  }), false);
});

