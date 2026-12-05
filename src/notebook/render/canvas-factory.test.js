import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createCanvasSurface,
  releaseCanvasSurface,
  canvasSurfaceToPngBytes
} from './canvas-factory.js';
import { renderFullStroke } from './stroke-renderer.js';

describe('canvas-factory & Worker-safe stroke rendering', () => {
  it('releases ImageBitmap-like surfaces via close() and canvas-like surfaces via zero dimensions', () => {
    let closed = false;
    releaseCanvasSurface({ close: () => { closed = true; } });
    assert.equal(closed, true);

    const fakeCanvas = { width: 320, height: 240 };
    releaseCanvasSurface(fakeCanvas);
    assert.equal(fakeCanvas.width, 0);
    assert.equal(fakeCanvas.height, 0);
  });

  it('returns null from createCanvasSurface when neither DOM nor OffscreenCanvas exists', () => {
    if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') {
      assert.equal(createCanvasSurface(100, 100), null);
    }
  });

  it('converts OffscreenCanvas-like surfaces via convertToBlob into PNG bytes', async () => {
    const fakeOffscreen = {
      async convertToBlob(opts) {
        assert.equal(opts.type, 'image/png');
        return {
          async arrayBuffer() {
            return new Uint8Array([137, 80, 78, 71]).buffer;
          }
        };
      }
    };
    const bytes = await canvasSurfaceToPngBytes(fakeOffscreen);
    assert.deepEqual(Array.from(bytes), [137, 80, 78, 71]);
  });

  it('renders pen stroke cleanly in Node using explicit render opts without DOM', () => {
    let fills = 0;
    const mockCtx = {
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      fill() { fills++; },
      stroke() {},
      setLineDash() {},
      getTransform() { return { a: 1, b: 0 }; },
      lineCap: 'round',
      lineJoin: 'round',
      globalCompositeOperation: 'source-over',
      strokeStyle: '#000000',
      fillStyle: '#000000',
      globalAlpha: 1
    };

    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 4,
      opacity: 1,
      style: 'solid',
      smoothing: 0.4,
      points: [
        { x: 10, y: 10, pressure: 0.5 },
        { x: 25, y: 16, pressure: 0.6 },
        { x: 42, y: 20, pressure: 0.55 },
        { x: 60, y: 28, pressure: 0.5 }
      ]
    };

    renderFullStroke(mockCtx, stroke, false, null, {
      platformFamily: 'desktop',
      defaultSmoothing: 0.5,
      caps: { isCoarsePointer: false }
    });
    assert.ok(fills >= 1);
  });
});
