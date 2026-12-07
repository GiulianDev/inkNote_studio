import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  getStabilizerParams,
  createStrokeStabilizer
} from './live-stabilizer.js';

describe('filters/live-stabilizer: One Euro FOH, progressive ramp, bypass 0%, and lazyString', () => {
  it('bypasses stabilization 1:1 at 0% and ramps gently across 5%, 15%, and 30%', () => {
    const t0 = getStabilizerParams(0, 1.0, 'desktop', false);
    const t5 = getStabilizerParams(0.05, 1.0, 'desktop', false);
    const t15 = getStabilizerParams(0.15, 1.0, 'desktop', false);
    const t30 = getStabilizerParams(0.30, 1.0, 'desktop', false);
    const t70 = getStabilizerParams(0.70, 1.0, 'desktop', false);
    const t100 = getStabilizerParams(1.0, 1.0, 'desktop', false);

    assert.equal(t0.mode, 'bypass');
    assert.equal(t0.minCutoff, Infinity);

    assert.ok(t5.minCutoff > 40 && t5.restDeadzone < 0.15, `5% should remain very light (${t5.minCutoff}Hz, restDz=${t5.restDeadzone})`);
    assert.ok(t5.minCutoff > t15.minCutoff && t15.minCutoff > t30.minCutoff && t30.minCutoff > t70.minCutoff && t70.minCutoff > t100.minCutoff);
    assert.ok(t5.restDeadzone < t15.restDeadzone && t15.restDeadzone < t30.restDeadzone);
    assert.ok(t100.minCutoff >= 1.5 && t100.beta >= 0.02, '100% cap remains legible rather than collapsing tiny loops');

    // Exact 1:1 bypass at stabilization=0
    const rawPts = [
      { x: 100, y: 100, pressure: 0.4, timeStamp: 1000 },
      { x: 101.2, y: 100.4, pressure: 0.42, timeStamp: 1016.67 },
      { x: 108.5, y: 105.9, pressure: 0.45, timeStamp: 1033.34 }
    ];
    const stab0 = createStrokeStabilizer(rawPts[0], { platform: 'desktop' });
    for (let i = 1; i < rawPts.length; i++) {
      const out = stab0.filterPoint(rawPts[i], { stabilization: 0, lazyString: true, scale: 1.0 });
      assert.equal(out.accepted, true);
      assert.equal(out.x, rawPts[i].x);
      assert.equal(out.y, rawPts[i].y);
    }
  });

  it('suppresses stationary micro-tremor jitter smoothly across medium-to-high levels without locking tiny details at 1%', () => {
    for (const smoothing of [0.50, 0.65, 0.85]) {
      const stab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.4, timeStamp: 1000 });
      let acceptedCount = 0;
      for (let i = 1; i <= 40; i++) {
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

    const live1 = getStabilizerParams(0.01, 1.0, 'desktop', false);
    assert.ok(live1.restDeadzone < 0.05, `live=1% restDeadzone must stay near zero (got ${live1.restDeadzone})`);
    assert.ok(live1.minCutoff > 25, `live=1% minCutoff must stay nearly transparent (got ${live1.minCutoff})`);
  });

  it('tracks fast strokes closely and reduces high-frequency wobble compared to stabilization=0', () => {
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
      const r0 = stabRaw.filterPoint(rawTrace[i], { stabilization: 0, scale: 1.0 });
      if (r0.accepted) ysRaw.push(r0.y);
      const r1 = stabSmooth.filterPoint(rawTrace[i], { stabilization: 0.85, scale: 1.0 });
      if (r1.accepted) ysSmooth.push(r1.y);
    }

    const wobble = (arr) => arr.reduce((acc, v) => acc + Math.abs(v - 200), 0) / arr.length;
    assert.ok(
      wobble(ysSmooth) < wobble(ysRaw) * 0.72,
      `live stabilization must dampen zigzag wobble cleanly (got ${wobble(ysSmooth)} vs ${wobble(ysRaw)})`
    );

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

  it('keeps near-zero spatial lag at low stabilization (0 -> 1 -> 15) on 60Hz Surface Go 1 strokes', () => {
    const measureTrackingLag = (stabilization) => {
      const stab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 });
      let maxLag = 0;
      for (let i = 1; i <= 20; i++) {
        const rawX = 100 + i * 5;
        const rawY = 100 + Math.sin(i * 0.35) * 8;
        const res = stab.filterPoint(
          { x: rawX, y: rawY, pressure: 0.5, timeStamp: 1000 + i * 16.67 },
          { stabilization, scale: 1.0 }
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

    assert.equal(lag0, 0, 'stabilization=0 must have exact zero spatial lag');
    assert.ok(lag1 < 0.75, `stabilization=1 must not jump into heavy lag (got ${lag1}px)`);
    assert.ok(lag2 < 0.85, `stabilization=2 must stay ultra-responsive (got ${lag2}px)`);
    assert.ok(lag15 < 1.5, `stabilization=15 must stay under 1.5px lag (got ${lag15}px)`);
    assert.ok(lag1 <= lag15 && lag15 <= lag50 && lag50 <= lag90, 'lag/damping progression must be monotonic across tiers');
  });

  it('exposes continuous O(1) One Euro curve and optional lazy-string cord mode', () => {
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
    assert.equal(tMax100.mode, 'one-euro');
    assert.equal(tLazy70.mode, 'lazy-string');

    assert.equal(tLow1.lazyRadius, 0);
    assert.equal(tMax100.lazyRadius, 0);
    assert.ok(tLazy70.lazyRadius >= 8 && tLazy70.lazyRadius <= 15);
    assert.ok(Math.abs(tLazyZoom2.lazyRadius - tLazy70.lazyRadius * 0.5) < 1e-6, 'lazyRadius scales inversely with viewport scale');

    assert.ok(tLow1.deadzone < 0.05, 'slider=1 deadzone must start near zero instead of jumping');
    assert.ok(tLow1.minCutoff > tLow30.minCutoff && tLow30.minCutoff > tMid31.minCutoff && tMid31.minCutoff > tMid65.minCutoff && tMid65.minCutoff > tCall66.minCutoff && tCall66.minCutoff > tMax100.minCutoff);
    assert.ok(tLow1.beta > tLow30.beta && tLow30.beta > tMid65.beta && tMid65.beta > tMax100.beta);
    assert.ok((tLow30.minCutoff - tMid31.minCutoff) / tLow30.minCutoff < 0.06);
    assert.ok((tMid65.minCutoff - tCall66.minCutoff) / tMid65.minCutoff < 0.05);

    const slowPts = [];
    for (let i = 0; i <= 24; i++) {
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
      if (r45.accepted) euroDeviations45.push(Math.abs(r45.x - r45.y) * Math.SQRT1_2);
      const r75 = slowOneEuro75.filterPoint(slowPts[i], { stabilization: 0.75, scale: 1 });
      if (r75.accepted) euroDeviations75.push(Math.abs(r75.x - r75.y) * Math.SQRT1_2);
    }
    assert.equal(zeroMaxErr, 0, 'stabilization=0 must pass raw points 1:1 even at slow speed');
    const rawPerp = slowPts.slice(1).reduce((s, p) => s + Math.abs(p.x - p.y) * Math.SQRT1_2, 0) / (slowPts.length - 1);
    const euroPerp45 = euroDeviations45.reduce((s, d) => s + d, 0) / Math.max(1, euroDeviations45.length);
    const euroPerp75 = euroDeviations75.reduce((s, d) => s + d, 0) / Math.max(1, euroDeviations75.length);
    assert.ok(euroPerp45 < rawPerp * 0.90, `One Euro 45% must ease slow diagonal MPP wobble (got ${euroPerp45} vs ${rawPerp})`);
    assert.ok(euroPerp75 < rawPerp * 0.65 && euroPerp75 < euroPerp45, `One Euro 75% must cut slow diagonal MPP wobble strongly (got ${euroPerp75} vs ${rawPerp})`);
  });

  it('reseeds synthetic initial pressure and preserves sub-0.02 granularity cleanly', () => {
    const stab = createStrokeStabilizer({ x: 50, y: 50, pressure: 0.28, timeStamp: 100 });
    stab.seedInitialPressure(0.07);
    const sub1 = stab.filterPoint({ x: 50.05, y: 50, pressure: 0.45, _pressureFallback: false, timeStamp: 108 }, { stabilization: 0.5, scale: 1 });
    assert.equal(sub1.accepted, false);
    const subFallback = stab.filterPoint({ x: 50.10, y: 50, pressure: 0.28, _pressureFallback: true, timeStamp: 116 }, { stabilization: 0.5, scale: 1 });
    assert.equal(subFallback.accepted, false);
    assert.ok(Math.abs(subFallback.pressure - sub1.pressure) < 1e-6);
    const acc = stab.filterPoint({ x: 62, y: 50, pressure: 0.65, _pressureFallback: false, timeStamp: 124 }, { stabilization: 0.5, scale: 1 });
    assert.equal(acc.accepted, true);
    assert.ok(acc.pressure > 0.40, `expected continuous sub-deadzone + move pressure ramp > 0.40, got ${acc.pressure}`);

    const microStab = createStrokeStabilizer({ x: 0, y: 0, pressure: 0.006, timeStamp: 0 }, { platform: 'desktop', pressureTauMs: 0 });
    const m1 = microStab.filterPoint({ x: 8, y: 0, pressure: 0.011, _pressureFallback: false, timeStamp: 16.67 }, { stabilization: 0.40, scale: 1 });
    const m2 = microStab.filterPoint({ x: 16, y: 0, pressure: 0.017, _pressureFallback: false, timeStamp: 33.34 }, { stabilization: 0.40, scale: 1 });
    assert.ok(Math.abs(m1.pressure - 0.011) < 1e-6);
    assert.ok(Math.abs(m2.pressure - 0.017) < 1e-6);

    const iosStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.2, timeStamp: 0 }, { platform: 'ios' });
    const deskStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.2, timeStamp: 0 }, { platform: 'desktop' });
    const rIos = iosStab.filterPoint({ x: 112, y: 100, pressure: 0.8, _pressureFallback: false, timeStamp: 4.16 }, { stabilization: 0.5, scale: 1 });
    const rDesk = deskStab.filterPoint({ x: 112, y: 100, pressure: 0.8, _pressureFallback: false, timeStamp: 16.67 }, { stabilization: 0.5, scale: 1 });
    assert.ok(rIos.pressure < rDesk.pressure, `240Hz iOS pressure step should ease smoothly (${rIos.pressure} vs ${rDesk.pressure})`);

    const rawStab = createStrokeStabilizer({ x: 0, y: 0, pressure: 0.2, timeStamp: 0 }, { platform: 'desktop', pressureTauMs: 0 });
    const smoothStab = createStrokeStabilizer({ x: 0, y: 0, pressure: 0.2, timeStamp: 0 }, { platform: 'desktop', pressureTauMs: 24 });
    const rawOut = rawStab.filterPoint({ x: 10, y: 0, pressure: 0.8, _pressureFallback: false, timeStamp: 16.67 }, { stabilization: 0.5, scale: 1 });
    const smoothOut = smoothStab.filterPoint({ x: 10, y: 0, pressure: 0.8, _pressureFallback: false, timeStamp: 16.67 }, { stabilization: 0.5, scale: 1 });
    assert.ok(smoothOut.pressure < rawOut.pressure);
  });

  it('optimizes stabilizer behavior per platform (ios near-zero lag, desktop sharp corner, android irregular dt, zero hold tremor on all)', () => {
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

    const measureLag = (platform, dtMs) => {
      const stab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform });
      let maxLag = 0;
      for (let i = 1; i <= 15; i++) {
        const rx = 100 + i * 7;
        const ry = 100 + Math.sin(i * 0.4) * 10;
        const res = stab.filterPoint({ x: rx, y: ry, pressure: 0.5, timeStamp: 1000 + i * dtMs }, { stabilization: 0.40, scale: 1.0 });
        maxLag = Math.max(maxLag, Math.hypot(rx - res.x, ry - res.y));
      }
      return maxLag;
    };
    const iosLag40 = measureLag('ios', 8.33);
    const deskLag40 = measureLag('desktop', 16.67);
    assert.ok(iosLag40 < deskLag40, `iOS should track with lower lag than desktop at 40% (${iosLag40} vs ${deskLag40})`);
    assert.ok(iosLag40 < 1.2, `iOS lag at 40% should be minimal (< 1.2px, got ${iosLag40})`);

    const deskStab = createStrokeStabilizer({ x: 50, y: 50, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    let lastOut = { x: 50, y: 50 };
    for (let i = 1; i <= 6; i++) {
      lastOut = deskStab.filterPoint({ x: 50 + i * 8, y: 50 + i * 8, pressure: 0.5, timeStamp: 1000 + i * 16.67 }, { stabilization: 0.30, scale: 1.0 });
    }
    const cornerApex = lastOut;
    for (let i = 1; i <= 6; i++) {
      lastOut = deskStab.filterPoint({ x: 98 + i * 8, y: 98 - i * 8, pressure: 0.5, timeStamp: 1100 + i * 16.67 }, { stabilization: 0.30, scale: 1.0 });
    }
    assert.ok(cornerApex.x > 90 && cornerApex.y > 90, 'corner apex should track near vertex (98, 98)');
    assert.ok(lastOut.y < 60, `ascending leg of sharp V-corner must climb back cleanly (got y=${lastOut.y})`);

    const andStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform: 'android' });
    const dts = [4, 24, 5, 22, 6, 18];
    let ts = 1000;
    let outAnd = null;
    for (let i = 0; i < dts.length; i++) {
      ts += dts[i];
      outAnd = andStab.filterPoint({ x: 100 + (i + 1) * 10, y: 100, pressure: 0.5, timeStamp: ts }, { stabilization: 0.45, scale: 1.0 });
    }
    assert.ok(outAnd && outAnd.accepted && outAnd.x > 145, 'Android stabilizer progresses cleanly under irregular timestamps');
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

    for (const dt of [16.67, 4.17]) {
      const { pts, out } = sampleStrokeAtHz(dt, 0);
      for (let i = 0; i < pts.length; i++) {
        assert.equal(out[i].x, pts[i].x);
        assert.equal(out[i].y, pts[i].y);
      }
    }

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

  it('flattens high-tier shake far stronger than mid-tier while keeping live=100% small cursive readable', () => {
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
    assert.ok(maxCfg.minCutoff >= 1.5 && maxCfg.beta >= 0.02);
    const st100 = createStrokeStabilizer(letterE[0], { platform: 'desktop' });
    const ys100 = [letterE[0].y];
    for (let i = 1; i < letterE.length; i++) {
      ys100.push(st100.filterPoint(letterE[i], { stabilization: 1.0, scale: 1.0 }).y);
    }
    const rawHeight = Math.max(...letterE.map((p) => p.y)) - Math.min(...letterE.map((p) => p.y));
    const maxHeight = Math.max(...ys100) - Math.min(...ys100);
    assert.ok(maxHeight >= rawHeight * 0.70, `live=100% must keep small cursive letter legible (${maxHeight} vs ${rawHeight})`);
  });

  it('holds jitter inside lazy-string radius and completes release tail smoothly based on exit speed', () => {
    const cfg = getStabilizerParams(0.80, 1.0, 'desktop', true);
    const R = cfg.lazyRadius;
    assert.ok(R > 10);

    const lazyStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.6, timeStamp: 1000 }, { platform: 'desktop' });
    const inside = lazyStab.filterPoint({ x: 100 + R * 0.5, y: 100 + 3, pressure: 0.6, timeStamp: 1016 }, {
      stabilization: 0.80, scale: 1.0, lazyString: true
    });
    assert.equal(inside.accepted, false);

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
    const rawTipX = 100 + 8 * 14;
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
