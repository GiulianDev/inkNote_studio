import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SMOOTHING_ALGORITHMS,
  DEFAULT_SMOOTHING_ALGORITHM,
  normalizeSmoothingAlgorithm,
  classifyStrokeIntent,
  fitHybridGoodNotesStroke,
  fitNaturalOneNoteStroke,
  fitPolynomialStroke,
  computePostSmoothedPoints,
  getPostSmoothedStrokePoints
} from './post-smoothing.js';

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

describe('post-smoothing: Automatico (Ibrido), Scrittura, e Disegno (Fluido)', () => {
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

  it('Hybrid (GoodNotes) fits smooth Cubic Beziers on noisy waves while keeping sharp L corners intact', () => {
    const wavy = makeZigzagCurve(24, 2.2);
    const smoothed = fitHybridGoodNotesStroke(wavy, 0.55, 'desktop', 1.0);
    assert.ok(smoothed.length >= wavy.length);
    assert.equal(smoothed[0].x, wavy[0].x);
    assert.equal(smoothed[0].y, wavy[0].y);
    assert.equal(smoothed[smoothed.length - 1].x, wavy[wavy.length - 1].x);
    assert.equal(smoothed[smoothed.length - 1].y, wavy[wavy.length - 1].y);

    // Measure high-frequency second-difference energy reduction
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

    // Sharp 90-degree 'L' corner (8px spacing) must stay close to vertex (100, 180)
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

    // Preserves pressure progression across reparameterized samples
    const mid = fittedL[Math.floor(fittedL.length / 2)];
    assert.ok(Number.isFinite(mid.pressure) && mid.pressure >= 0.4 && mid.pressure <= 0.6);
  });

  it('Natural (OneNote) densifies sparse 60Hz segments and compensates zoom-out captureScale', () => {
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
  });

  it('Fluid Polynomial fits smooth sweeping arch into continuous Chebyshev curve and splits complex letters cleanly', () => {
    // 1. Wide sweeping noisy arch y = 200 - sin(pi*t)*40 +- 2.5px tremor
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

    // 2. Complex zig-zag handwriting wave (4 tight loops) must trigger recursive split rather than collapsing flat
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

  it('classifies writing vs drawing strokes in O(n) and dispatches appropriately in auto mode', () => {
    // 1. Scrittura articolata compatta (lettera/corsivo con inversione direzione) -> 'writing'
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

    // 2. Arco ampio e sinuoso da disegno / diagramma -> 'drawing'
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

    // In modalità 'auto', un arco lungo con lieve tremore viene instradato a 'polynomial'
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
    // Occhielli stretti stile 'e' / 'l' in corsivo anche con smoothness alto = 0.85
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

    // Segmenti radi e veloci (speed > 2.0) su curva: la densificazione Catmull-Rom evita corde piatte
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
