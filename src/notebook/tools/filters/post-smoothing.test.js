import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SMOOTHING_ALGORITHMS,
  DEFAULT_SMOOTHING_ALGORITHM,
  normalizeSmoothingAlgorithm,
  computeRelaxWeight,
  buildGaussianSmoothedPoints,
  buildRelaxedPoints,
  classifyStrokeIntent,
  fitHybridGoodNotesStroke,
  fitNaturalOneNoteStroke,
  fitPolynomialStroke,
  computePostSmoothedPoints,
  getPostSmoothedStrokePoints
} from './post-smoothing.js';
import {
  computeStrokeBitmapSpec,
  serializeStrokeForRenderWorker,
  renderStrokeOntoSurface
} from '../../render/stroke-bitmap-core.js';

function makeZigzagCurve(count = 24, amp = 2.0) {
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const x = 40 + t * 180;
    const baseY = 120 + Math.sin(t * Math.PI) * 35;
    const jitter = (i > 0 && i < count) ? ((i % 2 === 0 ? 1 : -1) * amp) : 0;
    pts.push({
      x,
      y: baseY + jitter,
      pressure: 0.25 + 0.5 * t,
      tiltX: 10 * t,
      tiltY: 5,
      speed: 2.0 + t * 3.0,
      pointerType: 'pen',
      timeStamp: 1000 + i * 16.67
    });
  }
  return pts;
}

