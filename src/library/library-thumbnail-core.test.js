import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { packStroke } from '../shared/persistence/serialization.js';
import {
  LIBRARY_THUMB_W,
  LIBRARY_THUMB_H,
  prepareThumbnailPagePayload,
  paintLibraryThumbnailOntoSurface
} from './library-thumbnail-core.js';

describe('library-thumbnail-core (Worker & fallback safe)', () => {
  it('prepares plain serializable strokes and textBoxes from packed page data', () => {
    const packed = packStroke({
      tool: 'pen',
      color: '#111111',
      size: 3,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 10, y: 20, pressure: 0.5 },
        { x: 40, y: 60, pressure: 0.6 }
      ]
    });
    const payload = prepareThumbnailPagePayload({
      strokes: [packed],
      textBoxes: [
        { id: 't1', x: 50, y: 80, width: 200, text: 'Appunti fisica', fontFamily: 'sans', fontSize: 18 }
      ]
    });

    assert.equal(payload.strokes.length, 1);
    assert.equal(payload.strokes[0].points.length, 2);
    assert.deepEqual(payload.strokes[0].points[0], { x: 10, y: 20 });
    assert.equal(payload.textBoxes.length, 1);
    assert.equal(payload.textBoxes[0].text, 'Appunti fisica');
  });

  it('paints background, strokes, and text onto a 2D surface without DOM globals', () => {
    const ops = [];
    const mockCtx = {
      setTransform() {},
      clearRect() { ops.push('clearRect'); },
      save() {},
      restore() {},
      scale() {},
      fillRect() { ops.push('fillRect'); },
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      stroke() { ops.push('stroke'); },
      fill() { ops.push('fill'); },
      setLineDash() {},
      measureText(txt) { return { width: (txt || '').length * 8 }; },
      fillText(txt) { ops.push(`fillText:${txt}`); },
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      font: '18px sans-serif',
      textBaseline: 'top',
      textAlign: 'left',
      lineCap: 'round',
      lineJoin: 'round',
      lineDashOffset: 0
    };

    const fakeSurface = {
      width: LIBRARY_THUMB_W,
      height: LIBRARY_THUMB_H,
      getContext(type) {
        return type === '2d' ? mockCtx : null;
      }
    };

    const ok = paintLibraryThumbnailOntoSurface(fakeSurface, {
      nb: { id: 'nb1', pattern: 'ruled', toolbarSettings: null },
      pageData: {
        strokes: [
          {
            tool: 'pen',
            color: '#000000',
            size: 3,
            opacity: 1,
            style: 'solid',
            points: [{ x: 100, y: 120 }, { x: 220, y: 160 }]
          }
        ],
        textBoxes: [
          { x: 80, y: 200, width: 200, text: 'Titolo', fontFamily: 'sans', fontSize: 18 }
        ]
      },
      isDarkMode: false
    });

    assert.equal(ok, true);
    assert.ok(ops.includes('fillRect'));
    assert.ok(ops.includes('stroke'));
    assert.ok(ops.includes('fillText:Titolo'));
  });
});
