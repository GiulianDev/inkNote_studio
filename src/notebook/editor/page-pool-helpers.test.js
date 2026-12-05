import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ZOOM_OUT_MIN_DPR,
  computePoolTargetDpr,
  computePoolOverlayDpr,
  computeNeededPoolPages
} from './page-pool-helpers.js';

describe('page-pool-helpers: zoom-out DPR scaling and dynamic visible pool', () => {
  it('reduces bitmap DPR smoothly below 0.85x zoom to protect GPU memory and prevent texture blackout', () => {
    const full100 = computePoolTargetDpr({ deviceDpr: 1.5, scale: 1.0, visible: true, maxZoomDprBoost: 1.5, maxRenderDpr: 4 });
    const mid50 = computePoolTargetDpr({ deviceDpr: 1.5, scale: 0.5, visible: true, maxZoomDprBoost: 1.5, maxRenderDpr: 4 });
    const deep25 = computePoolTargetDpr({ deviceDpr: 1.5, scale: 0.25, visible: true, maxZoomDprBoost: 1.5, maxRenderDpr: 4 });
    const desktop1x = computePoolTargetDpr({ deviceDpr: 1.0, scale: 0.25, visible: true });

    assert.equal(full100, 1.5);
    assert.ok(mid50 < full100 && mid50 >= 0.9, `expected 50% DPR ~1.0 on 1.5x screen, got ${mid50}`);
    assert.ok(deep25 <= 0.7 && deep25 >= ZOOM_OUT_MIN_DPR, `expected 25% DPR ~0.65 on 1.5x screen, got ${deep25}`);
    assert.equal(desktop1x, ZOOM_OUT_MIN_DPR);
  });

  it('preserves zoom-in HiDPI boost and iOS canvas pixel cap at scale >= 0.85', () => {
    const deskZoom = computePoolTargetDpr({
      deviceDpr: 1.5,
      scale: 1.4,
      visible: true,
      maxZoomDprBoost: 1.5,
      maxRenderDpr: 4
    });
    assert.ok(Math.abs(deskZoom - 2.1) < 1e-9, `expected ~2.1, got ${deskZoom}`);

    const iosZoom = computePoolTargetDpr({
      deviceDpr: 3.0,
      scale: 2.0,
      visible: true,
      maxZoomDprBoost: 1.85,
      maxRenderDpr: 3.8,
      isIOS: true,
      pageWidth: 794,
      pageHeight: 1123,
      maxCanvasPixels: 13_500_000
    });
    const maxSafe = Math.sqrt(13_500_000 / (794 * 1123));
    assert.ok(iosZoom <= maxSafe + 1e-6);

    const offscreen = computePoolTargetDpr({ deviceDpr: 2.0, scale: 1.4, visible: false, maxZoomDprBoost: 1.85 });
    assert.equal(offscreen, 2.0);
  });

  it('caps overlay DPR at <= 1.0 during deep zoom-out while honoring profile maxOverlayDpr otherwise', () => {
    assert.equal(computePoolOverlayDpr({ pageDpr: 0.65, maxOverlayDpr: 2.0, scale: 0.25 }), 0.65);
    assert.equal(computePoolOverlayDpr({ pageDpr: 1.2, maxOverlayDpr: 2.0, scale: 0.60 }), 1.0);
    assert.equal(computePoolOverlayDpr({ pageDpr: 2.4, maxOverlayDpr: 2.0, scale: 1.20 }), 2.0);
  });

  it('expands needed pool indices and slot count when >5 pages are visible during deep zoom-out and shrinks back at 100%', () => {
    const zoomedOut = computeNeededPoolPages({
      totalPages: 10,
      activeIndex: 2,
      visibleIndices: [0, 1, 2, 3, 4, 5, 6, 7],
      poolRadius: 2,
      minSlots: 5,
      maxSlots: 12
    });
    assert.equal(zoomedOut.targetSlotCount, 8);
    for (let i = 0; i <= 7; i++) {
      assert.ok(zoomedOut.neededIndices.includes(i), `page ${i} should stay assigned when visible at 25% zoom`);
    }

    const backToNormal = computeNeededPoolPages({
      totalPages: 10,
      activeIndex: 5,
      visibleIndices: [4, 5, 6],
      poolRadius: 2,
      minSlots: 5,
      maxSlots: 12
    });
    assert.equal(backToNormal.targetSlotCount, 5);
    assert.deepEqual([...backToNormal.neededIndices].sort((a, b) => a - b), [3, 4, 5, 6, 7]);
  });
});
