import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isScribbleAllowedForTool } from './scribble.js';

describe('scribble tool eligibility', () => {
  it('disables scribble-to-erase for highlighter while keeping it enabled for ink/pencil tools', () => {
    assert.equal(isScribbleAllowedForTool('highlighter'), false);
    assert.equal(isScribbleAllowedForTool('eraser'), false);
    assert.equal(isScribbleAllowedForTool('lasso'), false);
    assert.equal(isScribbleAllowedForTool('text'), false);

    assert.equal(isScribbleAllowedForTool('marker'), true);
    assert.equal(isScribbleAllowedForTool('pen'), true);
    assert.equal(isScribbleAllowedForTool('pencil'), true);
  });
});
