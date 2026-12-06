import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeDynamicExitTaper,
  computeFullStrokePointsAndWidths
} from './stroke-renderer.js';

describe('dynamic exit taper on fountain pen strokes', () => {
  it('tapers fast lift-off flicks sharply while keeping slow firm stops full', () => {
    const firmStopPts = [
      { x: 0, y: 0, pressure: 0.65, speed: 3.0, pointerType: 'pen' },
      { x: 10, y: 0, pressure: 0.65, speed: 2.5, pointerType: 'pen' },
      { x: 18, y: 0, pressure: 0.65, speed: 1.5, pointerType: 'pen' },
      { x: 22, y: 0, pressure: 0.64, speed: 0.5, pointerType: 'pen' },
      { x: 23, y: 0, pressure: 0.64, speed: 0.2, pointerType: 'pen' }
    ];

    const fastFlickPts = [
      { x: 0, y: 0, pressure: 0.65, speed: 4.0, pointerType: 'pen' },
      { x: 14, y: 0, pressure: 0.60, speed: 6.5, pointerType: 'pen' },
      { x: 30, y: 0, pressure: 0.48, speed: 8.5, pointerType: 'pen' },
      { x: 48, y: 0, pressure: 0.22, speed: 10.5, pointerType: 'pen' },
      { x: 66, y: 0, pressure: 0.06, speed: 11.5, pointerType: 'pen' }
    ];

    const firmTipTaper = computeDynamicExitTaper(firmStopPts, 4, 'pen', true);
    const flickTipTaper = computeDynamicExitTaper(fastFlickPts, 4, 'pen', true);
    const flickPrevTaper = computeDynamicExitTaper(fastFlickPts, 3, 'pen', true);

    assert.ok(firmTipTaper >= 0.92, `firm stop should keep nearly full nib (got ${firmTipTaper})`);
    assert.ok(flickTipTaper <= 0.45, `fast flick should taper sharply (got ${flickTipTaper})`);
    assert.ok(flickPrevTaper > flickTipTaper && flickPrevTaper < 0.78);

    // Entry taper and includeExit=false behavior remain intact
    assert.equal(computeDynamicExitTaper(fastFlickPts, 0, 'pen', true), 0.86);
    assert.equal(computeDynamicExitTaper(fastFlickPts, 1, 'pen', true), 0.94);
    assert.equal(computeDynamicExitTaper(fastFlickPts, 4, 'pen', false), 1.0);
    assert.equal(computeDynamicExitTaper(fastFlickPts, 4, 'marker', true), 1.0);
  });

  it('produces narrower final rendered widths on fast flick strokes than firm stops', () => {
    const makeStroke = (points) => ({
      tool: 'pen',
      color: '#111111',
      size: 6,
      smoothing: 0.3,
      points
    });

    const firmRes = computeFullStrokePointsAndWidths(makeStroke([
      { x: 0, y: 0, pressure: 0.55, speed: 2.0, pointerType: 'pen' },
      { x: 10, y: 0, pressure: 0.55, speed: 1.5, pointerType: 'pen' },
      { x: 18, y: 0, pressure: 0.55, speed: 1.0, pointerType: 'pen' },
      { x: 22, y: 0, pressure: 0.55, speed: 0.4, pointerType: 'pen' },
      { x: 23, y: 0, pressure: 0.55, speed: 0.1, pointerType: 'pen' }
    ]), 'desktop', 0.3);

    const flickRes = computeFullStrokePointsAndWidths(makeStroke([
      { x: 0, y: 0, pressure: 0.55, speed: 4.0, pointerType: 'pen' },
      { x: 14, y: 0, pressure: 0.55, speed: 6.5, pointerType: 'pen' },
      { x: 30, y: 0, pressure: 0.55, speed: 8.5, pointerType: 'pen' },
      { x: 48, y: 0, pressure: 0.55, speed: 10.5, pointerType: 'pen' },
      { x: 66, y: 0, pressure: 0.55, speed: 11.5, pointerType: 'pen' }
    ]), 'desktop', 0.3);

    const firmLastW = firmRes.widths[firmRes.widths.length - 1];
    const flickLastW = flickRes.widths[flickRes.widths.length - 1];
    assert.ok(flickLastW < firmLastW * 0.65, `expected flick tip width (${flickLastW}) < 65% of firm stop (${firmLastW})`);
  });
});
