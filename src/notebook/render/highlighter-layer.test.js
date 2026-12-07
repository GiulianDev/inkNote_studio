import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { computeHighlighterLayerParams } from './highlighter-layer.js';

describe('highlighter-layer uniform compositing', () => {
  it('merges same-opacity overlapping highlighter strokes at relative alpha 1.0', () => {
    const params = computeHighlighterLayerParams([
      { tool: 'highlighter', opacity: 0.35 },
      { tool: 'highlighter', opacity: 0.35 },
      { tool: 'highlighter', opacity: 0.35 }
    ]);
    assert.equal(params.layerAlpha, 0.35);
    assert.deepEqual(params.relativeAlphas, [1, 1, 1]);
  });

  it('normalizes mixed highlighter opacities against peak layer alpha', () => {
    const params = computeHighlighterLayerParams([
      { tool: 'highlighter', opacity: 0.20 },
      { tool: 'highlighter', opacity: 0.50 }
    ]);
    assert.equal(params.layerAlpha, 0.50);
    assert.equal(params.relativeAlphas[0], 0.4);
    assert.equal(params.relativeAlphas[1], 1);
  });

  it('handles empty list safely', () => {
    assert.deepEqual(computeHighlighterLayerParams([]), { layerAlpha: 0, relativeAlphas: [] });
  });
});
