import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findArrowTipTarget,
  findThreeStrokeArrowTarget,
  findImplicationArrowTarget,
  buildImplicationArrowGeometry,
  analyzeSingleStrokeArrow
} from './arrow-recognition.js';

function sampleLine(x0, y0, x1, y1, count = 12) {
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    pts.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t });
  }
  return pts;
}

function sampleVShape(pStart, tip, pEnd, perWing = 4) {
  const w1 = sampleLine(pStart.x, pStart.y, tip.x, tip.y, perWing);
  const w2 = sampleLine(tip.x, tip.y, pEnd.x, pEnd.y, perWing).slice(1);
  return [...w1, ...w2];
}

test('recognizes > arrowhead at the end of a horizontal axis line', () => {
  const axis = { points: sampleLine(100, 300, 320, 300, 20) };
  const arrowTip = sampleVShape(
    { x: 302, y: 288 },
    { x: 321, y: 300 },
    { x: 302, y: 312 }
  );

  const match = findArrowTipTarget(arrowTip, [axis]);
  assert.ok(match, 'Expected horizontal axis arrowhead to match');
  assert.ok(Math.hypot(match.target.end.x - 320, match.target.end.y - 300) < 1);
  assert.ok(match.target.dirX > 0.99);
});

test('recognizes ^ arrowhead at the top of a vertical axis line drawn bottom-to-top', () => {
  const axis = { points: sampleLine(200, 420, 200, 120, 20) };
  const arrowTip = sampleVShape(
    { x: 188, y: 138 },
    { x: 200, y: 119 },
    { x: 212, y: 138 }
  );

  const match = findArrowTipTarget(arrowTip, [axis]);
  assert.ok(match, 'Expected vertical axis arrowhead to match');
  assert.ok(Math.hypot(match.target.end.x - 200, match.target.end.y - 120) < 1);
  assert.ok(match.target.dirY < -0.99);
});

test('rejects "l v" handwriting where "v" is beside "l" rather than on its axis', () => {
  // Lettera "l" verticale alta 55px a x=100
  const letterL = { points: sampleLine(100, 100, 100, 155, 10) };
  // Lettera "v" scritta subito a destra (x=114..134, punta a x=124) — vicina a (100, 155) ma fuori asse!
  const letterV = sampleVShape(
    { x: 114, y: 132 },
    { x: 124, y: 154 },
    { x: 134, y: 132 }
  );

  assert.equal(findArrowTipTarget(letterV, [letterL]), null);

  // Anche con "v" vicinissima lateralmente (punta a soli 11px a destra di "l")
  const closeV = sampleVShape(
    { x: 103, y: 135 },
    { x: 111, y: 155 },
    { x: 121, y: 135 }
  );
  assert.equal(findArrowTipTarget(closeV, [letterL]), null);
});

test('rejects "d v" handwriting where "d" is a curved letter with stem, not a straight line', () => {
  // Lettera "d": anello curvo seguito da asta verticale che termina in basso a (120, 160)
  const letterD = [
    { x: 120, y: 138 },
    { x: 106, y: 136 },
    { x: 96, y: 146 },
    { x: 98, y: 158 },
    { x: 112, y: 160 },
    { x: 120, y: 150 },
    { x: 120, y: 102 },
    { x: 120, y: 122 },
    { x: 120, y: 142 },
    { x: 120, y: 160 }
  ];
  // Lettera "v" subito vicino alla base di "d"
  const letterV = sampleVShape(
    { x: 108, y: 142 },
    { x: 120, y: 160 },
    { x: 132, y: 142 }
  );

  assert.equal(findArrowTipTarget(letterV, [{ points: letterD }]), null);
});

test('detects valid single-stroke continuous arrow and ignores short non-arrow strokes', () => {
  const shaft = sampleLine(100, 200, 220, 200, 12);
  const wing1 = sampleLine(220, 200, 202, 186, 4).slice(1);
  const backToTip = sampleLine(202, 186, 220, 200, 3).slice(1);
  const wing2 = sampleLine(220, 200, 202, 214, 4).slice(1);
  const arrowPts = [...shaft, ...wing1, ...backToTip, ...wing2];

  const single = analyzeSingleStrokeArrow(arrowPts);
  assert.ok(single, 'Expected single-stroke continuous arrow to match');
  assert.ok(Math.hypot(single.rawTip.x - 220, single.rawTip.y - 200) < 10);

  // Short "7" stroke (only one backward wing, no opposite wing)
  const sevenPts = [
    ...sampleLine(100, 100, 150, 100, 8),
    ...sampleLine(150, 100, 120, 145, 8).slice(1)
  ];
  assert.equal(analyzeSingleStrokeArrow(sevenPts), null);
});

