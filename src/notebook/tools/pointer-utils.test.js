import test from 'node:test';
import assert from 'node:assert/strict';
import { isPenEraser, resetPointPool, invalidateStrokeRect } from './pointer-utils.js';

test('isPenEraser detects eraser pointerType, button 5, and buttons bitmask 32', () => {
  assert.equal(isPenEraser(null), false);
  assert.equal(isPenEraser({ pointerType: 'pen', button: 0, buttons: 1 }), false);
  assert.equal(isPenEraser({ pointerType: 'eraser' }), true);
  assert.equal(isPenEraser({ pointerType: 'pen', button: 5 }), true);
  assert.equal(isPenEraser({ pointerType: 'pen', buttons: 32 }), true);
  assert.equal(isPenEraser({ pointerType: 'pen', buttons: 33 }), true);
});

test('resetPointPool and invalidateStrokeRect run cleanly', () => {
  assert.doesNotThrow(() => {
    resetPointPool();
    invalidateStrokeRect();
  });
});
