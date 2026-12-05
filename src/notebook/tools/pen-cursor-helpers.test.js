import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PEN_CURSOR_MIN_PX,
  isInkCursorTool,
  getDefaultCanvasCursorForTool,
  shouldShowPenCursorForInput,
  computePenCursorDiameterPx,
  computePenCursorAppearance
} from './pen-cursor-helpers.js';

test('isInkCursorTool identifies writing tools only', () => {
  for (const t of ['pen', 'pencil', 'marker', 'highlighter']) {
    assert.equal(isInkCursorTool(t), true);
  }
  for (const t of ['eraser', 'text', 'lasso', '']) {
    assert.equal(isInkCursorTool(t), false);
  }
});

test('getDefaultCanvasCursorForTool hides system cursor only for active writing tools', () => {
  assert.equal(getDefaultCanvasCursorForTool('pen'), 'none');
  assert.equal(getDefaultCanvasCursorForTool('marker'), 'none');
  assert.equal(getDefaultCanvasCursorForTool('pencil'), 'none');
  assert.equal(getDefaultCanvasCursorForTool('highlighter'), 'none');
  assert.equal(getDefaultCanvasCursorForTool('pen', { penEraserActive: true }), 'crosshair');
  assert.equal(getDefaultCanvasCursorForTool('eraser'), 'crosshair');
  assert.equal(getDefaultCanvasCursorForTool('lasso'), 'crosshair');
  assert.equal(getDefaultCanvasCursorForTool('text'), 'text');
});

test('shouldShowPenCursorForInput suppresses dot on touch, eraser, scribble, and gestures', () => {
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'pen' }), true);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'marker', pointerType: 'mouse' }), true);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'highlighter', pointerType: 'pen' }), true);

  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'touch' }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'eraser' }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'pen', penEraserActive: true }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'pen', eventIsPenEraser: true }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'pen', scribbleMode: true }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'mouse', isPanning: true }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'mouse', isPinching: true }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'pen', isDrawing: true }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'pen', isPressed: true }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'pen', pointerType: 'mouse', activePointerCount: 2 }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'eraser', pointerType: 'mouse' }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'lasso', pointerType: 'mouse' }), false);
  assert.equal(shouldShowPenCursorForInput({ activeTool: 'text', pointerType: 'mouse' }), false);
});

test('computePenCursorDiameterPx scales with width, highlighter, and zoom while respecting minimum threshold', () => {
  const thinPen = computePenCursorDiameterPx({ tool: 'pen', strokeWidth: 1, canvasRectWidth: 794 });
  const medPen = computePenCursorDiameterPx({ tool: 'pen', strokeWidth: 8, canvasRectWidth: 794 });
  const thickPen = computePenCursorDiameterPx({ tool: 'pen', strokeWidth: 20, canvasRectWidth: 794 });
  const highlighter = computePenCursorDiameterPx({ tool: 'highlighter', strokeWidth: 8, canvasRectWidth: 794 });
  const zoomedIn = computePenCursorDiameterPx({ tool: 'pen', strokeWidth: 8, canvasRectWidth: 1588 });
  const zoomedOut = computePenCursorDiameterPx({ tool: 'pen', strokeWidth: 1, canvasRectWidth: 300 });

  assert.ok(thinPen >= PEN_CURSOR_MIN_PX, `expected ${thinPen} >= ${PEN_CURSOR_MIN_PX}`);
  assert.equal(zoomedOut, PEN_CURSOR_MIN_PX);
  assert.ok(medPen > thinPen, `expected ${medPen} > ${thinPen}`);
  assert.ok(thickPen > medPen, `expected ${thickPen} > ${medPen}`);
  assert.ok(highlighter > medPen, `expected highlighter ${highlighter} > pen ${medPen}`);
  assert.ok(zoomedIn > medPen, `expected zoomedIn ${zoomedIn} > medPen ${medPen}`);
});

test('computePenCursorAppearance adapts ink contrast and highlighter translucency across themes', () => {
  const lightBlack = computePenCursorAppearance({
    tool: 'marker',
    color: '#000000',
    opacity: 0.9,
    isDarkMode: false
  });
  assert.equal(lightBlack.resolvedColor, '#000000');
  assert.match(lightBlack.borderColor, /255,\s*255,\s*255/);

  const darkBlack = computePenCursorAppearance({
    tool: 'marker',
    color: '#000000',
    opacity: 0.9,
    isDarkMode: true
  });
  assert.equal(darkBlack.resolvedColor, '#FFFFFF');
  assert.match(darkBlack.borderColor, /15,\s*23,\s*42/);

  const hl = computePenCursorAppearance({
    tool: 'highlighter',
    color: '#FFEB3B',
    opacity: 0.35,
    isDarkMode: true
  });
  assert.equal(hl.resolvedColor, '#FFEB3B');
  assert.ok(hl.fillOpacity >= 0.38 && hl.fillOpacity <= 0.72);
  assert.match(hl.borderColor, /15,\s*23,\s*42/);
});