test('recognizes "=>" implication symbol (horizontal & compact) and builds crisp parallel geometry', () => {
  // Due linee leggermente imperfette + ">" finale
  const topBar = { points: sampleLine(100, 200, 144, 202, 8) };
  const botBar = { points: sampleLine(140, 214, 102, 213, 8) }; // disegnata anche da destra a sinistra!
  const chevron = sampleVShape(
    { x: 134, y: 194 },
    { x: 152, y: 208 },
    { x: 134, y: 222 }
  );

  const match = findImplicationArrowTarget(chevron, [topBar, botBar]);
  assert.ok(match, 'Expected => implication symbol to match');

  const geom = buildImplicationArrowGeometry(match, { snapAxis: true });
  assert.equal(geom.dirX, 1);
  assert.equal(geom.dirY, 0);
  // Entrambe le barre hanno uguale X iniziale/finale e terminano prima della punta
  assert.ok(Math.abs(geom.barAEndpoints[1].x - geom.barBEndpoints[1].x) < 0.01);
  assert.ok(geom.barAEndpoints[1].x < geom.tip.x);
  assert.ok(Math.abs(geom.barAEndpoints[0].y - geom.barBEndpoints[0].y) >= 7);
});

test('recognizes vertical "⇓" implication symbol drawn downward', () => {
  const leftBar = { points: sampleLine(200, 120, 200, 165, 8) };
  const rightBar = { points: sampleLine(212, 122, 212, 166, 8) };
  const chevron = sampleVShape(
    { x: 194, y: 156 },
    { x: 206, y: 173 },
    { x: 218, y: 156 }
  );

  const match = findImplicationArrowTarget(chevron, [leftBar, rightBar]);
  assert.ok(match, 'Expected vertical implication symbol to match');
  const geom = buildImplicationArrowGeometry(match, { snapAxis: true });
  assert.equal(geom.dirX, 0);
  assert.equal(geom.dirY, 1);
});

test('rejects "= v", "= <", and "11 v" so math expressions do not falsely snap to =>', () => {
  const eqTop = { points: sampleLine(100, 200, 132, 200, 6) };
  const eqBot = { points: sampleLine(100, 212, 132, 212, 6) };

  // "= v" (la v apre verso l'alto, ortogonale a "=")
  const letterV = sampleVShape(
    { x: 142, y: 196 },
    { x: 152, y: 216 },
    { x: 162, y: 196 }
  );
  assert.equal(findImplicationArrowTarget(letterV, [eqTop, eqBot]), null);

  // "= <" (la punta apre in avanti, non indietro su "=")
  const lessThan = sampleVShape(
    { x: 160, y: 194 },
    { x: 144, y: 206 },
    { x: 160, y: 218 }
  );
  assert.equal(findImplicationArrowTarget(lessThan, [eqTop, eqBot]), null);

  // "11 v" (due aste verticali con "v" scritta di fianco a destra)
  const one1 = { points: sampleLine(100, 120, 100, 165, 6) };
  const one2 = { points: sampleLine(112, 120, 112, 165, 6) };
  const sideV = sampleVShape(
    { x: 124, y: 145 },
    { x: 134, y: 165 },
    { x: 144, y: 145 }
  );
  assert.equal(findImplicationArrowTarget(sideV, [one1, one2]), null);
});

test('recognizes curved 2-stroke arrow tail, preserves/smooths curve, and aligns tip with exit tangent', () => {
  // Arco da (100, 100) che scende e curva verso destra finendo orizzontalmente a (220, 220)
  const curvedShaft = [];
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const angle = Math.PI - t * (Math.PI * 0.5); // π -> π/2: tangente finale verso +X
    const jitter = (i > 0 && i < 20) ? Math.sin(i * 1.9) * 2.5 : 0;
    curvedShaft.push({
      x: 220 + Math.cos(angle) * 120,
      y: 100 + Math.sin(angle) * 120 + jitter
    });
  }
  // Punta '>' orientata orizzontalmente verso destra alla fine della curva (220, 220)
  const tipPts = sampleVShape(
    { x: 204, y: 208 },
    { x: 221, y: 220 },
    { x: 204, y: 232 }
  );

  const match = findArrowTipTarget(tipPts, [{ points: curvedShaft }]);
  assert.ok(match, 'Expected curved 2-stroke arrow to match');
  assert.equal(match.shaftIndex, 0);
  assert.equal(match.isStraight, false);
  assert.ok(Array.isArray(match.target.smoothedPoints) && match.target.smoothedPoints.length >= 10);
  // La tangente finale deve puntare quasi orizzontalmente (+X), NON lungo la corda a 45°!
  assert.ok(match.target.dirX > 0.88, `Expected horizontal exit tangent, got dirX=${match.target.dirX}`);
  assert.ok(Math.abs(match.target.dirY) < 0.45);
});

