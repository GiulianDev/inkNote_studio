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
  computeInkStrokeWidth,
  samplePressureCurve,
  getStabilizerParams,
  createStrokeStabilizer,
  getHoldMoveTolerancePx,
  trimStationaryTail,
  extractEventTilt,
  computeTiltNorm,
  computePredictionWidth,
  computeDirectionalNibFactor
} from './ink-calibration.js';
import { state } from '../../shared/core/state.js';
import {
  computeSegmentSteps,
  computePlatformSegmentSteps,
  computeCurveWeight,
  prepareSegmentCurve,
  evalSegmentCurveInto,
  computeRelaxWeight,
  buildRelaxedPoints
} from '../render/stroke-geometry.js';

describe('ink-calibration: cross-device pressure normalization & curve', () => {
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

    // Legacy stroke without inkParams uses LEGACY_PRESSURE_PARAMS regardless of global settings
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
});

describe('ink-calibration: multi-tier stabilizer & stationary tail trimming', () => {
  it('suppresses stationary micro-tremor jitter smoothly across medium-to-high levels without locking tiny details at 1%', () => {
    for (const smoothing of [0.50, 0.65, 0.85]) {
      const stab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.4, timeStamp: 1000 });
      let acceptedCount = 0;
      for (let i = 1; i <= 40; i++) {
        // ±1.1px iPad 120Hz stationary tremor around (100, 100)
        const jx = (i % 2 === 0 ? 1.05 : -1.05);
        const jy = (i % 3 === 0 ? 0.75 : -0.75);
        const res = stab.filterPoint(
          { x: 100 + jx, y: 100 + jy, pressure: 0.4, timeStamp: 1000 + i * 8.33 },
          { smoothing, scale: 1.0 }
        );
        if (res.accepted) acceptedCount++;
      }
      assert.equal(acceptedCount, 0, `stationary iPad hold tremor must not draw jitter lines at smoothing=${smoothing}`);
    }

    // A live=1% non deve bloccare i dettagli fini (< 0.15px lag su piccoli cambi di direzione)
    const live1 = getStabilizerParams(0.01, 1.0, 'desktop', false);
    assert.ok(live1.restDeadzone < 0.05, `live=1% restDeadzone must stay near zero (got ${live1.restDeadzone})`);
    assert.ok(live1.minCutoff > 25, `live=1% minCutoff must stay nearly transparent (got ${live1.minCutoff})`);
  });

  it('tracks fast strokes closely and reduces high-frequency wobble compared to smoothing=0', () => {
    const rawTrace = [];
    for (let i = 0; i <= 30; i++) {
      const x = 50 + i * 10;
      const y = 200 + (i % 2 === 0 ? 4 : -4);
      rawTrace.push({ x, y, pressure: 0.5, timeStamp: 1000 + i * 12 });
    }

    const stabRaw = createStrokeStabilizer(rawTrace[0]);
    const stabSmooth = createStrokeStabilizer(rawTrace[0]);
    const ysRaw = [rawTrace[0].y];
    const ysSmooth = [rawTrace[0].y];

    for (let i = 1; i < rawTrace.length; i++) {
      const r0 = stabRaw.filterPoint(rawTrace[i], { smoothing: 0, scale: 1.0 });
      if (r0.accepted) ysRaw.push(r0.y);
      const r1 = stabSmooth.filterPoint(rawTrace[i], { smoothing: 0.85, scale: 1.0 });
      if (r1.accepted) ysSmooth.push(r1.y);
    }

    const wobble = (arr) => arr.reduce((acc, v) => acc + Math.abs(v - 200), 0) / arr.length;
    assert.ok(
      wobble(ysSmooth) < wobble(ysRaw) * 0.72,
      `light gaussian live stabilization must dampen zigzag wobble without elastic lag (got ${wobble(ysSmooth)} vs ${wobble(ysRaw)})`
    );

    // Micro-tremolio realistico (±1.5px): il filtro leggero lo abbatte sensibilmente senza superare 1.7px di lag
    const microTrace = [];
    for (let i = 0; i <= 30; i++) {
      microTrace.push({ x: 50 + i * 10, y: 200 + (i % 2 === 0 ? 1.5 : -1.5), pressure: 0.5, timeStamp: 2000 + i * 12 });
    }
    const stabMicro = createStrokeStabilizer(microTrace[0]);
    const ysMicro = [microTrace[0].y];
    for (let i = 1; i < microTrace.length; i++) {
      const r = stabMicro.filterPoint(microTrace[i], { stabilization: 0.85, scale: 1.0 });
      if (r.accepted) ysMicro.push(r.y);
    }
    assert.ok(wobble(ysMicro) < 1.5 * 0.68, `realistic +-1.5px micro-tremor must drop >32% (got ${wobble(ysMicro)})`);
  });

  it('keeps near-zero spatial lag at low smoothing (0 -> 1 -> 15) on 60Hz Surface Go 1 strokes', () => {
    const measureTrackingLag = (smoothing) => {
      const stab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 });
      let maxLag = 0;
      for (let i = 1; i <= 20; i++) {
        // Handwriting arc ~300 px/s at 60Hz (16.67ms per sample)
        const rawX = 100 + i * 5;
        const rawY = 100 + Math.sin(i * 0.35) * 8;
        const res = stab.filterPoint(
          { x: rawX, y: rawY, pressure: 0.5, timeStamp: 1000 + i * 16.67 },
          { smoothing, scale: 1.0 }
        );
        const lag = Math.hypot(rawX - res.x, rawY - res.y);
        if (lag > maxLag) maxLag = lag;
      }
      return maxLag;
    };

    const lag0 = measureTrackingLag(0);
    const lag1 = measureTrackingLag(0.01);
    const lag2 = measureTrackingLag(0.02);
    const lag15 = measureTrackingLag(0.15);
    const lag50 = measureTrackingLag(0.50);
    const lag90 = measureTrackingLag(0.90);

    assert.equal(lag0, 0, 'smoothing=0 must have exact zero spatial lag');
    assert.ok(lag1 < 0.75, `smoothing=1 must not jump into heavy lag (got ${lag1}px)`);
    assert.ok(lag2 < 0.85, `smoothing=2 must stay ultra-responsive (got ${lag2}px)`);
    assert.ok(lag15 < 1.5, `smoothing=15 must stay under 1.5px lag (got ${lag15}px)`);
    assert.ok(lag1 <= lag15 && lag15 <= lag50 && lag50 <= lag90, 'lag/damping progression must be monotonic across tiers');
  });

  it('exposes continuous O(1) One Euro curve (bypass + one-euro) and optional lazy-string cord mode', () => {
    const tBypass = getStabilizerParams(0, 1.0, 'desktop', false);
    const tLow1 = getStabilizerParams(0.01, 1.0, 'desktop', false);
    const tLow30 = getStabilizerParams(0.30, 1.0, 'desktop', false);
    const tMid31 = getStabilizerParams(0.31, 1.0, 'desktop', false);
    const tMid65 = getStabilizerParams(0.65, 1.0, 'desktop', false);
    const tCall66 = getStabilizerParams(0.66, 1.0, 'desktop', false);
    const tMax100 = getStabilizerParams(1.0, 1.0, 'desktop', false);
    const tLazy70 = getStabilizerParams(0.70, 1.0, 'desktop', true);
    const tLazyZoom2 = getStabilizerParams(0.70, 2.0, 'desktop', true);

    assert.equal(tBypass.mode, 'bypass');
    assert.equal(tLow1.mode, 'one-euro');
    assert.equal(tLow30.mode, 'one-euro');
    assert.equal(tMid31.mode, 'one-euro');
    assert.equal(tMid65.mode, 'one-euro');
    assert.equal(tCall66.mode, 'one-euro');
    assert.equal(tMax100.mode, 'one-euro');
    assert.equal(tLazy70.mode, 'lazy-string');

    assert.equal(tLow1.lazyRadius, 0);
    assert.equal(tMax100.lazyRadius, 0);
    assert.ok(tLazy70.lazyRadius >= 8 && tLazy70.lazyRadius <= 15);
    assert.ok(Math.abs(tLazyZoom2.lazyRadius - tLazy70.lazyRadius * 0.5) < 1e-6, 'lazyRadius scales inversely with viewport scale');

    assert.ok(tLow1.deadzone < 0.05, 'slider=1 deadzone must start near zero instead of jumping');
    assert.ok(tLow1.minCutoff > tLow30.minCutoff && tLow30.minCutoff > tMid31.minCutoff && tMid31.minCutoff > tMid65.minCutoff && tMid65.minCutoff > tCall66.minCutoff && tCall66.minCutoff > tMax100.minCutoff);
    assert.ok(tLow1.beta > tLow30.beta && tLow30.beta > tMid65.beta && tMid65.beta > tMax100.beta);
    // Verifica continuità relativa ai vecchi confini 30%/65%
    assert.ok((tLow30.minCutoff - tMid31.minCutoff) / tLow30.minCutoff < 0.06);
    assert.ok((tMid65.minCutoff - tCall66.minCutoff) / tMid65.minCutoff < 0.05);

    const stabBal = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    const p1 = stabBal.filterPoint({ x: 112, y: 100, pressure: 0.5, timeStamp: 1016 }, { stabilization: 0.60, smoothing: 0, scale: 1 });
    const p2 = stabBal.filterPoint({ x: 124, y: 108, pressure: 0.5, timeStamp: 1032 }, { stabilization: 0.60, smoothing: 0, scale: 1 });
    assert.equal(p1.accepted, true);
    assert.equal(p2.accepted, true);
    assert.ok(Math.hypot(124 - p2.x, 108 - p2.y) <= 1.5);

    // True 0% bypass keeps slow and fast points exact 1:1 without hidden damping,
    // while One Euro gentle (45%) and smooth (75%) cut slow Surface diagonal MPP wobble progressively
    const slowPts = [];
    for (let i = 0; i <= 24; i++) {
      // Slow 45 deg diagonal (~50 px/s) with +-1.1px perpendicular MPP sine wobble
      const base = 50 + i * 0.6;
      const wob = Math.sin(i * 1.15) * 1.1;
      slowPts.push({ x: base + wob, y: base - wob, pressure: 0.5, timeStamp: 1000 + i * 16.67 });
    }
    const slowZeroStab = createStrokeStabilizer(slowPts[0], { platform: 'desktop' });
    const slowOneEuro45 = createStrokeStabilizer(slowPts[0], { platform: 'desktop' });
    const slowOneEuro75 = createStrokeStabilizer(slowPts[0], { platform: 'desktop' });
    let zeroMaxErr = 0;
    const euroDeviations45 = [];
    const euroDeviations75 = [];
    for (let i = 1; i < slowPts.length; i++) {
      const r0 = slowZeroStab.filterPoint(slowPts[i], { stabilization: 0, scale: 1 });
      assert.equal(r0.accepted, true);
      zeroMaxErr = Math.max(zeroMaxErr, Math.hypot(r0.x - slowPts[i].x, r0.y - slowPts[i].y));

      const r45 = slowOneEuro45.filterPoint(slowPts[i], { stabilization: 0.45, scale: 1 });
      if (r45.accepted) {
        euroDeviations45.push(Math.abs(r45.x - r45.y) * Math.SQRT1_2);
      }
      const r75 = slowOneEuro75.filterPoint(slowPts[i], { stabilization: 0.75, scale: 1 });
      if (r75.accepted) {
        euroDeviations75.push(Math.abs(r75.x - r75.y) * Math.SQRT1_2);
      }
    }
    assert.equal(zeroMaxErr, 0, 'stabilization=0 must pass raw points 1:1 even at slow speed');
    const rawPerp = slowPts.slice(1).reduce((s, p) => s + Math.abs(p.x - p.y) * Math.SQRT1_2, 0) / (slowPts.length - 1);
    const euroPerp45 = euroDeviations45.reduce((s, d) => s + d, 0) / Math.max(1, euroDeviations45.length);
    const euroPerp75 = euroDeviations75.reduce((s, d) => s + d, 0) / Math.max(1, euroDeviations75.length);
    assert.ok(euroPerp45 < rawPerp * 0.86, `One Euro 45% must ease slow Surface diagonal MPP wobble (got ${euroPerp45} vs ${rawPerp})`);
    assert.ok(euroPerp75 < rawPerp * 0.65 && euroPerp75 < euroPerp45, `One Euro 75% must cut slow Surface diagonal MPP wobble strongly (got ${euroPerp75} vs ${rawPerp})`);
  });

  it('bypasses Catmull-Rom curve subdivision at smoothing=0 and provides loop-free clamped tangents when > 0', () => {
    // smoothing <= 0.005: exact 1:1 linear polyline without rounding
    assert.equal(computeSegmentSteps(1.0, 0), 1);
    assert.equal(computeSegmentSteps(12, 0), 1, 'smoothing=0 must render raw 1:1 segments');
    assert.equal(computeCurveWeight(0), 0);

    // smoothing > 0: adaptive C1 Catmull-Rom subdivision
    assert.ok(computeSegmentSteps(2.0, 0.85) >= 2);
    assert.ok(computeSegmentSteps(6.0, 0.20) >= 3);
    assert.ok(computeSegmentSteps(18, 0.25) >= 4);
    assert.ok(computeSegmentSteps(25, 0.80) >= 5);

    assert.ok(computeCurveWeight(0.01) > 0 && computeCurveWeight(0.01) < 0.20, 'low smoothing=1% Catmull-Rom weight must start gently near 0');
    assert.ok(computeCurveWeight(0.01) < computeCurveWeight(0.25) && computeCurveWeight(0.25) < computeCurveWeight(0.50));
    assert.ok(computeCurveWeight(0.50) > 0.60 && computeCurveWeight(1.0) === 1.0);

    const cCurve = {};
    const cOut = {};
    const cp0 = { x: 0, y: 20 };
    const cp1 = { x: 20, y: 0 };
    const cp2 = { x: 40, y: 0 };
    const cp3 = { x: 60, y: 20 };

    // At smoothing=0, midpoint lies directly on the straight chord (y = 0)
    prepareSegmentCurve(cCurve, cp0, cp1, cp2, cp3, 20, 0);
    evalSegmentCurveInto(cOut, cp1, cp2, cCurve, 0.5);
    assert.ok(Math.abs(cOut.y) < 1e-6, `smoothing=0 must keep exact chord midpoint (got y=${cOut.y})`);

    // With smoothing > 0, non-collinear curve arches smoothly off straight chord
    prepareSegmentCurve(cCurve, cp0, cp1, cp2, cp3, 20, 0.5);
    assert.equal(cCurve.linear, false);
    evalSegmentCurveInto(cOut, cp1, cp2, cCurve, 0.5);
    assert.ok(cOut.y < -0.5, `smoothing > 0 spline midpoint must arch smoothly (got y=${cOut.y})`);

    // Uneven segment lengths (20px followed by 2px) must not loop/overshoot wildly
    const p0 = { x: 0, y: 0 };
    const p1 = { x: 20, y: 0 };
    const p2 = { x: 22, y: 2 };
    const p3 = { x: 40, y: 20 };
    const curve = {};
    const out = {};
    prepareSegmentCurve(curve, p0, p1, p2, p3, Math.hypot(2, 2), 0.85);
    for (let i = 1; i < 4; i++) {
      evalSegmentCurveInto(out, p1, p2, curve, i / 4);
      assert.ok(out.x >= 19.5 && out.x <= 22.5, `clamped curve x stayed bounded (got ${out.x})`);
      assert.ok(out.y >= -0.5 && out.y <= 2.5, `clamped curve y stayed bounded (got ${out.y})`);
    }
  });

  it('relaxes zigzag micro-wobble progressively without mutating stroke points or blunting big corners', () => {
    assert.equal(computeRelaxWeight(0), 0);
    assert.ok(computeRelaxWeight(0.50) > computeRelaxWeight(0.15));
    assert.ok(computeRelaxWeight(0.85) > computeRelaxWeight(0.50));

    const zigzag = [];
    for (let i = 0; i <= 16; i++) {
      zigzag.push({ x: i * 10, y: 100 + (i % 2 === 0 ? 3.5 : -3.5), pressure: 0.5 });
    }
    const rawPts = buildRelaxedPoints(zigzag, 0);
    const midPts = buildRelaxedPoints(zigzag, 0.50);
    const highPts = buildRelaxedPoints(zigzag, 0.85);

    assert.equal(rawPts, zigzag, 'smoothing=0 must return original points array without allocation');
    assert.equal(highPts[0], zigzag[0], 'endpoints must remain anchored');
    assert.equal(highPts[highPts.length - 1], zigzag[zigzag.length - 1]);

    const avgDev = (arr) => arr.slice(1, -1).reduce((s, p) => s + Math.abs(p.y - 100), 0) / (arr.length - 2);
    assert.ok(avgDev(midPts) < avgDev(zigzag) * 0.94, 'medium smoothing must attenuate macro zigzag wobble gently');
    assert.ok(avgDev(highPts) < avgDev(midPts) * 0.5, 'high smoothing must strongly flatten micro-wobble');

    // Low smoothing (20%) rounds short micro-tremor (3px steps) while keeping real 90deg corners sharp
    const fineTremor = [];
    for (let i = 0; i <= 14; i++) {
      fineTremor.push({ x: i * 3, y: 100 + (i % 2 === 0 ? 1.5 : -1.5), pressure: 0.5 });
    }
    const lowTremorSmoothed = buildRelaxedPoints(fineTremor, 0.20);
    const midTremorSmoothed = buildRelaxedPoints(fineTremor, 0.50);
    assert.ok(avgDev(lowTremorSmoothed) < avgDev(fineTremor) * 0.82, 'low smoothing must gently round short-step hand tremor');
    assert.ok(avgDev(midTremorSmoothed) < avgDev(fineTremor) * 0.55, 'medium smoothing must attenuate fine tremor more strongly');

    const sharpL = [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 0, y: 20, pressure: 0.5 },
      { x: 0, y: 40, pressure: 0.5 },
      { x: 20, y: 40, pressure: 0.5 },
      { x: 40, y: 40, pressure: 0.5 }
    ];
    const sharpSmoothed = buildRelaxedPoints(sharpL, 0.20);
    assert.ok(Math.hypot(sharpSmoothed[2].x - 0, sharpSmoothed[2].y - 40) < 0.6, 'authentic L corner with 20px legs must stay sharp at low smoothing');

    // Tight cursive bend (5px legs turning ~70deg) must relax smoothly rather than freezing polyline kinks
    const cursiveBend = [
      { x: 0, y: 10, pressure: 0.5 },
      { x: 3.5, y: 6.5, pressure: 0.5 },
      { x: 7, y: 3, pressure: 0.5 },
      { x: 11.8, y: 4.5, pressure: 0.5 },
      { x: 16.5, y: 6.2, pressure: 0.5 }
    ];
    const relaxedBend = buildRelaxedPoints(cursiveBend, 0.35);
    assert.ok(Math.hypot(relaxedBend[2].x - 7, relaxedBend[2].y - 3) > 0.35, 'tight cursive bend should relax harmoniously instead of staying polygonal');
  });

  it('scales hold tolerance inversely with zoom & trims long stationary hold jitter completely', () => {
    assert.ok(getHoldMoveTolerancePx(0.5) > getHoldMoveTolerancePx(1.5));

    const pts = [];
    for (let i = 0; i < 12; i++) pts.push({ x: 10 + i * 12, y: 100, pressure: 0.5 });
    // Simulate long 320ms+ iPad 120Hz hold (36 jitter samples clustered around (142, 100))
    for (let j = 0; j < 36; j++) {
      pts.push({ x: 142 + (j % 2 === 0 ? 1.5 : -1.5), y: 100 + (j % 3 === 0 ? 1.8 : -1.8), pressure: 0.5 });
    }

    const trimmed = trimStationaryTail(pts, 5.5);
    assert.ok(trimmed.length <= 13, `entire stationary hold cluster should be trimmed (got len ${trimmed.length})`);
    assert.ok(trimmed[trimmed.length - 1].x >= 130);
  });

  it('differentiates marker (Penna gentle pressure + thin feather), pen (Stilografica dynamic), and pencil (Matita strong tilt)', () => {
    const baseSize = 3;
    const params = derivePressureParams({ pressureLight: 10, pressureHeavy: 380, pressureCurve: 55, pressureSpeedWeight: 20 });

    // Penna (marker): sottile a sfioro, stabile a scrittura normale e contenuta anche a pressione alta
    const mFeather = computeInkStrokeWidth('marker', baseSize, 0.02, 0, 0, 1.0, params);
    const mMid     = computeInkStrokeWidth('marker', baseSize, 0.45, 0, 0, 1.0, params);
    const mHigh    = computeInkStrokeWidth('marker', baseSize, 0.9, 0, 0, 1.0, params);
    const mFeatherContrast = mMid / mFeather;
    const mUpperSpread = mHigh / mMid;

    // Stilografica (pen): forte variazione sia per pressione che per inclinazione
    const fLow  = computeInkStrokeWidth('pen', baseSize, 0.1, 0, 0, 1.0, params);
    const fHigh = computeInkStrokeWidth('pen', baseSize, 0.9, 0, 0, 1.0, params);
    const fTilt = computeInkStrokeWidth('pen', baseSize, 0.5, 0.8, 0, 1.0, params);
    const fNoTilt = computeInkStrokeWidth('pen', baseSize, 0.5, 0, 0, 1.0, params);
    const fRatio = fHigh / fLow;

    // Matita (pencil): massima sensibilità relativa all'inclinazione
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
    // Natural 22° grip should not inflate stroke width
    assert.equal(computeTiltNorm({ tiltX: 16, tiltY: 15 }), 0);
    // ~44° slant maps to ~0.5
    const mid = computeTiltNorm({ tiltX: 44, tiltY: 0 });
    assert.ok(Math.abs(mid - 0.5) < 0.02, `expected ~0.5 tilt at 44deg, got ${mid}`);
    // >=64° flat shading saturates cleanly to 1.0
    assert.equal(computeTiltNorm({ tiltX: 65, tiltY: 0 }), 1);

    // Safari / WebKit altitudeAngle fallback when tiltX/Y are 0
    const altRad = ((90 - 45) * Math.PI) / 180; // 45° from vertical
    const extracted = extractEventTilt({ tiltX: 0, tiltY: 0, altitudeAngle: altRad, azimuthAngle: 0 });
    assert.ok(Math.hypot(extracted.tiltX, extracted.tiltY) > 44 && Math.hypot(extracted.tiltX, extracted.tiltY) < 46);
    assert.ok(computeTiltNorm(extracted) > 0.45 && computeTiltNorm(extracted) < 0.6);
  });

  it('computes dynamic pressure-matched prediction width and reseeds synthetic entry pressure cleanly', () => {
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

    // Sub-deadzone pressure progression and synthetic initial reseeding
    const stab = createStrokeStabilizer({ x: 50, y: 50, pressure: 0.28, timeStamp: 100 });
    stab.seedInitialPressure(0.07);
    // Move slightly within deadzone while ramping up pressure (fallback=false)
    const sub1 = stab.filterPoint({ x: 50.2, y: 50, pressure: 0.45, _pressureFallback: false, timeStamp: 108 }, { smoothing: 0.5, scale: 1 });
    assert.equal(sub1.accepted, false);
    // Fallback sample (pressure=0 -> 0.28) must NOT overwrite tracked real pressure
    const subFallback = stab.filterPoint({ x: 50.3, y: 50, pressure: 0.28, _pressureFallback: true, timeStamp: 116 }, { smoothing: 0.5, scale: 1 });
    assert.equal(subFallback.accepted, false);
    assert.ok(Math.abs(subFallback.pressure - sub1.pressure) < 1e-6);
    // Next accepted move continues cleanly from updated pressure
    const acc = stab.filterPoint({ x: 62, y: 50, pressure: 0.65, _pressureFallback: false, timeStamp: 124 }, { smoothing: 0.5, scale: 1 });
    assert.equal(acc.accepted, true);
    assert.ok(acc.pressure > 0.40, `expected continuous sub-deadzone + move pressure ramp > 0.40, got ${acc.pressure}`);
  });

  it('optimizes stabilizer behavior per platform (ios near-zero lag, desktop sharp corner, android irregular dt, zero hold tremor on all)', () => {
    // 1. Stationary hold tremor = 0 accepted across ios, android, desktop at active stabilization
    for (const platform of ['ios', 'android', 'desktop']) {
      for (const smoothing of [0.45, 0.65, 0.85]) {
        const stab = createStrokeStabilizer({ x: 200, y: 200, pressure: 0.4, timeStamp: 1000 }, { platform });
        let accepted = 0;
        for (let i = 1; i <= 30; i++) {
          const r = stab.filterPoint(
            { x: 200 + (i % 2 ? 0.95 : -0.95), y: 200 + (i % 3 ? 0.7 : -0.7), pressure: 0.4, timeStamp: 1000 + i * 8.33 },
            { smoothing, scale: 1.0 }
          );
          if (r.accepted) accepted++;
        }
        assert.equal(accepted, 0, `${platform} hold tremor must stay 0 at smoothing=${smoothing}`);
      }
    }

    // 2. iOS (Apple Pencil) stays faster/lower-lag than desktop at 40% smoothing
    const measureLag = (platform, dtMs) => {
      const stab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform });
      let maxLag = 0;
      for (let i = 1; i <= 15; i++) {
        const rx = 100 + i * 7;
        const ry = 100 + Math.sin(i * 0.4) * 10;
        const res = stab.filterPoint({ x: rx, y: ry, pressure: 0.5, timeStamp: 1000 + i * dtMs }, { smoothing: 0.40, scale: 1.0 });
        maxLag = Math.max(maxLag, Math.hypot(rx - res.x, ry - res.y));
      }
      return maxLag;
    };
    const iosLag40 = measureLag('ios', 8.33);
    const deskLag40 = measureLag('desktop', 16.67);
    assert.ok(iosLag40 < deskLag40, `iOS should track with lower lag than desktop at 40% (${iosLag40} vs ${deskLag40})`);
    assert.ok(iosLag40 < 1.2, `iOS lag at 40% should be minimal (< 1.2px, got ${iosLag40})`);

    // 3. Desktop sharp 90deg V-corner stays crisp (trendGain disengages around sharp turn)
    const deskStab = createStrokeStabilizer({ x: 50, y: 50, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    let lastOut = { x: 50, y: 50 };
    for (let i = 1; i <= 6; i++) {
      lastOut = deskStab.filterPoint({ x: 50 + i * 8, y: 50 + i * 8, pressure: 0.5, timeStamp: 1000 + i * 16.67 }, { smoothing: 0.30, scale: 1.0 });
    }
    const cornerApex = lastOut;
    for (let i = 1; i <= 6; i++) {
      lastOut = deskStab.filterPoint({ x: 98 + i * 8, y: 98 - i * 8, pressure: 0.5, timeStamp: 1100 + i * 16.67 }, { smoothing: 0.30, scale: 1.0 });
    }
    assert.ok(cornerApex.x > 90 && cornerApex.y > 90, 'corner apex should track near vertex (98, 98)');
    assert.ok(lastOut.y < 60, `ascending leg of sharp V-corner must climb back cleanly (got y=${lastOut.y})`);

    // 4. Android handles irregular coalesced dtMs gracefully
    const andStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform: 'android' });
    const dts = [4, 24, 5, 22, 6, 18];
    let ts = 1000;
    let outAnd = null;
    for (let i = 0; i < dts.length; i++) {
      ts += dts[i];
      outAnd = andStab.filterPoint({ x: 100 + (i + 1) * 10, y: 100, pressure: 0.5, timeStamp: ts }, { smoothing: 0.45, scale: 1.0 });
    }
    assert.ok(outAnd && outAnd.accepted && outAnd.x > 145, 'Android stabilizer progresses cleanly under irregular timestamps');
  });

  it('keeps Centripetal Catmull-Rom loop-free under extreme spacing jumps and caps desktop steps', () => {
    // Extreme uneven segment ratio: 35px -> 3px -> 38px must never create cusps or loops
    const p0 = { x: 0, y: 0 };
    const p1 = { x: 35, y: 0 };
    const p2 = { x: 38, y: 2 };
    const p3 = { x: 76, y: 38 };
    const curve = {};
    const out = {};
    prepareSegmentCurve(curve, p0, p1, p2, p3, Math.hypot(3, 2), 0.95);
    let prevX = p1.x;
    for (let i = 1; i <= 8; i++) {
      evalSegmentCurveInto(out, p1, p2, curve, i / 8);
      assert.ok(out.x >= prevX - 0.05 && out.x <= p2.x + 0.3, `monotonic non-looping x (got ${out.x} vs prev ${prevX})`);
      assert.ok(out.y >= -0.4 && out.y <= 2.4, `bounded centripetal y (got ${out.y})`);
      prevX = out.x;
    }

    // Platform step budgets: desktop gets full spline subdivision (no polygonal truncation)
    assert.equal(computePlatformSegmentSteps(28, 0.85, 'desktop'), 6);
    assert.equal(computePlatformSegmentSteps(40, 0.85, 'ios'), 5);

    // Stabilizer preserves slow small cursive arc steps (< 1.38px) when direction is progressive
    const slowCurveStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    let slowAccepted = 0;
    for (let i = 1; i <= 12; i++) {
      const ang = i * 0.12;
      const r = slowCurveStab.filterPoint(
        { x: 100 + Math.sin(ang) * 8, y: 100 + (1 - Math.cos(ang)) * 8, pressure: 0.5, timeStamp: 1000 + i * 16.67 },
        { stabilization: 0.35, scale: 1.0 }
      );
      if (r.accepted) slowAccepted++;
    }
    assert.ok(slowAccepted >= 8, `slow cursive arc with ~0.95px steps should preserve points instead of dropping under restDeadzone (got ${slowAccepted})`);
  });

  it('gives Stilografica (pen) authentic speed tapering and directional fountain-nib contrast vs uniform marker', () => {
    const params = derivePressureParams({ pressureLight: 10, pressureHeavy: 360, pressureCurve: 60, pressureSpeedWeight: 20 });
    const baseSize = 3;

    // Velocity thinning on Stilografica: fast flick is clearly thinner than slow pool
    const slowW = computeInkStrokeWidth('pen', baseSize, 0.5, 0, 0.05, 1.0, params);
    const fastW = computeInkStrokeWidth('pen', baseSize, 0.5, 0, 0.90, 1.0, params);
    assert.ok(fastW < slowW * 0.80, `fast Stilografica flick must slim noticeably (${fastW} vs ${slowW})`);

    // Directional nib factor: downward strokes thicker than horizontal/upward hairlines for pen, neutral for marker/pencil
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

  it('applies dt-aware 240Hz pressure smoothing on iOS without altering desktop behavior', async () => {
    const { buildGaussianSmoothedPoints } = await import('../render/stroke-geometry.js');

    const iosStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.2, timeStamp: 0 }, { platform: 'ios' });
    const deskStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.2, timeStamp: 0 }, { platform: 'desktop' });

    const rIos = iosStab.filterPoint({ x: 112, y: 100, pressure: 0.8, _pressureFallback: false, timeStamp: 4.16 }, { smoothing: 0.5, scale: 1 });
    const rDesk = deskStab.filterPoint({ x: 112, y: 100, pressure: 0.8, _pressureFallback: false, timeStamp: 16.67 }, { smoothing: 0.5, scale: 1 });
    assert.ok(rIos.pressure < rDesk.pressure, `240Hz iOS pressure step should ease smoothly (${rIos.pressure} vs ${rDesk.pressure})`);

    // Post-stroke Gaussian filter smooths pen pressure spikes stronger on ios than desktop
    const spiked = [
      { x: 100, y: 100, pressure: 0.25, pointerType: 'pen' },
      { x: 110, y: 100, pressure: 0.25, pointerType: 'pen' },
      { x: 120, y: 100, pressure: 0.90, pointerType: 'pen' },
      { x: 130, y: 100, pressure: 0.25, pointerType: 'pen' },
      { x: 140, y: 100, pressure: 0.25, pointerType: 'pen' }
    ];
    const deskOut = buildGaussianSmoothedPoints(spiked, 0.25, 'desktop');
    const iosOut = buildGaussianSmoothedPoints(spiked, 0.25, 'ios');
    assert.ok(iosOut[2].pressure < deskOut[2].pressure, `iOS Gaussian pressure smoothing should attenuate spikes more (${iosOut[2].pressure} vs ${deskOut[2].pressure})`);
  });

  it('maximizes dynamic pressure levels across desktop (Surface), android, and ios while keeping full-range pens 1:1', () => {
    // Surface/Desktop full native 0..1 pen preserves 1:1 response without distortion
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

    // Constrained Surface/Android pen (e.g. 0.08..0.64) stretches smoothly to exploit full range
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

    // Custom adaptive pressureTauMs smooths discrete 256-level steps when requested
    const rawStab = createStrokeStabilizer({ x: 0, y: 0, pressure: 0.2, timeStamp: 0 }, { platform: 'desktop', pressureTauMs: 0 });
    const smoothStab = createStrokeStabilizer({ x: 0, y: 0, pressure: 0.2, timeStamp: 0 }, { platform: 'desktop', pressureTauMs: 24 });
    const rawOut = rawStab.filterPoint({ x: 10, y: 0, pressure: 0.8, _pressureFallback: false, timeStamp: 16.67 }, { smoothing: 0.5, scale: 1 });
    const smoothOut = smoothStab.filterPoint({ x: 10, y: 0, pressure: 0.8, _pressureFallback: false, timeStamp: 16.67 }, { smoothing: 0.5, scale: 1 });
    assert.ok(smoothOut.pressure < rawOut.pressure, `adaptive tau=24ms should ease coarse pressure step (${smoothOut.pressure} vs ${rawOut.pressure})`);

    // Prediction width honors dynamic range capabilities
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

  it('preserves sub-0.02 feather pressure granularity, bounds floor subtraction, and updates default curve', () => {
    // 1. Sub-0.02 pressures retain distinct monotonic levels down to 0.005
    const p006 = normalizePenPressure(0.006, { platform: 'desktop', hasDynamicPressure: true, observedPressureMin: 0.005, observedPressureMax: 0.95 });
    const p012 = normalizePenPressure(0.012, { platform: 'desktop', hasDynamicPressure: true, observedPressureMin: 0.005, observedPressureMax: 0.95 });
    const p020 = normalizePenPressure(0.020, { platform: 'desktop', hasDynamicPressure: true, observedPressureMin: 0.005, observedPressureMax: 0.95 });
    assert.ok(p006 >= 0.005 && p006 < p012 && p012 < p020, `expected monotonic sub-0.02 levels (${p006} < ${p012} < ${p020})`);

    // 2. A feather touch after a heavier earlier min (e.g. observedPressureMin=0.08) must not be crushed to near zero
    const featherAfterHeavy = normalizePenPressure(0.02, {
      platform: 'desktop',
      hasDynamicPressure: true,
      observedPressureMin: 0.08,
      observedPressureMax: 0.95
    });
    assert.ok(featherAfterHeavy >= 0.013, `feather touch after minObs=0.08 must stay responsive (got ${featherAfterHeavy})`);

    // 3. Updated default curve (pressureLight=14, pressureCurve=34) gives fine feather contrast for Penna & Stilografica
    const defaults = derivePressureParams({});
    assert.ok(Math.abs(defaults.lightMul - (0.06 + 0.14 * 0.84)) < 1e-6);
    assert.ok(Math.abs(defaults.curve - (0.65 * Math.pow(4.2 / 0.65, 0.34))) < 1e-6);
    const featherPen = computeInkStrokeWidth('pen', 3, 0.02, 0, 0, 1.0, defaults);
    const normalPen = computeInkStrokeWidth('pen', 3, 0.45, 0, 0, 1.0, defaults);
    const featherMarker = computeInkStrokeWidth('marker', 3, 0.02, 0, 0, 1.0, defaults);
    const normalMarker = computeInkStrokeWidth('marker', 3, 0.45, 0, 0, 1.0, defaults);
    assert.ok(normalPen > featherPen * 5.0, `Stilografica normal writing must clearly exceed feather touch (${normalPen} vs ${featherPen})`);
    assert.ok(normalMarker > featherMarker * 3.5, `Penna normal writing must clearly exceed feather touch (${normalMarker} vs ${featherMarker})`);

    // 4. Stabilizer preserves sub-0.02 pressures (down to 0.005) and passes micro-deltas directly when pressureTauMs=0
    const microStab = createStrokeStabilizer({ x: 0, y: 0, pressure: 0.006, timeStamp: 0 }, { platform: 'desktop', pressureTauMs: 0 });
    const m1 = microStab.filterPoint({ x: 8, y: 0, pressure: 0.011, _pressureFallback: false, timeStamp: 16.67 }, { stabilization: 0.40, scale: 1 });
    const m2 = microStab.filterPoint({ x: 16, y: 0, pressure: 0.017, _pressureFallback: false, timeStamp: 33.34 }, { stabilization: 0.40, scale: 1 });
    assert.ok(Math.abs(m1.pressure - 0.011) < 1e-6, `expected exact 0.011 pressure pass-through, got ${m1.pressure}`);
    assert.ok(Math.abs(m2.pressure - 0.017) < 1e-6, `expected exact 0.017 pressure pass-through, got ${m2.pressure}`);
  });

  it('produces frequency-invariant live stabilization across 60Hz, 120Hz, and 240Hz and preserves slow 240Hz cursive', () => {
    const sampleStrokeAtHz = (dtMs, stabilization) => {
      const totalMs = 480;
      const steps = Math.round(totalMs / dtMs);
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const t = i * dtMs;
        const baseX = 40 + t * 0.36;
        const baseY = 120 + Math.sin(t * 0.015) * 14;
        const wobble = stabilization > 0 ? Math.sin(t * 0.085) * 1.4 : 0;
        pts.push({
          x: baseX,
          y: baseY + wobble,
          pressure: 0.5,
          timeStamp: 1000 + t
        });
      }

      const stab = createStrokeStabilizer(pts[0], { platform: 'desktop', dtMsHint: dtMs });
      const out = [{ t: 0, x: pts[0].x, y: pts[0].y }];
      for (let i = 1; i < pts.length; i++) {
        const res = stab.filterPoint(pts[i], { stabilization, scale: 1.0 });
        out.push({ t: pts[i].timeStamp - 1000, x: res.x, y: res.y, accepted: res.accepted });
      }
      return { pts, out };
    };

    // Bypass (0): exact zero lag at 60Hz and 240Hz
    for (const dt of [16.67, 4.17]) {
      const { pts, out } = sampleStrokeAtHz(dt, 0);
      for (let i = 0; i < pts.length; i++) {
        assert.equal(out[i].x, pts[i].x);
        assert.equal(out[i].y, pts[i].y);
      }
    }

    // Active live filter (0.45): trajectories at common timestamps agree within < 0.9px across 60Hz, 120Hz, 240Hz
    const out60 = sampleStrokeAtHz(16.67, 0.45).out;
    const out120 = sampleStrokeAtHz(8.33, 0.45).out;
    const out240 = sampleStrokeAtHz(4.17, 0.45).out;

    const sampleAtTime = (arr, targetT) => {
      for (let i = 1; i < arr.length; i++) {
        if (arr[i].t >= targetT) {
          const span = Math.max(1e-6, arr[i].t - arr[i - 1].t);
          const u = (targetT - arr[i - 1].t) / span;
          return {
            x: arr[i - 1].x + (arr[i].x - arr[i - 1].x) * u,
            y: arr[i - 1].y + (arr[i].y - arr[i - 1].y) * u
          };
        }
      }
      return arr[arr.length - 1];
    };

    for (const tCheck of [140, 200, 260, 320, 380, 440]) {
      const p60 = sampleAtTime(out60, tCheck);
      const p120 = sampleAtTime(out120, tCheck);
      const p240 = sampleAtTime(out240, tCheck);
      const d60_240 = Math.hypot(p60.x - p240.x, p60.y - p240.y);
      const d120_240 = Math.hypot(p120.x - p240.x, p120.y - p240.y);
      assert.ok(d60_240 < 0.90, `60Hz vs 240Hz live trajectory diverged at t=${tCheck}ms: ${d60_240}px`);
      assert.ok(d120_240 < 0.70, `120Hz vs 240Hz live trajectory diverged at t=${tCheck}ms: ${d120_240}px`);
    }

    // Slow cursive arc sampled densely at 240Hz (~0.32px steps) is preserved via physical-span progression check
    const slow240 = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop', dtMsHint: 4.17 });
    let slow240Accepted = 0;
    for (let i = 1; i <= 40; i++) {
      const ang = i * 0.03;
      const r = slow240.filterPoint(
        { x: 100 + Math.sin(ang) * 11, y: 100 + (1 - Math.cos(ang)) * 11, pressure: 0.5, timeStamp: 1000 + i * 4.17 },
        { stabilization: 0.35, scale: 1.0 }
      );
      if (r.accepted) slow240Accepted++;
    }
    assert.ok(slow240Accepted >= 14, `slow 240Hz cursive micro-steps must progress smoothly (got ${slow240Accepted} accepted)`);
  });

  it('respects adaptivePressure=false for fixed 1:1 pressure curve and strongly flattens calligraphic high-tier wobble', () => {
    // When adaptivePressure is explicitly disabled, observed min/max cap must not stretch raw pressure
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

    // Calligraphic tier (0.95) flattens heavy hand shake far stronger than balanced (0.45)
    const shakePts = [];
    for (let i = 0; i <= 30; i++) {
      shakePts.push({ x: 40 + i * 7, y: 150 + Math.sin(i * 1.3) * 5.0, pressure: 0.5, timeStamp: 1000 + i * 16.67 });
    }
    const runTier = (level) => {
      const st = createStrokeStabilizer(shakePts[0], { platform: 'desktop' });
      const ys = [];
      for (let i = 1; i < shakePts.length; i++) {
        const r = st.filterPoint(shakePts[i], { stabilization: level, scale: 1.0 });
        if (r.accepted) ys.push(r.y);
      }
      return ys.reduce((s, y) => s + Math.abs(y - 150), 0) / Math.max(1, ys.length);
    };
    const errBalanced = runTier(0.45);
    const errCalligraphic = runTier(0.95);
    assert.ok(errCalligraphic < errBalanced * 0.78, `high-tier 95% must smooth heavy wobble stronger than balanced 45% (${errCalligraphic} vs ${errBalanced})`);

    // Capped max range (live = 100%) still keeps a 14.6px-tall cursive 'e' legible (> 68% height preserved)
    const letterE = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const a = -0.3 + t * Math.PI * 1.8;
      letterE.push({
        x: 50 + t * 14 + Math.cos(a) * 5,
        y: 100 - Math.sin(a) * 7,
        pressure: 0.45,
        timeStamp: 1000 + i * 16.67
      });
    }
    const maxCfg = getStabilizerParams(1.0, 1.0, 'desktop', false);
    assert.ok(maxCfg.minCutoff >= 1.25 && maxCfg.beta >= 0.018, '100% stabilizer cap stays readable instead of collapsing');
    const st100 = createStrokeStabilizer(letterE[0], { platform: 'desktop' });
    const ys100 = [letterE[0].y];
    for (let i = 1; i < letterE.length; i++) {
      ys100.push(st100.filterPoint(letterE[i], { stabilization: 1.0, scale: 1.0 }).y);
    }
    const rawHeight = Math.max(...letterE.map((p) => p.y)) - Math.min(...letterE.map((p) => p.y));
    const maxHeight = Math.max(...ys100) - Math.min(...ys100);
    assert.ok(maxHeight >= rawHeight * 0.68, `live=100% must keep small cursive letter legible (${maxHeight} vs ${rawHeight})`);
  });

  it('holds jitter inside lazy-string radius and completes release tail smoothly based on exit speed', () => {
    const cfg = getStabilizerParams(0.80, 1.0, 'desktop', true);
    const R = cfg.lazyRadius;
    assert.ok(R > 10);

    // 1. Movimenti dentro R restano bloccati (zero tremolio sul posto)
    const lazyStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.6, timeStamp: 1000 }, { platform: 'desktop' });
    const inside = lazyStab.filterPoint({ x: 100 + R * 0.5, y: 100 + 3, pressure: 0.6, timeStamp: 1016 }, {
      stabilization: 0.80, scale: 1.0, lazyString: true
    });
    assert.equal(inside.accepted, false);

    // 2. Uscita rapida (> 35 px/s): tira il cordino e flushTail completa dolcemente verso la punta reale
    let lastAccepted = { x: 100, y: 100 };
    let prevAccepted = null;
    for (let i = 1; i <= 8; i++) {
      const res = lazyStab.filterPoint({
        x: 100 + i * 14,
        y: 100,
        pressure: 0.6,
        timeStamp: 1016 + i * 16.67
      }, { stabilization: 0.80, scale: 1.0, lazyString: true });
      if (res.accepted) {
        prevAccepted = lastAccepted;
        lastAccepted = { x: res.x, y: res.y };
      }
    }
    const rawTipX = 100 + 8 * 14; // 212
    assert.ok(lastAccepted.x < rawTipX - 3, `Cord must trail behind pen tip while drawing (${lastAccepted.x} < ${rawTipX})`);

    const fastTail = lazyStab.flushTail({
      lazyString: true,
      stabilization: 0.80,
      scale: 1.0,
      speedPx: 14,
      prevPoint: prevAccepted
    });
    assert.ok(fastTail.length >= 2, 'Fast lift-off must emit smooth quadratic catch-up points');
    assert.ok(fastTail[fastTail.length - 1].x > rawTipX - 1.5, 'Fast catch-up must reach pen tip cleanly');
    assert.ok(fastTail[fastTail.length - 1].pressure < 0.6, 'Release tail gently tapers exit pressure');

    // 3. Stacco lento da fermo: non scatta in avanti
    const slowStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.6, timeStamp: 1000 }, { platform: 'desktop' });
    let slowLast = { x: 100, y: 100 };
    let slowPrev = null;
    for (let i = 1; i <= 4; i++) {
      const r = slowStab.filterPoint({ x: 100 + i * 12, y: 100, pressure: 0.6, timeStamp: 1000 + i * 400 }, {
        stabilization: 0.80, scale: 1.0, lazyString: true
      });
      if (r.accepted) {
        slowPrev = slowLast;
        slowLast = { x: r.x, y: r.y };
      }
    }
    // Pausa lunga con micro-spostamento dentro R prima dello stacco
    slowStab.filterPoint({ x: 100 + 48 + 3, y: 100, pressure: 0.6, timeStamp: 3000 }, {
      stabilization: 0.80, scale: 1.0, lazyString: true
    });
    const slowTail = slowStab.flushTail({
      lazyString: true,
      stabilization: 0.80,
      scale: 1.0,
      speedPx: 0.2,
      prevPoint: slowPrev
    });
    assert.equal(slowTail.length, 0, 'Stationary slow lift-off must not jump across cord radius');
  });
});




