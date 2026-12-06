import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyRefreshTier,
  classifyPressureResolution,
  createPenCapabilityTracker,
  getAdaptiveDedupMinDistPx,
  getAdaptivePressureTauMs,
  getAdaptivePredictionDpr,
  getAdaptiveSegmentSteps
} from './capabilities.js';
import { iosProfile } from './ios.js';
import { androidProfile } from './android.js';
import { desktopProfile } from './desktop.js';

describe('platform capabilities: refresh tier, dynamic vs flat pressure, hover & resolution-preserving dedup', () => {
  it('classifies ProMotion (120Hz/240Hz) vs Standard (60Hz) from dt intervals', () => {
    assert.equal(classifyRefreshTier(8.33), 'promotion');
    assert.equal(classifyRefreshTier(4.16), 'promotion');
    assert.equal(classifyRefreshTier(16.67), 'standard');
    assert.equal(classifyRefreshTier(null), 'unknown');
  });

  it('detects Apple Pencil 2/Pro (dynamic pressure + hover + tilt) vs Pencil USB-C (flat pressure)', () => {
    const proTracker = createPenCapabilityTracker();
    proTracker.recordFrameInterval(8.33);
    proTracker.recordFrameInterval(8.35);
    proTracker.recordPointerEvent({ type: 'pointermove', pointerType: 'pen', pointerId: 1, buttons: 0, pressure: 0, timeStamp: 100 });
    for (let i = 1; i <= 10; i++) {
      proTracker.recordPointerEvent({
        type: 'pointermove',
        pointerType: 'pen',
        pointerId: 1,
        buttons: 1,
        pressure: 0.08 + i * 0.04,
        altitudeAngle: 0.9,
        azimuthAngle: 0.5,
        timeStamp: 100 + i * 8.33
      });
    }
    const proSnap = proTracker.getSnapshot();
    assert.equal(proSnap.refreshTier, 'promotion');
    assert.equal(proSnap.hoverSupported, true);
    assert.equal(proSnap.hasDynamicPressure, true);
    assert.equal(proSnap.hasTilt, true);
    assert.equal(proTracker.getSnapshot(), proSnap, 'cached snapshot must return same reference when clean');

    const usbcTracker = createPenCapabilityTracker();
    usbcTracker.recordFrameInterval(16.67);
    usbcTracker.recordFrameInterval(16.65);
    for (let i = 1; i <= 16; i++) {
      usbcTracker.recordPointerEvent({
        type: 'pointermove',
        pointerType: 'pen',
        pointerId: 2,
        buttons: 1,
        pressure: 0.5,
        timeStamp: 200 + i * 16.67
      });
    }
    const usbcSnap = usbcTracker.getSnapshot();
    assert.equal(usbcSnap.refreshTier, 'standard');
    assert.equal(usbcSnap.hoverSupported, false);
    assert.equal(usbcSnap.hasDynamicPressure, false);
    assert.equal(usbcSnap.pressureResolutionTier, 'none');
    assert.equal(usbcSnap.estimatedPressureLevels, 1);

    // Ultra-light analog pen feather touch (e.g. Surface Go 1 at 0.004..0.012) must remain dynamic
    const featherTracker = createPenCapabilityTracker();
    for (let i = 0; i < 16; i++) {
      featherTracker.recordPointerEvent({
        type: 'pointermove',
        pointerType: 'pen',
        pointerId: 3,
        buttons: 1,
        pressure: 0.004 + (i % 6) * 0.0015,
        timeStamp: 300 + i * 16.67
      });
    }
    const featherSnap = featherTracker.getSnapshot();
    assert.equal(featherSnap.hasDynamicPressure, true);
  });

  it('distinguishes high-res 4096-level pens vs coarse 256-level pens and adapts tau / DPR without hurting Surface Go 1', () => {
    // 4096-level stylus (e.g. Surface Slim Pen 2 / Apple Pencil Pro / S Pen): ramp spanning >= 0.015 spread with fine steps
    const highTracker = createPenCapabilityTracker();
    for (let i = 0; i < 40; i++) {
      highTracker.recordPointerEvent({
        type: 'pointermove',
        pointerType: 'pen',
        pointerId: 1,
        buttons: 1,
        pressure: 0.10 + i * (1 / 4096) * 2, // ~0.00049 steps -> 40 samples = ~0.019 spread
        timeStamp: 10 + i * 8.33
      });
    }
    const highSnap = highTracker.getSnapshot();
    assert.equal(highSnap.hasDynamicPressure, true);
    assert.equal(highSnap.pressureResolutionTier, 'high');
    assert.ok(highSnap.estimatedPressureLevels >= 1024);

    // 256-level coarse stylus (1/256 ~= 0.0039 steps)
    const lowTracker = createPenCapabilityTracker();
    for (let i = 0; i < 16; i++) {
      lowTracker.recordPointerEvent({
        type: 'pointermove',
        pointerType: 'pen',
        pointerId: 2,
        buttons: 1,
        pressure: 0.12 + i * (2 / 256), // ~0.0078 steps
        timeStamp: 10 + i * 16.67
      });
    }
    const lowSnap = lowTracker.getSnapshot();
    assert.equal(lowSnap.hasDynamicPressure, true);
    assert.equal(lowSnap.pressureResolutionTier, 'low');

    // Surface Go 1 (desktop 1.5x 60Hz): zero extra pressureTauMs, native 1.5x predictionDpr & <=3 seg steps
    assert.equal(getAdaptivePressureTauMs(desktopProfile, highSnap), 0);
    assert.equal(getAdaptivePressureTauMs(desktopProfile, lowSnap), 18);
    assert.ok(getAdaptivePressureTauMs(iosProfile, highSnap) < iosProfile.stabilizer.pressureTauMs);
    assert.equal(getAdaptivePressureTauMs(androidProfile, lowSnap), 18);

    assert.equal(getAdaptivePredictionDpr(desktopProfile, { deviceDpr: 1.0, refreshTier: 'standard' }), 1);
    assert.equal(getAdaptivePredictionDpr(desktopProfile, { deviceDpr: 1.5, refreshTier: 'standard' }), 1.5);
    assert.equal(getAdaptivePredictionDpr(desktopProfile, { deviceDpr: 2.0, refreshTier: 'standard' }), 2);
    assert.equal(getAdaptivePredictionDpr(desktopProfile, { deviceDpr: 2.0, refreshTier: 'promotion' }), 2);
    assert.equal(getAdaptivePredictionDpr(androidProfile, { deviceDpr: 1.5, refreshTier: 'standard' }), 1);
    assert.equal(getAdaptivePredictionDpr(iosProfile, { deviceDpr: 2.0, refreshTier: 'standard' }), 2);

    assert.equal(getAdaptiveSegmentSteps(4, desktopProfile, 38, 0.85, { refreshTier: 'standard' }), 4);
    assert.equal(getAdaptiveSegmentSteps(4, desktopProfile, 28, 0.85, { refreshTier: 'standard' }), 4);
    assert.equal(getAdaptiveSegmentSteps(4, desktopProfile, 40, 0.85, { refreshTier: 'promotion' }), 4);

    assert.equal(classifyPressureResolution({ hasDynamicPressure: true, pressureStepMin: 0.0028, deltaCount: 8 }).tier, 'medium');
  });

  it('scales coalesced dedup distance by real physical pixel density (dpr x zoom) and refresh tier', () => {
    const deskStd = getAdaptiveDedupMinDistPx(desktopProfile, { scale: 1, dpr: 1, refreshTier: 'standard' });
    const deskHiDpr = getAdaptiveDedupMinDistPx(desktopProfile, { scale: 1, dpr: 1.5, refreshTier: 'standard' });
    const deskZoomOut = getAdaptiveDedupMinDistPx(desktopProfile, { scale: 0.5, dpr: 1, refreshTier: 'standard' });
    const deskZoom = getAdaptiveDedupMinDistPx(desktopProfile, { scale: 2.5, dpr: 1, refreshTier: 'standard' });
    const deskPro = getAdaptiveDedupMinDistPx(desktopProfile, { scale: 1, dpr: 1, refreshTier: 'promotion' });
    assert.ok(deskStd > 0.4 && deskStd <= 0.65);
    assert.ok(deskHiDpr < deskStd, 'Surface Go 1 1.5x DPR retains finer page-unit precision than 1x display');
    assert.ok(deskZoomOut > deskStd, 'Zooming out drops invisible sub-pixel duplicates on low-DPR panels');
    assert.ok(deskZoom < deskStd);
    assert.ok(deskPro < deskStd);

    const stdDedup = getAdaptiveDedupMinDistPx(iosProfile, { scale: 1, dpr: 1, refreshTier: 'standard' });
    const proDedup = getAdaptiveDedupMinDistPx(iosProfile, { scale: 1, dpr: 1, refreshTier: 'promotion' });
    const zoomedDedup = getAdaptiveDedupMinDistPx(iosProfile, { scale: 2.5, dpr: 2, refreshTier: 'promotion' });
    assert.ok(proDedup < stdDedup, 'ProMotion preserves finer spatial detail than 60Hz dedup');
    assert.ok(zoomedDedup < proDedup, 'Zooming in + Retina DPR lowers dedup threshold down to physical sub-pixel');
  });
});