test('recognizes straight-enough 2-stroke shaft with isStraight=true so tail can be straightened', () => {
  const wobblyLine = sampleLine(100, 200, 260, 200, 18).map((p, idx) => ({
    x: p.x,
    y: p.y + (idx > 0 && idx < 18 ? Math.sin(idx * 1.3) * 2.5 : 0)
  }));
  const tipPts = sampleVShape({ x: 244, y: 188 }, { x: 260, y: 200 }, { x: 244, y: 212 });
  const match = findArrowTipTarget(tipPts, [{ points: wobblyLine }]);
  assert.ok(match);
  assert.equal(match.shaftIndex, 0);
  assert.equal(match.isStraight, true);
});

test('detects curved 1-stroke arrow, smooths curved shaft, and sets exit tangent', () => {
  const curved = [];
  for (let i = 0; i <= 18; i++) {
    const t = i / 18;
    const angle = Math.PI - t * (Math.PI * 0.5);
    curved.push({
      x: 200 + Math.cos(angle) * 100,
      y: 100 + Math.sin(angle) * 100
    });
  }
  const wing1 = sampleLine(200, 200, 184, 188, 4).slice(1);
  const back = sampleLine(184, 188, 200, 200, 3).slice(1);
  const wing2 = sampleLine(200, 200, 184, 212, 4).slice(1);

  const res = analyzeSingleStrokeArrow([...curved, ...wing1, ...back, ...wing2]);
  assert.ok(res, 'Expected curved 1-stroke arrow to match');
  assert.equal(res.isStraight, false);
  assert.ok(Array.isArray(res.smoothedShaft) && res.smoothedShaft.length >= 10);
  assert.ok(res.dirX > 0.88, `Expected horizontal exit dirX, got ${res.dirX}`);
});

test('recognizes compact and fast 3-point "=>" implication arrows', () => {
  // "=" compatto (barre da 15px distanti 4px) + ">" veloce con soli 3 punti
  const topBar = sampleLine(100, 200, 115, 200, 4);
  const botBar = sampleLine(100, 204, 116, 204, 4);
  const fastChevron3pt = [
    { x: 112, y: 195 },
    { x: 122, y: 202 },
    { x: 112, y: 209 }
  ];

  const match = findImplicationArrowTarget(fastChevron3pt, [{ points: topBar }, { points: botBar }]);
  assert.ok(match, 'Expected compact 3-pt => implication symbol to match');
  const geom = buildImplicationArrowGeometry(match, { snapAxis: true });
  assert.equal(geom.dirX, 1);
  assert.equal(geom.dirY, 0);
});

test('handles 120/240Hz sub-pixel backward jitter near tip in 1-stroke arrow without premature break', () => {
  const shaft = sampleLine(100, 200, 250, 200, 38);
  // Simula micro-tremolio Apple Pencil attorno al 95% dell'asta (piccolo passo all'indietro di 0.8px prima della vera punta a x=252)
  shaft.splice(35, 0, { x: shaft[34].x - 0.8, y: 200.4 });
  shaft.push({ x: 252, y: 200 });

  const wing1 = sampleLine(252, 200, 234, 186, 4).slice(1);
  const back = sampleLine(234, 186, 252, 200, 3).slice(1);
  const wing2 = sampleLine(252, 200, 234, 214, 4).slice(1);

  const single = analyzeSingleStrokeArrow([...shaft, ...wing1, ...back, ...wing2]);
  assert.ok(single, 'Expected 1-stroke arrow with 120Hz sub-pixel tip jitter to match');
  assert.ok(Math.abs(single.rawTip.x - 252) <= 2, `Expected tip near x=252, got x=${single.rawTip.x}`);
});

test('recognizes 3-stroke arrow (shaft + wing1 + wing2) on straight and curved shafts', () => {
  const shaft = { points: sampleLine(100, 200, 260, 200, 14) };
  const wing1 = { points: sampleLine(260, 200, 240, 184, 5) };
  const wing2 = sampleLine(242, 215, 259, 201, 5); // disegnata anche dall'esterno verso la punta

  const match = findThreeStrokeArrowTarget(wing2, [shaft, wing1]);
  assert.ok(match, 'Expected 3-stroke straight arrow to match');
  assert.equal(match.shaftIndex, 0);
  assert.equal(match.wing1Index, 1);
  assert.equal(match.isStraight, true);
  assert.ok(match.target.dirX > 0.99);

  // Anche con asta curva
  const curved = [];
  for (let i = 0; i <= 18; i++) {
    const a = Math.PI - (i / 18) * (Math.PI * 0.5);
    curved.push({ x: 220 + Math.cos(a) * 100, y: 120 + Math.sin(a) * 100 });
  }
  const cWing1 = { points: sampleLine(220, 220, 204, 206, 5) };
  const cWing2 = sampleLine(221, 221, 203, 234, 5);
  const cMatch = findThreeStrokeArrowTarget(cWing2, [{ points: curved }, cWing1]);
  assert.ok(cMatch, 'Expected 3-stroke curved arrow to match');
  assert.equal(cMatch.isStraight, false);
  assert.ok(cMatch.target.dirX > 0.85);
});

