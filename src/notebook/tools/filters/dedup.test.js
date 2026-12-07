import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  getZoomAwareDedupMinDistPx,
  shouldDiscardDedupPoint
} from './dedup.js';
import { desktopProfile, iosProfile } from '../../platform/profiles/index.js';

describe('filters/dedup: pure zoom-aware distance discard without mutating XY', () => {
  it('computes bounded zoom-aware dedup distance across standard and promotion tiers', () => {
    const deskStd = getZoomAwareDedupMinDistPx(desktopProfile, { refreshTier: 'standard', scale: 1.0 });
    const deskPromo = getZoomAwareDedupMinDistPx(desktopProfile, { refreshTier: 'promotion', scale: 1.0 });
    const deskZoom2 = getZoomAwareDedupMinDistPx(desktopProfile, { refreshTier: 'standard', scale: 2.0 });
    const deskZoomOut = getZoomAwareDedupMinDistPx(desktopProfile, { refreshTier: 'standard', scale: 0.5 });

    assert.ok(deskStd >= 0.12 && deskStd <= 0.68, `deskStd=${deskStd}`);
    assert.ok(deskPromo < deskStd, 'promotion 120/240Hz tier lowers dedup threshold');
    assert.ok(deskZoom2 < deskStd, 'zooming in reduces page-coord minDist proportionally');
    assert.equal(deskZoomOut, deskStd, 'zooming out clamps invScale at 1.0 to avoid over-discarding');

    const iosPromo = getZoomAwareDedupMinDistPx(iosProfile, { refreshTier: 'promotion', scale: 1.0 });
    assert.ok(iosPromo >= 0.12 && iosPromo <= 0.68);
    assert.equal(getZoomAwareDedupMinDistPx({ input: { dedupCoalescedMinDistPx: 0 } }), 0);
  });

  it('discards micro-duplicate points purely while leaving original point coordinates completely untouched', () => {
    const prev = { x: 120.34, y: 88.91, pressure: 0.42 };
    const dup = { x: 120.48, y: 89.02, pressure: 0.422 };
    const moved = { x: 121.05, y: 89.40, pressure: 0.422 };
    const pressureSpike = { x: 120.40, y: 88.95, pressure: 0.46 };

    const prevSnapshot = { ...prev };
    const dupSnapshot = { ...dup };

    assert.equal(shouldDiscardDedupPoint(prev, dup, 0.35), true);
    assert.equal(shouldDiscardDedupPoint(prev, moved, 0.35), false);
    assert.equal(shouldDiscardDedupPoint(prev, pressureSpike, 0.35), false, 'significant pressure change >= 0.004 must bypass dedup');
    assert.equal(shouldDiscardDedupPoint(prev, dup, 0), false);

    // Zero centroid shifting or mutation of accepted raw coordinates
    assert.deepEqual(prev, prevSnapshot);
    assert.deepEqual(dup, dupSnapshot);
  });
});
