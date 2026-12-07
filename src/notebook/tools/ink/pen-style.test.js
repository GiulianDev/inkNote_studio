import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PRESSURE_SENSITIVITY,
  LEGACY_PRESSURE_PARAMS,
  detectInkPlatform,
  derivePressureParams,
  getPressureParams,
  cloneInkParams,
  normalizePenPressure,
  resolvePressureNormalizationContext,
  normalizePenPressureFast,
  computeInkStrokeWidth,
  samplePressureCurve,
  extractEventTilt,
  computeTiltNorm,
  computePredictionWidth,
  computeDirectionalNibFactor,
  computePressureSmoothingTauMs,
  createPressureSmoother
} from './pen-style.js';
import { state } from '../../../shared/core/state.js';

describe('pen-style: cross-device pressure normalization, curve, tilt & nib contrast', () => {
  it('detects iPadOS MacIntel+touch vs desktop', () => {
    assert.equal(detectInkPlatform({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0)', platform: 'iPad', maxTouchPoints: 5 }), 'ios');
    assert.equal(detectInkPlatform({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }), 'ios');
    assert.equal(detectInkPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32', maxTouchPoints: 10 }), 'desktop');
  });

  it('expands iPad Apple Pencil raw range naturally instead of compressing flat', () => {
    const light = normalizePenPressure(0.08, { platform: 'ios', sensitivity: 50 });
    const mid   = normalizePenPressure(0.28, { platform: 'ios', sensitivity: 50 });
    const heavy = normalizePenPressure(0.55, { platform: 'ios', sensitivity: 50 });

    assert.ok(light < 0.20, `expected light Apple Pencil pressure < 0.20, got ${light}`);
    assert.ok(mid > light + 0.25 && mid < 0.65, `expected mid ~0.46, got ${mid}`);
    assert.ok(heavy > 0.80 && heavy <= 1.0, `expected heavy > 0.80, got ${heavy}`);

    const highSens = normalizePenPressure(0.28, { platform: 'ios', sensitivity: 90 });
    const lowSens  = normalizePenPressure(0.28, { platform: 'ios', sensitivity: 10 });
    assert.ok(highSens > mid && lowSens < mid);
  });

  it('produces clear width progression from curve & keeps frozen stroke inkParams immutable', () => {
    const baseSize = 3;
    const softCurve = derivePressureParams({ pressureLight: 10, pressureHeavy: 400, pressureCurve: 10, pressureSpeedWeight: 0 });
    const steepCurve = derivePressureParams({ pressureLight: 10, pressureHeavy: 400, pressureCurve: 90, pressureSpeedWeight: 0 });

    const wSoftMid = computeInkStrokeWidth('pen', baseSize, 0.45, 0, 0, 1.0, softCurve);
    const wSteepMid = computeInkStrokeWidth('pen', baseSize, 0.45, 0, 0, 1.0, steepCurve);
    const wSteepHigh = computeInkStrokeWidth('pen', baseSize, 0.95, 0, 0, 1.0, steepCurve);

    assert.ok(wSoftMid > wSteepMid * 1.4, 'soft curve must produce noticeably thicker mid-pressure stroke');
    assert.ok(wSteepHigh > wSteepMid * 2.2, 'steep curve must swell dramatically on heavy pressure');

    const wLegacy = computeInkStrokeWidth('pen', baseSize, 0.5, 0, 0, 1.0, null);
    const expectedLegacy = baseSize * (LEGACY_PRESSURE_PARAMS.lightMul + Math.pow(0.5, LEGACY_PRESSURE_PARAMS.curve) * (LEGACY_PRESSURE_PARAMS.heavyMul - LEGACY_PRESSURE_PARAMS.lightMul));
    assert.ok(Math.abs(wLegacy - expectedLegacy) < 1e-6);

    const frozen = cloneInkParams(softCurve);
    assert.deepEqual(Object.keys(frozen).sort(), ['curve', 'heavyMul', 'lightMul', 'speedWeight']);
  });

  it('samples monotonic curve points for SVG graph preview', () => {
    const pts = samplePressureCurve({
      pressureLight: 15,
      pressureHeavy: 350,
      pressureCurve: 60,
      pressureSensitivity: DEFAULT_PRESSURE_SENSITIVITY
    }, 20);
    assert.equal(pts.length, 21);
    assert.equal(pts[0].x, 0);
    assert.equal(pts[20].x, 1);
    for (let i = 1; i < pts.length; i++) {
      assert.ok(pts[i].y >= pts[i - 1].y, 'curve must be monotonically non-decreasing');
    }
  });

  it('differentiates marker (Penna gentle pressure + thin feather), pen (Stilografica dynamic), and pencil (Matita strong tilt)', () => {
    const baseSize = 3;
    const params = derivePressureParams({ pressureLight: 10, pressureHeavy: 380, pressureCurve: 55, pressureSpeedWeight: 20 });

    const mFeather = computeInkStrokeWidth('marker', baseSize, 0.02, 0, 0, 1.0, params);
    const mMid     = computeInkStrokeWidth('marker', baseSize, 0.45, 0, 0, 1.0, params);
    const mHigh    = computeInkStrokeWidth('marker', baseSize, 0.9, 0, 0, 1.0, params);
    const mFeatherContrast = mMid / mFeather;
    const mUpperSpread = mHigh / mMid;

    const fLow  = computeInkStrokeWidth('pen', baseSize, 0.1, 0, 0, 1.0, params);
    const fHigh = computeInkStrokeWidth('pen', baseSize, 0.9, 0, 0, 1.0, params);
    const fTilt = computeInkStrokeWidth('pen', baseSize, 0.5, 0.8, 0, 1.0, params);
    const fNoTilt = computeInkStrokeWidth('pen', baseSize, 0.5, 0, 0, 1.0, params);
    const fRatio = fHigh / fLow;

    const pNoTilt = computeInkStrokeWidth('pencil', baseSize, 0.5, 0, 0, 1.0, params);
    const pTilt   = computeInkStrokeWidth('pencil', baseSize, 0.5, 0.85, 0, 1.0, params);

    assert.ok(mFeatherContrast >= 3.0, `marker/Penna feather touch must be much thinner than normal writing, got ratio ${mFeatherContrast}`);
    assert.ok(mUpperSpread > 1.15 && mUpperSpread < 1.50, `marker/Penna should swell gently above normal writing without calligraphy blowup, got ${mUpperSpread}`);
    assert.ok(mHigh < baseSize * 1.32, `marker/Penna max thickness must stay bounded, got ${mHigh}`);
    assert.ok(fRatio > (mHigh / mFeather) * 2.0 || fRatio > 10, `pen/Stilografica should remain dramatically more pressure-sensitive than Penna (${fRatio})`);
    assert.ok(fTilt / fNoTilt >= 1.30, 'pen/Stilografica must respond clearly to tilt');
    assert.ok(pTilt / pNoTilt >= 2.1, 'pencil/Matita must widen strongly on tilt');
    assert.ok(pTilt / pNoTilt > fTilt / fNoTilt, 'pencil/Matita tilt ratio must exceed Stilografica');
  });

  it('keeps initial zero-pressure fallback identical across iOS, Android and desktop', () => {
    const pIos = normalizePenPressure(0, { platform: 'ios', isDrawing: false, lastValidPressure: 0 });
    const pAnd = normalizePenPressure(0, { platform: 'android', isDrawing: false, lastValidPressure: 0 });
    const pDesk = normalizePenPressure(0, { platform: 'desktop', isDrawing: false, lastValidPressure: 0 });
    assert.equal(pIos, pAnd);
    assert.equal(pAnd, pDesk);
    assert.ok(Math.abs(pIos - 0.28) < 1e-6);

    const carried = normalizePenPressure(0, { platform: 'ios', isDrawing: true, lastValidPressure: 0.62 });
    assert.ok(Math.abs(carried - 0.62) < 1e-6);
  });

  it('applies natural writing deadzone to tilt and supports altitudeAngle fallback', () => {
    assert.equal(computeTiltNorm({ tiltX: 16, tiltY: 15 }), 0);
    const mid = computeTiltNorm({ tiltX: 44, tiltY: 0 });
    assert.ok(Math.abs(mid - 0.5) < 0.02, `expected ~0.5 tilt at 44deg, got ${mid}`);
    assert.equal(computeTiltNorm({ tiltX: 65, tiltY: 0 }), 1);

    const altRad = ((90 - 45) * Math.PI) / 180;
    const extracted = extractEventTilt({ tiltX: 0, tiltY: 0, altitudeAngle: altRad, azimuthAngle: 0 });
    assert.ok(Math.hypot(extracted.tiltX, extracted.tiltY) > 44 && Math.hypot(extracted.tiltX, extracted.tiltY) < 46);
    assert.ok(computeTiltNorm(extracted) > 0.45 && computeTiltNorm(extracted) < 0.6);
  });

  it('computes dynamic pressure-matched prediction width across dynamic ranges', () => {
    const params = derivePressureParams({ pressureLight: 10, pressureHeavy: 360, pressureCurve: 60, pressureSpeedWeight: 20 });

    const lightPredW = computePredictionWidth({
      tool: 'pen',
      baseSize: 3,
      lastPoint: { pressure: 0.08, tiltX: 0, tiltY: 0, speed: 0 },
      predictedEvents: [{ pressure: 0.05, tiltX: 0, tiltY: 0 }],
      inkParams: params,
      platform: 'ios',
      sensitivity: 50
    });
    const heavyPredW = computePredictionWidth({
      tool: 'pen',
      baseSize: 3,
      lastPoint: { pressure: 0.72, tiltX: 0, tiltY: 0, speed: 0 },
      predictedEvents: [{ pressure: 0.55, tiltX: 0, tiltY: 0 }],
      inkParams: params,
      platform: 'ios',
      sensitivity: 50
    });
    const zeroPredW = computePredictionWidth({
      tool: 'pen',
      baseSize: 3,
      lastPoint: { pressure: 0.72, tiltX: 0, tiltY: 0, speed: 0 },
      predictedEvents: [{ pressure: 0, tiltX: 0, tiltY: 0 }],
      inkParams: params,
      platform: 'ios',
      sensitivity: 50
    });
    const hlPredW = computePredictionWidth({
      tool: 'highlighter',
      baseSize: 3,
      lastPoint: { pressure: 0.9, tiltX: 0, tiltY: 0, speed: 0 },
      predictedEvents: [{ pressure: 0.9 }]
    });

    assert.ok(heavyPredW > lightPredW * 3.5, `prediction width must scale with pen pressure (${heavyPredW} vs ${lightPredW})`);
    assert.ok(zeroPredW > lightPredW * 3.5, 'zero-pressure predicted event must fall back to lastPoint pressure');
    assert.equal(hlPredW, 12);

    const predW = computePredictionWidth({
      tool: 'pen',
      baseSize: 3,
      lastPoint: { x: 0, y: 0, pressure: 0.5, tiltX: 0, tiltY: 0, speed: 0 },
      predictedEvents: [{ pressure: 0.64 }],
      platform: 'desktop',
      hasDynamicPressure: true,
      observedPressureMin: 0.08,
      observedPressureMax: 0.64
    });
    const predBaseW = computePredictionWidth({
      tool: 'pen',
      baseSize: 3,
      lastPoint: { x: 0, y: 0, pressure: 0.5, tiltX: 0, tiltY: 0, speed: 0 },
      predictedEvents: [{ pressure: 0.64 }],
      platform: 'desktop'
    });
    assert.ok(predW > predBaseW);
  });

  it('gives Stilografica (pen) authentic speed tapering and directional fountain-nib contrast vs uniform marker', () => {
    const params = derivePressureParams({ pressureLight: 10, pressureHeavy: 360, pressureCurve: 60, pressureSpeedWeight: 20 });
    const baseSize = 3;

    const slowW = computeInkStrokeWidth('pen', baseSize, 0.5, 0, 0.05, 1.0, params);
    const fastW = computeInkStrokeWidth('pen', baseSize, 0.5, 0, 0.90, 1.0, params);
    assert.ok(fastW < slowW * 0.80, `fast Stilografica flick must slim noticeably (${fastW} vs ${slowW})`);

    const downNib = computeDirectionalNibFactor(2, 12, 'pen');
    const crossNib = computeDirectionalNibFactor(12, 1, 'pen');
    const upNib = computeDirectionalNibFactor(8, -10, 'pen');
    assert.ok(downNib > 1.05 && crossNib < 0.95 && downNib > crossNib * 1.18, `expected fountain downstroke > crossbar (${downNib} vs ${crossNib}, up=${upNib})`);
    assert.equal(computeDirectionalNibFactor(2, 12, 'marker'), 1.0);
    assert.equal(computeDirectionalNibFactor(12, 1, 'pencil'), 1.0);
  });

  it('reads and updates cached getPressureParams dynamically from state.settings', () => {
    const prev = state.settings;
    try {
      state.settings = {
        pressureSensitivity: 25,
        pressureLight: 20,
        pressureHeavy: 280,
        pressureCurve: 40,
        pressureSpeedWeight: 10
      };
      const first = getPressureParams();
      assert.equal(first.sensitivity, 25);
      assert.equal(getPressureParams(), first, 'should return memoized instance for identical settings');

      state.settings = {
        ...state.settings,
        pressureSensitivity: 80,
        pressureHeavy: 420
      };
      const updated = getPressureParams();
      assert.notEqual(updated, first);
      assert.equal(updated.sensitivity, 80);
      assert.equal(updated.heavyMul, 4.2);
    } finally {
      state.settings = prev;
    }
  });

  it('maximizes dynamic pressure levels across desktop (Surface), android, and ios while keeping full-range pens 1:1', () => {
    const nativeLight = normalizePenPressure(0.02, {
      platform: 'desktop',
      hasDynamicPressure: true,
      observedPressureMin: 0.01,
      observedPressureMax: 0.98
    });
    const nativeMid = normalizePenPressure(0.50, {
      platform: 'desktop',
      hasDynamicPressure: true,
      observedPressureMin: 0.01,
      observedPressureMax: 0.98
    });
    assert.ok(Math.abs(nativeLight - 0.02) < 1e-6);
    assert.ok(Math.abs(nativeMid - 0.50) < 1e-6);

    const cappedHeavy = normalizePenPressure(0.64, {
      platform: 'desktop',
      hasDynamicPressure: true,
      observedPressureMin: 0.08,
      observedPressureMax: 0.64
    });
    const uncappedHeavy = normalizePenPressure(0.64, { platform: 'desktop' });
    assert.ok(cappedHeavy > uncappedHeavy, `capped dynamic pen should stretch upward (${cappedHeavy} > ${uncappedHeavy})`);

    const androidLight = normalizePenPressure(0.08, {
      platform: 'android',
      hasDynamicPressure: true,
      observedPressureMin: 0.08,
      observedPressureMax: 0.66
    });
    const androidHeavy = normalizePenPressure(0.66, {
      platform: 'android',
      hasDynamicPressure: true,
      observedPressureMin: 0.08,
      observedPressureMax: 0.66
    });
    assert.ok(androidLight < 0.15 && androidHeavy > 0.72, `Android dynamic range spans wide output (${androidLight}..${androidHeavy})`);
  });

  it('preserves sub-0.02 feather pressure granularity, bounds floor subtraction, and updates default curve', () => {
    const p006 = normalizePenPressure(0.006, { platform: 'desktop', hasDynamicPressure: true, observedPressureMin: 0.005, observedPressureMax: 0.95 });
    const p012 = normalizePenPressure(0.012, { platform: 'desktop', hasDynamicPressure: true, observedPressureMin: 0.005, observedPressureMax: 0.95 });
    const p020 = normalizePenPressure(0.020, { platform: 'desktop', hasDynamicPressure: true, observedPressureMin: 0.005, observedPressureMax: 0.95 });
    assert.ok(p006 >= 0.005 && p006 < p012 && p012 < p020, `expected monotonic sub-0.02 levels (${p006} < ${p012} < ${p020})`);

    const featherAfterHeavy = normalizePenPressure(0.02, {
      platform: 'desktop',
      hasDynamicPressure: true,
      observedPressureMin: 0.08,
      observedPressureMax: 0.95
    });
    assert.ok(featherAfterHeavy >= 0.013, `feather touch after minObs=0.08 must stay responsive (got ${featherAfterHeavy})`);

    const defaults = derivePressureParams({});
    assert.ok(Math.abs(defaults.lightMul - (0.06 + 0.14 * 0.84)) < 1e-6);
    assert.ok(Math.abs(defaults.curve - (0.65 * Math.pow(4.2 / 0.65, 0.34))) < 1e-6);
    const featherPen = computeInkStrokeWidth('pen', 3, 0.02, 0, 0, 1.0, defaults);
    const normalPen = computeInkStrokeWidth('pen', 3, 0.45, 0, 0, 1.0, defaults);
    const featherMarker = computeInkStrokeWidth('marker', 3, 0.02, 0, 0, 1.0, defaults);
    const normalMarker = computeInkStrokeWidth('marker', 3, 0.45, 0, 0, 1.0, defaults);
    assert.ok(normalPen > featherPen * 5.0, `Stilografica normal writing must clearly exceed feather touch (${normalPen} vs ${featherPen})`);
    assert.ok(normalMarker > featherMarker * 3.5, `Penna normal writing must clearly exceed feather touch (${normalMarker} vs ${featherMarker})`);
  });

  it('respects adaptivePressure=false for fixed 1:1 pressure curve', () => {
    const adaptedHeavy = normalizePenPressure(0.64, {
      platform: 'desktop',
      hasDynamicPressure: true,
      observedPressureMin: 0.08,
      observedPressureMax: 0.64,
      adaptivePressure: true
    });
    const fixedHeavy = normalizePenPressure(0.64, {
      platform: 'desktop',
      hasDynamicPressure: true,
      observedPressureMin: 0.08,
      observedPressureMax: 0.64,
      adaptivePressure: false
    });
    assert.ok(adaptedHeavy > fixedHeavy + 0.05, `expected adaptive stretch above 1:1 desktop response (${adaptedHeavy} vs ${fixedHeavy})`);
    assert.ok(Math.abs(fixedHeavy - 0.64) < 1e-6, `adaptivePressure=false must preserve raw 1:1 desktop response (got ${fixedHeavy})`);
  });

  it('provides decoupled temporal pressure smoothing in pen-style (0% = 1:1 instant, >0% = dt-invariant EMA)', () => {
    assert.equal(computePressureSmoothingTauMs(0), 0);
    assert.equal(computePressureSmoothingTauMs(0.004), 0);
    const tauLow = computePressureSmoothingTauMs(0.15);
    const tauMid = computePressureSmoothingTauMs(0.50);
    const tauMax = computePressureSmoothingTauMs(1.0);
    assert.ok(tauLow > 0 && tauLow < tauMid && tauMid < tauMax && tauMax <= 46);

    // 0% -> exact 1:1 bypass, preserves sub-0.02 granularity and fallback safety
    const rawSmoother = createPressureSmoother(0.006, { initialTimeStamp: 100 });
    assert.ok(Math.abs(rawSmoother.filterPressure({ pressure: 0.011, _pressureFallback: false, timeStamp: 116.67 }, { pressureSmoothing: 0 }) - 0.011) < 1e-6);
    assert.ok(Math.abs(rawSmoother.filterPressure({ pressure: 0.78, _pressureFallback: false, timeStamp: 125 }, { pressureSmoothing: 0 }) - 0.78) < 1e-6);
    assert.ok(Math.abs(rawSmoother.filterPressure({ pressure: 0.28, _pressureFallback: true, timeStamp: 133 }, { pressureSmoothing: 0 }) - 0.78) < 1e-6);

    // seedInitialPressure resets synthetic initial pressure cleanly
    const seeded = createPressureSmoother(0.28, { initialTimeStamp: 100 });
    seeded.seedInitialPressure(0.07);
    assert.ok(Math.abs(seeded.getLastPressure() - 0.07) < 1e-6);
    assert.ok(Math.abs(seeded.filterPressure({ pressure: 0.28, _pressureFallback: true, timeStamp: 108 }, { pressureSmoothing: 0.5 }) - 0.07) < 1e-6);

    // >0% -> smooth step ramp, frequency-invariant between 60Hz (16.67ms) and 240Hz (4.17ms)
    const runRamp = (dtMs, level) => {
      const s = createPressureSmoother(0.2, { initialTimeStamp: 1000, dtMsHint: dtMs });
      const steps = Math.round(33.34 / dtMs);
      let out = 0.2;
      for (let i = 1; i <= steps; i++) {
        out = s.filterPressure({ pressure: 0.8, _pressureFallback: false, timeStamp: 1000 + i * dtMs }, { pressureSmoothing: level });
      }
      return out;
    };
    const out60 = runRamp(16.67, 0.65);
    const out240 = runRamp(4.17, 0.65);
    assert.ok(out60 > 0.25 && out60 < 0.78, `expected eased step at 65% (${out60})`);
    assert.ok(Math.abs(out60 - out240) < 0.04, `60Hz vs 240Hz EMA after equal elapsed ms must closely match (${out60} vs ${out240})`);
  });

  it('pre-resolved normalizePenPressureFast matches normalizePenPressure bit-for-bit across all profiles and adaptive boundaries', () => {
    const platforms = ['desktop', 'ios', 'android'];
    const sensitivities = [0, 25, 50, 85, 100];
    const dynStates = [null, true, false];
    const adaptiveFlags = [true, false];
    const minObsList = [null, 0.03, 0.08, 0.20];
    const maxObsList = [null, 0.58, 0.90, 0.98];
    const raws = [0, 0.006, 0.045, 0.06, 0.08, 0.15, 0.35, 0.62, 0.95];

    const reusableCtx = {};
    for (const platform of platforms) {
      for (const sensitivity of sensitivities) {
        for (const hasDynamicPressure of dynStates) {
          for (const adaptivePressure of adaptiveFlags) {
            for (const observedPressureMin of minObsList) {
              for (const observedPressureMax of maxObsList) {
                const ctx = resolvePressureNormalizationContext({
                  platform,
                  sensitivity,
                  hasDynamicPressure,
                  observedPressureMin,
                  observedPressureMax,
                  adaptivePressure,
                  target: reusableCtx
                });
                assert.equal(ctx, reusableCtx, 'should reuse pre-allocated context object when target provided');
                for (const raw of raws) {
                  for (const isDrawing of [false, true]) {
                    const lastValidPressure = isDrawing ? 0.42 : 0;
                    const ref = normalizePenPressure(raw, {
                      platform,
                      sensitivity,
                      isDrawing,
                      lastValidPressure,
                      hasDynamicPressure,
                      observedPressureMin,
                      observedPressureMax,
                      adaptivePressure
                    });
                    const fast = normalizePenPressureFast(raw, ctx, isDrawing, lastValidPressure);
                    assert.ok(
                      Math.abs(fast - ref) <= 1e-12,
                      `mismatch for ${platform} sens=${sensitivity} dyn=${hasDynamicPressure} adap=${adaptivePressure} min=${observedPressureMin} max=${observedPressureMax} raw=${raw} draw=${isDrawing}: ${fast} !== ${ref}`
                    );
                  }
                }
              }
            }
          }
        }
      }
    }
  });

  it('computePredictionWidth with pre-resolved pressureCtx matches legacy options bit-for-bit', async () => {
    const { computePredictionWidth } = await import('./pen-style.js');
    const lastPoint = { x: 100, y: 100, pressure: 0.36, tiltX: 12, tiltY: -8, speed: 3.2 };
    const predictedEvents = [{ pressure: 0.62, tiltX: 18, tiltY: -6 }];
    for (const platform of ['desktop', 'ios', 'android']) {
      for (const tool of ['pen', 'pencil', 'marker', 'highlighter']) {
        const ctx = resolvePressureNormalizationContext({
          platform,
          sensitivity: 60,
          hasDynamicPressure: true,
          observedPressureMin: 0.05,
          observedPressureMax: 0.85,
          adaptivePressure: true
        });
        const ref = computePredictionWidth({
          tool,
          baseSize: 3.5,
          lastPoint,
          predictedEvents,
          platform,
          sensitivity: 60,
          hasDynamicPressure: true,
          observedPressureMin: 0.05,
          observedPressureMax: 0.85,
          adaptivePressure: true
        });
        const fast = computePredictionWidth({
          tool,
          baseSize: 3.5,
          lastPoint,
          predictedEvents,
          platform,
          sensitivity: 60,
          hasDynamicPressure: true,
          observedPressureMin: 0.05,
          observedPressureMax: 0.85,
          adaptivePressure: true,
          pressureCtx: ctx
        });
        assert.ok(Math.abs(fast - ref) <= 1e-12, `computePredictionWidth mismatch for ${platform}/${tool}: ${fast} vs ${ref}`);
      }
    }
  });
});