describe('filters/post-smoothing: Automatico (Ibrido), Scrittura, e Disegno (Fluido)', () => {
  it('validates smoothing algorithm normalization and performs true 1:1 raw bypass at smoothness=0', () => {
    assert.deepEqual(SMOOTHING_ALGORITHMS, ['auto', 'hybrid', 'polynomial']);
    assert.equal(DEFAULT_SMOOTHING_ALGORITHM, 'auto');
    assert.equal(normalizeSmoothingAlgorithm('auto'), 'auto');
    assert.equal(normalizeSmoothingAlgorithm('hybrid'), 'hybrid');
    assert.equal(normalizeSmoothingAlgorithm('gaussian'), 'hybrid');
    assert.equal(normalizeSmoothingAlgorithm('polynomial'), 'polynomial');
    assert.equal(normalizeSmoothingAlgorithm('unknown'), 'auto');

    const raw = makeZigzagCurve();
    for (const algorithm of SMOOTHING_ALGORITHMS) {
      const out = computePostSmoothedPoints(raw, { smoothness: 0, algorithm, platform: 'desktop' });
      assert.equal(out, raw, `smoothness=0 must return exact original array reference for ${algorithm}`);
    }
  });

  it('produces frequency-invariant post-stroke Gaussian smoothing across 60Hz/240Hz, eases iOS pressure spikes, and protects corners', () => {
    const buildArc = (stepPx, dtMs, includeTs) => {
      const pts = [];
      const count = Math.round(120 / stepPx);
      for (let i = 0; i <= count; i++) {
        const x = i * stepPx;
        const y = 100 + Math.sin(x * 0.075) * 14;
        const pt = { x, y, pressure: 0.5 };
        if (includeTs) pt.timeStamp = 1000 + i * dtMs;
        pts.push(pt);
      }
      return pts;
    };

    const evalYAtX = (pts, targetX) => {
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].x >= targetX) {
          const span = Math.max(1e-6, pts[i].x - pts[i - 1].x);
          const u = (targetX - pts[i - 1].x) / span;
          return pts[i - 1].y + (pts[i].y - pts[i - 1].y) * u;
        }
      }
      return pts[pts.length - 1].y;
    };

    const sparseSaved = buildGaussianSmoothedPoints(buildArc(8, 16.67, false), 0.50, 'desktop');
    const denseSaved = buildGaussianSmoothedPoints(buildArc(2, 4.17, false), 0.50, 'desktop');
    for (const xCheck of [24, 40, 56, 72, 88]) {
      const diff = Math.abs(evalYAtX(sparseSaved, xCheck) - evalYAtX(denseSaved, xCheck));
      assert.ok(diff < 0.70, `saved 60Hz vs 240Hz arc Gaussian diverged at x=${xCheck}: ${diff}px`);
    }

    const sparseTimed = buildGaussianSmoothedPoints(buildArc(8, 16.67, true), 0.50, 'desktop');
    const denseTimed = buildGaussianSmoothedPoints(buildArc(2, 4.17, true), 0.50, 'desktop');
    for (const xCheck of [24, 40, 56, 72, 88]) {
      const diff = Math.abs(evalYAtX(sparseTimed, xCheck) - evalYAtX(denseTimed, xCheck));
      assert.ok(diff < 0.70, `timed 60Hz vs 240Hz space-time Gaussian diverged at x=${xCheck}: ${diff}px`);
    }

    const denseL = [];
    for (let i = 0; i <= 10; i++) {
      denseL.push({ x: 0, y: i * 2.5, pressure: 0.5, timeStamp: 2000 + i * 4.17 });
    }
    for (let i = 1; i <= 10; i++) {
      denseL.push({ x: i * 2.5, y: 25, pressure: 0.5, timeStamp: 2041.7 + i * 4.17 });
    }
    const smoothedL = buildGaussianSmoothedPoints(denseL, 0.25, 'desktop');
    const cornerDrift = Math.hypot(smoothedL[10].x - 0, smoothedL[10].y - 25);
    assert.ok(cornerDrift < 0.65, `dense 240Hz L-corner must remain sharp (drift=${cornerDrift}px)`);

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

  it('relaxes zigzag micro-wobble progressively via computeRelaxWeight / buildRelaxedPoints', () => {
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

    assert.equal(rawPts, zigzag);
    assert.equal(highPts[0], zigzag[0]);
    assert.equal(highPts[highPts.length - 1], zigzag[zigzag.length - 1]);

    const avgDev = (arr) => arr.slice(1, -1).reduce((s, p) => s + Math.abs(p.y - 100), 0) / (arr.length - 2);
    assert.ok(avgDev(midPts) < avgDev(zigzag) * 0.94);
    assert.ok(avgDev(highPts) < avgDev(midPts) * 0.5);

    const sharpL = [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 0, y: 20, pressure: 0.5 },
      { x: 0, y: 40, pressure: 0.5 },
      { x: 20, y: 40, pressure: 0.5 },
      { x: 40, y: 40, pressure: 0.5 }
    ];
    const sharpSmoothed = buildRelaxedPoints(sharpL, 0.20);
    assert.ok(Math.hypot(sharpSmoothed[2].x - 0, sharpSmoothed[2].y - 40) < 0.6);
  });

  it('Hybrid (Scrittura) fits smooth Cubic Beziers on noisy waves while keeping sharp L corners intact', () => {
    const wavy = makeZigzagCurve(24, 2.2);
    const smoothed = fitHybridGoodNotesStroke(wavy, 0.55, 'desktop', 1.0);
    assert.ok(smoothed.length >= wavy.length);
    assert.equal(smoothed[0].x, wavy[0].x);
    assert.equal(smoothed[0].y, wavy[0].y);
    assert.equal(smoothed[smoothed.length - 1].x, wavy[wavy.length - 1].x);
    assert.equal(smoothed[smoothed.length - 1].y, wavy[wavy.length - 1].y);

    const curvatureEnergy = (arr) => {
      let e = 0;
      for (let i = 1; i < arr.length - 1; i++) {
        const dx = arr[i + 1].x - 2 * arr[i].x + arr[i - 1].x;
        const dy = arr[i + 1].y - 2 * arr[i].y + arr[i - 1].y;
        e += dx * dx + dy * dy;
      }
      return e / Math.max(1, arr.length - 2);
    };
    assert.ok(
      curvatureEnergy(smoothed) < curvatureEnergy(wavy) * 0.25,
      'Hybrid Cubic Bezier fitting must strongly eliminate zig-zag second-difference energy'
    );

    const letterL = [];
    for (let i = 0; i <= 8; i++) {
      letterL.push({ x: 100, y: 100 + i * 10, pressure: 0.5, pointerType: 'pen' });
    }
    for (let i = 1; i <= 6; i++) {
      letterL.push({ x: 100 + i * 10, y: 180, pressure: 0.5, pointerType: 'pen' });
    }
    const fittedL = fitHybridGoodNotesStroke(letterL, 0.50, 'desktop', 1.0);
    const minDistToCorner = fittedL.reduce(
      (best, p) => Math.min(best, Math.hypot(p.x - 100, p.y - 180)),
      Infinity
    );
    assert.ok(minDistToCorner < 1.6, `Hybrid corner cusp must remain crisp near (100, 180), got minDist=${minDistToCorner}`);

    const mid = fittedL[Math.floor(fittedL.length / 2)];
    assert.ok(Number.isFinite(mid.pressure) && mid.pressure >= 0.4 && mid.pressure <= 0.6);
  });

  it('Natural densifies sparse 60Hz segments and compensates zoom-out captureScale', () => {
    const sparse = [
      { x: 0, y: 100, pressure: 0.3, pointerType: 'pen' },
      { x: 32, y: 103, pressure: 0.5, pointerType: 'pen' },
      { x: 64, y: 97, pressure: 0.7, pointerType: 'pen' },
      { x: 96, y: 100, pressure: 0.5, pointerType: 'pen' }
    ];
    const normalZoom = fitNaturalOneNoteStroke(sparse, 0.45, 'desktop', 1.0);
    const zoomedOut = fitNaturalOneNoteStroke(sparse, 0.45, 'desktop', 0.4);
    assert.ok(normalZoom.length > sparse.length, 'Sparse long steps should refine into smooth dense arc');
    const midNormal = normalZoom[Math.floor(normalZoom.length / 2)].y;
    const midZoomOut = zoomedOut[Math.floor(zoomedOut.length / 2)].y;
    assert.ok(Math.abs(midZoomOut - 100) <= Math.abs(midNormal - 100) + 0.2);

    // Normalizing speed by captureScale enables fast-speed densification under zoom-out
    const slowPageSpeedZoomedOut = [
      { x: 0, y: 110, pressure: 0.5, speed: 1.5, pointerType: 'pen' },
      { x: 10, y: 102, pressure: 0.5, speed: 1.5, pointerType: 'pen' },
      { x: 20, y: 102, pressure: 0.5, speed: 1.5, pointerType: 'pen' },
      { x: 30, y: 110, pressure: 0.5, speed: 1.5, pointerType: 'pen' }
    ];
    // At captureScale=1.0, effectiveSpeed=1.5 <= 1.8 -> threshold 9/10/11 (not densified on 10px segment in fitHybrid edge threshold 9*0.72=6.48 vs 9)
    // With maxStepPx=10 and speed=1.5: captureScale=1.0 gives threshold=10 (<=10, no split), captureScale=1.8 gives effectiveSpeed=2.7>1.8 -> threshold=7.2 (<10, densifies!)
    const hybScale1 = fitHybridGoodNotesStroke(slowPageSpeedZoomedOut, 0.02, 'desktop', 1.0);
    const hybScaleZoomIn = fitHybridGoodNotesStroke(slowPageSpeedZoomedOut, 0.02, 'desktop', 1.8);
    assert.ok(hybScaleZoomIn.length >= hybScale1.length);
  });

  it('Fluid Polynomial fits smooth sweeping arch into continuous Chebyshev curve and splits complex letters cleanly', () => {
    const arch = [];
    for (let i = 0; i <= 30; i++) {
      const t = i / 30;
      const tremor = (i > 0 && i < 30) ? Math.sin(i * 1.9) * 2.5 : 0;
      arch.push({
        x: 50 + t * 240,
        y: 200 - Math.sin(t * Math.PI) * 40 + tremor,
        pressure: 0.2 + 0.6 * t,
        pointerType: 'pen'
      });
    }
    const polyArch = fitPolynomialStroke(arch, 0.65, 1.0);
    assert.equal(polyArch[0].x, arch[0].x);
    assert.equal(polyArch[polyArch.length - 1].x, arch[arch.length - 1].x);

    const maxArchErr = polyArch.reduce((mx, p) => {
      const t = (p.x - 50) / 240;
      const idealY = 200 - Math.sin(Math.max(0, Math.min(1, t)) * Math.PI) * 40;
      return Math.max(mx, Math.abs(p.y - idealY));
    }, 0);
    assert.ok(maxArchErr < 2.2, `Chebyshev polynomial must follow ideal sweeping arch without tremor (maxErr=${maxArchErr})`);

    const loops = [];
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      loops.push({
        x: 50 + t * 80,
        y: 120 + Math.sin(t * Math.PI * 8) * 18,
        pressure: 0.5,
        pointerType: 'pen'
      });
    }
    const polyLoops = fitPolynomialStroke(loops, 0.45, 1.0);
    const maxPeak = polyLoops.reduce((mx, p) => Math.max(mx, Math.abs(p.y - 120)), 0);
    assert.ok(maxPeak > 14, `Recursive Chebyshev split guard must preserve multi-loop letter peaks (got peak=${maxPeak})`);
  });

  it('caches non-enumerable _postSmoothCache and invalidates when algorithm, smoothness, or length changes', () => {
    const stroke = {
      tool: 'pen',
      size: 3,
      smoothing: 0.55,
      smoothingAlgorithm: 'hybrid',
      captureScale: 1.0,
      points: makeZigzagCurve(16, 1.8)
    };

    const p1 = getPostSmoothedStrokePoints(stroke, 0.55, 'desktop', 'hybrid');
    const p1Again = getPostSmoothedStrokePoints(stroke, 0.55, 'desktop', 'hybrid');
    assert.equal(p1, p1Again, 'identical stroke/params must hit _postSmoothCache');
    assert.equal(Object.keys(stroke).includes('_postSmoothCache'), false, '_postSmoothCache must stay non-enumerable');

    stroke.smoothingAlgorithm = 'polynomial';
    const p2 = getPostSmoothedStrokePoints(stroke, 0.55, 'desktop', 'hybrid');
    assert.notEqual(p2, p1, 'changing smoothingAlgorithm must invalidate cache');
  });

  it('serializes and restores non-enumerable _postSmoothCache across worker boundary & defaults spec smoothness to 0', () => {
    const stroke = {
      tool: 'pen',
      color: '#111111',
      size: 4,
      opacity: 1.0,
      style: 'solid',
      smoothing: 0.55,
      smoothingAlgorithm: 'hybrid',
      captureScale: 1.2,
      points: makeZigzagCurve(14, 1.8)
    };
    const cachedPts = getPostSmoothedStrokePoints(stroke, 0.55, 'desktop', 'hybrid');
    assert.ok(stroke._postSmoothCache && stroke._postSmoothCache.points === cachedPts);

    const payload = serializeStrokeForRenderWorker(stroke);
    assert.ok(payload.postSmoothCache, 'worker serialization must include precomputed postSmoothCache');
    assert.equal(payload.postSmoothCache.key, stroke._postSmoothCache.key);
    assert.equal(payload.postSmoothCache.points.length, cachedPts.length);

    // renderStrokeOntoSurface restores non-enumerable _postSmoothCache on deserialized worker payload
    const mockCtx = {
      save() {}, restore() {}, setTransform() {}, clearRect() {}, scale() {}, translate() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, closePath() {}, fill() {}, stroke() {},
      setLineDash() {}
    };
    const mockCanvas = { width: 100, height: 100, getContext: () => mockCtx };
    const defaultSpec = computeStrokeBitmapSpec(stroke, 1, false);
    assert.equal(defaultSpec.smoothKey, 0, 'computeStrokeBitmapSpec default smoothness must be 0 in Phase 1');

    const activeSpec = computeStrokeBitmapSpec(stroke, 1, false, 0.55, 'hybrid');
    renderStrokeOntoSurface(mockCanvas, payload, activeSpec, {
      platformFamily: 'desktop',
      defaultSmoothing: 0.55,
      defaultSmoothingAlgorithm: 'hybrid'
    });
    assert.ok(payload._postSmoothCache && payload._postSmoothCache.key === payload.postSmoothCache.key);
    assert.equal(Object.keys(payload).includes('_postSmoothCache'), false);
  });

  it('classifies writing vs drawing (with 11.0px chord resisting 240Hz jitter) and dispatches in auto mode', () => {
    const cursive = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      cursive.push({
        x: 40 + t * 55 + Math.sin(t * Math.PI * 4) * 8,
        y: 120 - Math.sin(t * Math.PI * 4) * 14,
        pressure: 0.5,
        speed: 0.8,
        pointerType: 'pen'
      });
    }
    assert.equal(classifyStrokeIntent(cursive), 'writing');

    const wideArc = [];
    for (let i = 0; i <= 28; i++) {
      const t = i / 28;
      wideArc.push({
        x: 30 + t * 280,
        y: 220 - Math.sin(t * Math.PI) * 55,
        pressure: 0.5,
        speed: 2.2,
        pointerType: 'pen'
      });
    }
    assert.equal(classifyStrokeIntent(wideArc), 'drawing');

    // Dense 240Hz smooth drawing arc with 1.8px perpendicular micro-jitter must still classify as 'drawing' thanks to 11.0px chord
    const dense240Arc = [];
    for (let i = 0; i <= 140; i++) {
      const t = i / 140;
      const jit = (i > 2 && i < 138) ? ((i % 2 === 0 ? 1 : -1) * 1.6) : 0;
      dense240Arc.push({
        x: 30 + t * 280,
        y: 220 - Math.sin(t * Math.PI) * 60 + jit,
        pressure: 0.5,
        speed: 2.0,
        pointerType: 'pen'
      });
    }
    assert.equal(classifyStrokeIntent(dense240Arc), 'drawing');

    const noisyWideArc = wideArc.map((p, i) => ({
      ...p,
      y: p.y + (i > 0 && i < wideArc.length - 1 ? Math.sin(i * 2.1) * 2.4 : 0)
    }));
    const autoDrawing = computePostSmoothedPoints(noisyWideArc, { smoothness: 0.65, algorithm: 'auto', platform: 'desktop' });
    const polyDrawing = fitPolynomialStroke(noisyWideArc, 0.65, 1.0, 'desktop');
    assert.equal(autoDrawing.length, polyDrawing.length);
    assert.equal(autoDrawing[Math.floor(autoDrawing.length / 2)].y, polyDrawing[Math.floor(polyDrawing.length / 2)].y);
  });

  it('preserves tight handwriting loops at high smoothness (hybrid) and curves sparse fast 60Hz segments', () => {
    const tightLoops = [];
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      tightLoops.push({
        x: 40 + t * 52 + Math.cos(t * Math.PI * 6) * 4,
        y: 110 + Math.sin(t * Math.PI * 6) * 11,
        pressure: 0.5,
        speed: 0.7,
        pointerType: 'pen'
      });
    }
    const writingOut = fitHybridGoodNotesStroke(tightLoops, 0.85, 'desktop', 1.0);
    const maxLoopAmplitude = writingOut.reduce((mx, p) => Math.max(mx, Math.abs(p.y - 110)), 0);
    assert.ok(maxLoopAmplitude > 8.5, `Writing filter must preserve tight letter loops even at smoothness=0.85 (got ${maxLoopAmplitude})`);

    const fastSparseArc = [
      { x: 0, y: 120, pressure: 0.5, speed: 3.2, pointerType: 'pen', timeStamp: 0 },
      { x: 24, y: 102, pressure: 0.5, speed: 3.2, pointerType: 'pen', timeStamp: 16 },
      { x: 48, y: 102, pressure: 0.5, speed: 3.2, pointerType: 'pen', timeStamp: 32 },
      { x: 72, y: 120, pressure: 0.5, speed: 3.2, pointerType: 'pen', timeStamp: 48 }
    ];
    const polyFast = fitPolynomialStroke(fastSparseArc, 0.5, 1.0, 'desktop');
    const midY = polyFast[Math.floor(polyFast.length / 2)].y;
    assert.ok(midY < 101.2, `Centripetal Catmull-Rom densification should curve above flat chord y=102 (got ${midY})`);
  });

  it('scales gently at low slider values (post=5%) without warping drawn curves or letters', () => {
    const smoothArc = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      smoothArc.push({
        x: 30 + t * 180,
        y: 160 - Math.sin(t * Math.PI) * 36 + (i % 2 === 0 ? 0.15 : -0.15),
        pressure: 0.5,
        speed: 1.6,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }

    const distToPolyline = (q, poly) => {
      let best = Infinity;
      for (let i = 1; i < poly.length; i++) {
        const a = poly[i - 1];
        const b = poly[i];
        const abx = b.x - a.x;
        const aby = b.y - a.y;
        const lenSq = abx * abx + aby * aby;
        const u = lenSq > 1e-8 ? Math.max(0, Math.min(1, ((q.x - a.x) * abx + (q.y - a.y) * aby) / lenSq)) : 0;
        const px = a.x + abx * u;
        const py = a.y + aby * u;
        const d = Math.hypot(q.x - px, q.y - py);
        if (d < best) best = d;
      }
      return best;
    };

    for (const algorithm of SMOOTHING_ALGORITHMS) {
      const out5 = computePostSmoothedPoints(smoothArc, { smoothness: 0.05, algorithm, platform: 'desktop' });
      let maxDrift = 0;
      for (const q of out5) {
        const d = distToPolyline(q, smoothArc);
        if (d > maxDrift) maxDrift = d;
      }
      assert.ok(maxDrift < 0.25, `algorithm=${algorithm} at post=5% must stay almost 1:1 (maxDrift=${maxDrift}px)`);
    }
  });

  it('preserves small handwritten letter geometry cleanly even at high post=50..100% in hybrid and Gaussian passes', () => {
    const letterE = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const a = -0.3 + t * Math.PI * 1.8;
      letterE.push({
        x: 50 + t * 14 + Math.cos(a) * 5,
        y: 100 - Math.sin(a) * 7 + (i % 2 === 0 ? 0.35 : -0.35),
        pressure: 0.45,
        speed: 0.9,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }
    const ySpan = (arr) => Math.max(...arr.map((p) => p.y)) - Math.min(...arr.map((p) => p.y));
    const rawSpan = ySpan(letterE);

    for (const s of [0.50, 1.00]) {
      const hyb = fitHybridGoodNotesStroke(letterE, s, 'desktop', 1.0);
      const gau = fitNaturalOneNoteStroke(letterE, s, 'desktop', 1.0);
      assert.ok(ySpan(hyb) >= rawSpan * 0.92, `hybrid at post=${s} must preserve small letter span`);
      assert.ok(ySpan(gau) >= rawSpan * 0.88, `gaussian at post=${s} must avoid warping small characters`);
    }
  });
});