test('recognizes compact/fast arrows and U-curved 1-stroke arrows', () => {
  // Freccia compatta 2-tratti (asta 34px, punta 3 punti veloce leggermente inclinata)
  const shortShaft = { points: sampleLine(100, 200, 134, 200, 8) };
  const angledChevron = [
    { x: 122, y: 192 },
    { x: 136, y: 199 },
    { x: 123, y: 210 }
  ];
  const match2 = findArrowTipTarget(angledChevron, [shortShaft]);
  assert.ok(match2, 'Expected compact angled 2-stroke arrow to match');

  // Arco a U quasi semicircolare in 1 tratto (punta finale ha maxDist vicino al vertice alto o laterale)
  const uArc = [];
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const angle = Math.PI * (1 - t); // da sinistra (100, 200) scende a (160, 260) e risale a (220, 200)
    uArc.push({ x: 160 + Math.cos(angle) * 60, y: 200 + Math.sin(angle) * 60 });
  }
  const wing1 = sampleLine(220, 200, 210, 214, 3).slice(1);
  const back = sampleLine(210, 214, 220, 200, 3).slice(1);
  const wing2 = sampleLine(220, 200, 230, 214, 3).slice(1);
  const resU = analyzeSingleStrokeArrow([...uArc, ...wing1, ...back, ...wing2]);
  assert.ok(resU, 'Expected U-curved 1-stroke arrow to match via turn fallback');
  assert.equal(resU.isStraight, false);
  assert.ok(resU.dirY < -0.7, `Expected upward exit tangent, got dirY=${resU.dirY}`);
});

test('aligns 2-stroke and 3-stroke arrowheads with rendered _postSmoothCache curve instead of raw jittered points', () => {
  const rawShaft = [];
  const smoothedVisible = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const angle = Math.PI - t * (Math.PI * 0.5);
    const jitter = (i > 0 && i < 16) ? (i % 2 === 0 ? 2.5 : -2.5) : 0;
    rawShaft.push({
      x: 240 + Math.cos(angle) * 100,
      y: 100 + Math.sin(angle) * 100 + jitter,
      pressure: 0.5
    });
  }
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const angle = Math.PI - t * (Math.PI * 0.5);
    smoothedVisible.push({
      x: 240 + Math.cos(angle) * 100,
      y: 100 + Math.sin(angle) * 100,
      pressure: 0.5
    });
  }

  const shaftStroke = {
    points: rawShaft,
    smoothing: 0.7,
    _postSmoothCache: {
      key: `${rawShaft.length}|70|polynomial|desktop|100`,
      points: smoothedVisible
    }
  };

  const tipPts = sampleVShape(
    { x: 224, y: 188 },
    { x: 240, y: 200 },
    { x: 224, y: 212 }
  );
  const match2 = findArrowTipTarget(tipPts, [shaftStroke]);
  assert.ok(match2, 'Expected 2-stroke match against _postSmoothCache curve');
  assert.equal(match2.isStraight, false);
  assert.ok(match2.target.dirX > 0.90, `Expected horizontal tangent from _postSmoothCache, got dirX=${match2.target.dirX}`);
  assert.equal(match2.target.smoothedPoints.length, smoothedVisible.length);
  assert.equal(match2.target.smoothedPoints[12].y, smoothedVisible[12].y);

  // Stessa verifica per 3 tratti con wing1
  const wing1 = { points: sampleLine(240, 200, 224, 186, 4) };
  const wing2 = sampleLine(240, 200, 224, 214, 4);
  const match3 = findThreeStrokeArrowTarget(wing2, [shaftStroke, wing1]);
  assert.ok(match3, 'Expected 3-stroke match against _postSmoothCache curve');
  assert.ok(match3.target.dirX > 0.90);

  // Se la lunghezza grezza non combacia con la cache (_postSmoothCache stantia), deve fare fallback su points grezzi
  shaftStroke._postSmoothCache.key = '99|70|polynomial|desktop|100';
  const matchFallback = findArrowTipTarget(tipPts, [shaftStroke]);
  assert.ok(matchFallback, 'Expected fallback match against raw shaft when cache key is stale');
  assert.notEqual(matchFallback.target.smoothedPoints.length, smoothedVisible.length);
});
