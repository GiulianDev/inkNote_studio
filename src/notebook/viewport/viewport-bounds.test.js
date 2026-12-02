import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { computeHorizontalBounds } from './viewport-bounds.js';

describe('computeHorizontalBounds', () => {
  it('centers sheet strictly when horizontalScrollLock is enabled and page fits viewport (100% desktop)', () => {
    const res = computeHorizontalBounds({
      vw: 1440,
      contentW: 874, // 794 + 2*40 padding
      pageW: 794,
      horizontalScrollLock: true
    });
    assert.equal(res.isLockedCentered, true);
    assert.equal(res.minX, 283);
    assert.equal(res.maxX, 283);
    assert.equal(res.centeredX, 283);
  });

  it('centers tiny zoomed-out sheet strictly when horizontalScrollLock is enabled', () => {
    const scale = 0.35;
    const vw = 1440;
    const contentW = 874 * scale;
    const pageW = 794 * scale;
    const res = computeHorizontalBounds({
      vw,
      contentW,
      pageW,
      horizontalScrollLock: true
    });
    const expectedCenter = (vw - contentW) / 2;
    assert.equal(res.isLockedCentered, true);
    assert.equal(res.minX, expectedCenter);
    assert.equal(res.maxX, expectedCenter);
  });

  it('locks tablet portrait sheet when page fits inside viewport even if container padding overhangs', () => {
    const res = computeHorizontalBounds({
      vw: 820,
      contentW: 874,
      pageW: 794,
      horizontalScrollLock: true
    });
    assert.equal(res.isLockedCentered, true);
    assert.equal(res.minX, -27);
    assert.equal(res.maxX, -27);
  });

  it('allows horizontal panning once zoom-in makes pageW wider than viewport, continuously from center', () => {
    const resJustOver = computeHorizontalBounds({
      vw: 820,
      contentW: 874 * (821 / 794),
      pageW: 821,
      horizontalScrollLock: true
    });
    assert.equal(resJustOver.isLockedCentered, false);
    assert.ok(resJustOver.minX < resJustOver.centeredX);
    assert.ok(resJustOver.maxX > resJustOver.centeredX);
    assert.equal(resJustOver.maxX - resJustOver.centeredX, 1);

    const resDeepZoom = computeHorizontalBounds({
      vw: 1440,
      contentW: 874 * 2.5,
      pageW: 794 * 2.5,
      horizontalScrollLock: true
    });
    assert.equal(resDeepZoom.isLockedCentered, false);
    assert.equal(resDeepZoom.minX, 1440 - 874 * 2.5);
    assert.equal(resDeepZoom.maxX, 0);
  });

  it('allows horizontal panning on narrow mobile viewport at 100% and locks when zoomed out to fit', () => {
    const mobileAt100 = computeHorizontalBounds({
      vw: 390,
      contentW: 874,
      pageW: 794,
      horizontalScrollLock: true
    });
    assert.equal(mobileAt100.isLockedCentered, false);
    assert.equal(mobileAt100.minX, 390 - 874);
    assert.equal(mobileAt100.maxX, 0);

    const mobileZoomedOut = computeHorizontalBounds({
      vw: 390,
      contentW: 874 * 0.45,
      pageW: 794 * 0.45,
      horizontalScrollLock: true
    });
    assert.equal(mobileZoomedOut.isLockedCentered, true);
    assert.equal(mobileZoomedOut.minX, (390 - 874 * 0.45) / 2);
    assert.equal(mobileZoomedOut.maxX, (390 - 874 * 0.45) / 2);
  });

  it('preserves original free bounds when horizontalScrollLock is disabled', () => {
    const res = computeHorizontalBounds({
      vw: 1440,
      contentW: 874 * 0.4,
      pageW: 794 * 0.4,
      horizontalScrollLock: false
    });
    assert.equal(res.isLockedCentered, false);
    assert.equal(res.minX, 0);
    assert.equal(res.maxX, 1440 - 874 * 0.4);
  });
});
