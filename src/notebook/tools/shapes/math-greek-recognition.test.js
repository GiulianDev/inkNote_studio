import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recognizeMathSymbolSingleStroke,
  recognizeGreekSingleStroke,
  recognizeGreekMultiStroke
} from './math-greek-recognition.js';

function sampleLine(x0, y0, x1, y1, steps = 12) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t });
  }
  return out;
}

function samplePolyline(verts, stepsPerSeg = 8) {
  const out = [];
  for (let i = 0; i < verts.length - 1; i++) {
    const seg = sampleLine(verts[i].x, verts[i].y, verts[i + 1].x, verts[i + 1].y, stepsPerSeg);
    if (i > 0) seg.shift();
    out.push(...seg);
  }
  return out;
}

function addJitter(pts, amp = 1.2) {
  return pts.map((p, idx) => ({
    x: p.x + Math.sin(idx * 1.7) * amp,
    y: p.y + Math.cos(idx * 2.3) * amp
  }));
}

function cubicPts(p0, p1, p2, p3, count = 16) {
  const out = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const mt = 1 - t;
    out.push({
      x: mt ** 3 * p0.x + 3 * mt ** 2 * t * p1.x + 3 * mt * t ** 2 * p2.x + t ** 3 * p3.x,
      y: mt ** 3 * p0.y + 3 * mt ** 2 * t * p1.y + 3 * mt * t ** 2 * p2.y + t ** 3 * p3.y
    });
  }
  return out;
}

test('recognizeMathSymbolSingleStroke detects round brackets ( and )', () => {
  const leftParen = [];
  for (let i = 0; i <= 30; i++) {
    const t = i / 30;
    leftParen.push({ x: 140 - Math.sin(Math.PI * t) * 28, y: 100 + t * 90 });
  }
  const resL = recognizeMathSymbolSingleStroke(addJitter(leftParen, 1.0));
  assert.equal(resL?.symbol, '(');

  const rightParen = [];
  for (let i = 0; i <= 30; i++) {
    const t = i / 30;
    rightParen.push({ x: 200 + Math.sin(Math.PI * t) * 28, y: 100 + t * 90 });
  }
  const resR = recognizeMathSymbolSingleStroke(addJitter(rightParen, 1.0));
  assert.equal(resR?.symbol, ')');
});

test('recognizeMathSymbolSingleStroke detects square brackets [ and ]', () => {
  const leftSq = samplePolyline([
    { x: 140, y: 100 },
    { x: 112, y: 100 },
    { x: 112, y: 190 },
    { x: 140, y: 190 }
  ], 10);
  const resL = recognizeMathSymbolSingleStroke(addJitter(leftSq, 1.0));
  assert.equal(resL?.symbol, '[');

  const rightSq = samplePolyline([
    { x: 200, y: 100 },
    { x: 228, y: 100 },
    { x: 228, y: 190 },
    { x: 200, y: 190 }
  ], 10);
  const resR = recognizeMathSymbolSingleStroke(addJitter(rightSq, 1.0));
  assert.equal(resR?.symbol, ']');
});

test('recognizeMathSymbolSingleStroke detects curly braces { and }', () => {
  const leftCurly = [
    ...cubicPts({ x: 150, y: 100 }, { x: 126, y: 102 }, { x: 132, y: 146 }, { x: 110, y: 155 }, 16),
    ...cubicPts({ x: 110, y: 155 }, { x: 132, y: 164 }, { x: 126, y: 208 }, { x: 150, y: 210 }, 16).slice(1)
  ];
  const resL = recognizeMathSymbolSingleStroke(addJitter(leftCurly, 0.8));
  assert.equal(resL?.symbol, '{');

  const rightCurly = [
    ...cubicPts({ x: 210, y: 100 }, { x: 234, y: 102 }, { x: 228, y: 146 }, { x: 250, y: 155 }, 16),
    ...cubicPts({ x: 250, y: 155 }, { x: 228, y: 164 }, { x: 234, y: 208 }, { x: 210, y: 210 }, 16).slice(1)
  ];
  const resR = recognizeMathSymbolSingleStroke(addJitter(rightCurly, 0.8));
  assert.equal(resR?.symbol, '}');
});

test('recognizeMathSymbolSingleStroke detects summation ∑', () => {
  const sumPts = samplePolyline([
    { x: 180, y: 100 },
    { x: 120, y: 100 },
    { x: 154, y: 140 },
    { x: 120, y: 180 },
    { x: 180, y: 180 }
  ], 10);
  const res = recognizeMathSymbolSingleStroke(addJitter(sumPts, 1.2));
  assert.equal(res?.symbol, '∑');
});

test('recognizeMathSymbolSingleStroke rejects Z and straight lines', () => {
  const zPts = samplePolyline([
    { x: 100, y: 100 },
    { x: 160, y: 100 },
    { x: 100, y: 160 },
    { x: 160, y: 160 }
  ], 10);
  assert.equal(recognizeMathSymbolSingleStroke(zPts), null);

  const vert = sampleLine(150, 100, 150, 220, 20);
  assert.equal(recognizeMathSymbolSingleStroke(vert), null);
});

test('recognizeGreekSingleStroke detects α, β, γ, Δ, Ω, ω, ε, σ', () => {
  const ox = 100, oy = 100, S = 70;
  const scale = (pts) => pts.map(p => ({ x: ox + p.x * S, y: oy + p.y * S }));

  const alpha = scale([
    ...cubicPts({ x: 0.94, y: 0.16 }, { x: 0.72, y: 0.55 }, { x: 0.46, y: 0.98 }, { x: 0.18, y: 0.96 }, 14),
    ...cubicPts({ x: 0.18, y: 0.96 }, { x: -0.02, y: 0.92 }, { x: -0.02, y: 0.12 }, { x: 0.24, y: 0.04 }, 14).slice(1),
    ...cubicPts({ x: 0.24, y: 0.04 }, { x: 0.52, y: -0.04 }, { x: 0.72, y: 0.88 }, { x: 0.96, y: 0.94 }, 14).slice(1)
  ]);
  assert.equal(recognizeGreekSingleStroke(addJitter(alpha, 1.0))?.symbol, 'α');

  const beta = [
    ...sampleLine(110, 195, 118, 120, 10),
    ...cubicPts({ x: 118, y: 120 }, { x: 122, y: 100 }, { x: 162, y: 100 }, { x: 158, y: 124 }, 12).slice(1),
    ...cubicPts({ x: 158, y: 124 }, { x: 154, y: 140 }, { x: 128, y: 143 }, { x: 126, y: 144 }, 8).slice(1),
    ...cubicPts({ x: 126, y: 144 }, { x: 168, y: 146 }, { x: 168, y: 186 }, { x: 116, y: 178 }, 14).slice(1)
  ];
  assert.equal(recognizeGreekSingleStroke(addJitter(beta, 1.0))?.symbol, 'β');

  const gamma = scale([
    ...cubicPts({ x: 0.04, y: 0.14 }, { x: 0.26, y: -0.04 }, { x: 0.58, y: 0.56 }, { x: 0.48, y: 0.96 }, 14),
    ...cubicPts({ x: 0.48, y: 0.96 }, { x: 0.40, y: 1.04 }, { x: 0.36, y: 0.66 }, { x: 0.96, y: 0.04 }, 16).slice(1)
  ]);
  assert.equal(recognizeGreekSingleStroke(addJitter(gamma, 1.0))?.symbol, 'γ');

  const upperDelta = samplePolyline([
    { x: 150, y: 100 },
    { x: 185, y: 160 },
    { x: 115, y: 160 },
    { x: 150, y: 100 }
  ], 10);
  assert.equal(recognizeGreekSingleStroke(addJitter(upperDelta, 1.0))?.symbol, 'Δ');

  const omegaUpperPts = [];
  omegaUpperPts.push(...sampleLine(100, 175, 122, 175, 6));
  for (let i = 0; i <= 24; i++) {
    const a = Math.PI * 0.74 + (Math.PI * 2.26 - Math.PI * 0.74) * (i / 24);
    omegaUpperPts.push({ x: 138 + Math.cos(a) * 32, y: 138 + Math.sin(a) * 34 });
  }
  omegaUpperPts.push(...sampleLine(154, 175, 176, 175, 6));
  assert.equal(recognizeGreekSingleStroke(addJitter(omegaUpperPts, 0.9))?.symbol, 'Ω');

  const omegaLowerPts = [
    ...cubicPts({ x: 108, y: 112 }, { x: 96, y: 152 }, { x: 120, y: 175 }, { x: 138, y: 138 }, 16),
    ...cubicPts({ x: 138, y: 138 }, { x: 152, y: 175 }, { x: 180, y: 154 }, { x: 166, y: 112 }, 16).slice(1)
  ];
  assert.equal(recognizeGreekSingleStroke(addJitter(omegaLowerPts, 0.9))?.symbol, 'ω');

  const epsilonPts = [
    ...cubicPts({ x: 155, y: 105 }, { x: 115, y: 98 }, { x: 100, y: 130 }, { x: 138, y: 135 }, 14),
    ...cubicPts({ x: 138, y: 135 }, { x: 98, y: 142 }, { x: 110, y: 174 }, { x: 158, y: 165 }, 14).slice(1)
  ];
  assert.equal(recognizeGreekSingleStroke(addJitter(epsilonPts, 0.9))?.symbol, 'ε');

  const sigmaPts = [];
  for (let i = 0; i <= 28; i++) {
    const a = -0.35 + (-Math.PI * 2 + 0.6) * (i / 28);
    sigmaPts.push({ x: 130 + Math.cos(a) * 24, y: 140 + Math.sin(a) * 24 });
  }
  sigmaPts.push(...sampleLine(142, 118, 172, 118, 8));
  assert.equal(recognizeGreekSingleStroke(addJitter(sigmaPts, 0.8))?.symbol, 'σ');
});

test('recognizeGreekMultiStroke detects 2-stroke θ, φ, ψ, λ and 3-stroke π', () => {
  const oval = [];
  for (let i = 0; i <= 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    oval.push({ x: 200 + Math.cos(a) * 22, y: 200 + Math.sin(a) * 28 });
  }

  // θ = oval + horizontal bar
  const thetaBar = sampleLine(176, 200, 224, 200, 10);
  const resTheta = recognizeGreekMultiStroke(thetaBar, [{ points: oval }]);
  assert.equal(resTheta?.symbol, 'θ');
  assert.equal(resTheta?.updates?.length, 1);

  // φ = oval + vertical slash
  const phiBar = sampleLine(200, 160, 200, 240, 10);
  const resPhi = recognizeGreekMultiStroke(phiBar, [{ points: oval }]);
  assert.equal(resPhi?.symbol, 'φ');
  assert.equal(resPhi?.updates?.length, 1);

  // ψ = U cup + vertical stem
  const uCup = cubicPts({ x: 280, y: 180 }, { x: 282, y: 230 }, { x: 328, y: 230 }, { x: 330, y: 180 }, 20);
  const psiStem = sampleLine(305, 165, 305, 248, 12);
  const resPsi = recognizeGreekMultiStroke(psiStem, [{ points: uCup }]);
  assert.equal(resPsi?.symbol, 'ψ');

  // π = 2 legs + roof bar
  const leg1 = sampleLine(410, 190, 410, 245, 10);
  const leg2 = sampleLine(445, 190, 445, 245, 10);
  const roof = sampleLine(400, 190, 456, 190, 12);
  const resPi = recognizeGreekMultiStroke(roof, [{ points: leg1 }, { points: leg2 }]);
  assert.equal(resPi?.symbol, 'π');
  assert.equal(resPi?.updates?.length, 2);

  // λ = diagonal `\` + leg `/` from middle down-left
  const mainDiag = sampleLine(510, 170, 550, 235, 12);
  const legSlash = sampleLine(528, 200, 505, 235, 10);
  const resLambda = recognizeGreekMultiStroke(legSlash, [{ points: mainDiag }]);
  assert.equal(resLambda?.symbol, 'λ');

  // X crossing should NOT match λ
  const fullCross = sampleLine(550, 170, 505, 235, 12);
  assert.equal(recognizeGreekMultiStroke(fullCross, [{ points: mainDiag }]), null);
});

test('recognizeGreekSingleStroke rejects plain circle and straight lines', () => {
  const circle = [];
  for (let i = 0; i <= 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    circle.push({ x: 200 + Math.cos(a) * 30, y: 200 + Math.sin(a) * 30 });
  }
  assert.equal(recognizeGreekSingleStroke(circle), null);
  assert.equal(recognizeGreekSingleStroke(sampleLine(100, 100, 180, 100, 15)), null);
});

test('curly braces render with sleek Word/LaTeX proportions and vertical stems, parens stay subtly curved', () => {
  // Hand-drawn brace rather wide (w=46, h=110)
  const wideCurly = [
    ...cubicPts({ x: 156, y: 100 }, { x: 128, y: 102 }, { x: 132, y: 146 }, { x: 110, y: 155 }, 16),
    ...cubicPts({ x: 110, y: 155 }, { x: 132, y: 164 }, { x: 128, y: 208 }, { x: 156, y: 210 }, 16).slice(1)
  ];
  const braceRes = recognizeMathSymbolSingleStroke(wideCurly);
  assert.equal(braceRes?.symbol, '{');
  const xs = braceRes.points.map(p => p.x);
  const ys = braceRes.points.map(p => p.y);
  const bw = Math.max(...xs) - Math.min(...xs);
  const bh = Math.max(...ys) - Math.min(...ys);
  // Larghezza proporzionata stile LaTeX (~<= 0.28 * altezza) e cima ancorata esattamente a minY (100)
  assert.ok(bw <= bh * 0.28, `Expected sleek brace width <= 0.28*h, got ${bw / bh}`);
  assert.ok(Math.abs(Math.min(...ys) - 100) < 0.5);
  // Verifica che esista la cuspide centrale ben distinta verso sinistra
  const minX = Math.min(...xs);
  const cuspPts = braceRes.points.filter(p => Math.abs(p.x - minX) < 1.0);
  assert.ok(cuspPts.length >= 1 && Math.abs(cuspPts[0].y - 155) < 2);

  // Hand-drawn paren rather wide (w=34, h=100) -> output paren is much more slender & gentle
  const wideParen = [];
  for (let i = 0; i <= 30; i++) {
    const t = i / 30;
    wideParen.push({ x: 140 - Math.sin(Math.PI * t) * 34, y: 100 + t * 100 });
  }
  const parenRes = recognizeMathSymbolSingleStroke(wideParen);
  assert.equal(parenRes?.symbol, '(');
  const pXs = parenRes.points.map(p => p.x);
  const pw = Math.max(...pXs) - Math.min(...pXs);
  assert.ok(pw <= 18.5, `Expected restrained paren width <= 18.5px, got ${pw}`);
});

test('recognizeGreekSingleStroke supports alternate stroke orders/directions (α, β, θ, φ, μ, π, λ)', () => {
  // α variante alto-sinistra / pancia antioraria + gamba destra
  const alphaAlt = [
    ...cubicPts({ x: 140, y: 106 }, { x: 103, y: 103 }, { x: 98, y: 162 }, { x: 124, y: 168 }, 14),
    ...cubicPts({ x: 124, y: 168 }, { x: 146, y: 168 }, { x: 160, y: 126 }, { x: 162, y: 108 }, 12).slice(1),
    ...cubicPts({ x: 162, y: 108 }, { x: 160, y: 140 }, { x: 162, y: 162 }, { x: 168, y: 167 }, 10).slice(1)
  ];
  assert.equal(recognizeGreekSingleStroke(addJitter(alphaAlt, 0.8))?.symbol, 'α');

  // β variante disegnata dall'alto al basso sullo stelo, poi risale e fa le due gobbe
  const betaTopDown = [
    ...sampleLine(112, 104, 105, 195, 10),
    ...sampleLine(105, 195, 118, 120, 8).slice(1),
    ...cubicPts({ x: 118, y: 120 }, { x: 122, y: 100 }, { x: 162, y: 100 }, { x: 158, y: 124 }, 12).slice(1),
    ...cubicPts({ x: 158, y: 124 }, { x: 154, y: 140 }, { x: 128, y: 143 }, { x: 126, y: 144 }, 8).slice(1),
    ...cubicPts({ x: 126, y: 144 }, { x: 168, y: 146 }, { x: 168, y: 186 }, { x: 116, y: 178 }, 14).slice(1)
  ];
  assert.equal(recognizeGreekSingleStroke(addJitter(betaTopDown, 0.8))?.symbol, 'β');

  // θ a 1 tratto con ovale partito dall'alto (-π/2) e chiuso fino alla barra centrale
  const thetaTop = [];
  for (let i = 0; i <= 32; i++) {
    const a = -Math.PI * 0.5 + (i / 32) * Math.PI * 2;
    thetaTop.push({ x: 200 + Math.cos(a) * 24, y: 200 + Math.sin(a) * 30 });
  }
  thetaTop.push(...sampleLine(200, 170, 176, 200, 5).slice(1));
  thetaTop.push(...sampleLine(176, 200, 224, 200, 8).slice(1));
  assert.equal(recognizeGreekSingleStroke(addJitter(thetaTop, 0.8))?.symbol, 'θ');

  // φ a 1 tratto partendo dall'ovale e finendo con la barra verticale
  const phiOvalFirst = [];
  for (let i = 0; i <= 32; i++) {
    const a = -Math.PI * 0.5 + (i / 32) * Math.PI * 2;
    phiOvalFirst.push({ x: 200 + Math.cos(a) * 28, y: 200 + Math.sin(a) * 18 });
  }
  phiOvalFirst.push(...sampleLine(200, 182, 200, 165, 4).slice(1));
  phiOvalFirst.push(...sampleLine(200, 165, 200, 238, 12).slice(1));
  assert.equal(recognizeGreekSingleStroke(addJitter(phiOvalFirst, 0.8))?.symbol, 'φ');

  // μ disegnato partendo dall'alto dello stelo sinistro
  const muTopDown = [
    ...sampleLine(110, 108, 106, 170, 10),
    ...sampleLine(106, 170, 114, 112, 8).slice(1),
    ...cubicPts({ x: 114, y: 112 }, { x: 112, y: 158 }, { x: 140, y: 162 }, { x: 154, y: 110 }, 16).slice(1),
    ...cubicPts({ x: 154, y: 110 }, { x: 150, y: 148 }, { x: 156, y: 158 }, { x: 170, y: 150 }, 10).slice(1)
  ];
  assert.equal(recognizeGreekSingleStroke(addJitter(muTopDown, 0.8))?.symbol, 'μ');

  // λ a 1 tratto partendo dalla gamba in basso a sinistra
  const lambdaFromLeft = samplePolyline([
    { x: 106, y: 168 },
    { x: 135, y: 134 },
    { x: 116, y: 102 },
    { x: 136, y: 134 },
    { x: 164, y: 168 }
  ], 8);
  assert.equal(recognizeGreekSingleStroke(addJitter(lambdaFromLeft, 0.8))?.symbol, 'λ');
});

test('recognizeGreekMultiStroke is order-independent for θ, φ, ψ, π, λ', () => {
  const oval = [];
  for (let i = 0; i <= 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    oval.push({ x: 200 + Math.cos(a) * 22, y: 200 + Math.sin(a) * 28 });
  }

  // θ: barra orizzontale PRIMA, ovale DOPO
  const thetaBarFirst = { points: sampleLine(176, 200, 224, 200, 10) };
  assert.equal(recognizeGreekMultiStroke(oval, [thetaBarFirst])?.symbol, 'θ');

  // φ: barra verticale PRIMA, ovale DOPO
  const phiBarFirst = { points: sampleLine(200, 160, 200, 240, 10) };
  assert.equal(recognizeGreekMultiStroke(oval, [phiBarFirst])?.symbol, 'φ');

  // ψ: asta verticale PRIMA, coppa U DOPO
  const psiStemFirst = { points: sampleLine(305, 165, 305, 248, 12) };
  const uCup = cubicPts({ x: 280, y: 180 }, { x: 282, y: 230 }, { x: 328, y: 230 }, { x: 330, y: 180 }, 20);
  assert.equal(recognizeGreekMultiStroke(uCup, [psiStemFirst])?.symbol, 'ψ');

  // π: tetto PRIMA, gamba1, poi gamba2 per ultima
  const roof = { points: sampleLine(400, 190, 456, 190, 12) };
  const leg1 = { points: sampleLine(410, 190, 410, 245, 10) };
  const leg2 = sampleLine(445, 190, 445, 245, 10);
  assert.equal(recognizeGreekMultiStroke(leg2, [roof, leg1])?.symbol, 'π');

  // λ: gamba `/` PRIMA, diagonale `\` DOPO
  const legSlashFirst = { points: sampleLine(528, 200, 505, 235, 10) };
  const mainDiagSecond = sampleLine(510, 170, 550, 235, 12);
  assert.equal(recognizeGreekMultiStroke(mainDiagSecond, [legSlashFirst])?.symbol, 'λ');

  // "X" resta rifiutata anche in ordine inverso
  const crossTopLeftToBotRight = sampleLine(505, 170, 550, 235, 12);
  const crossTopRightToBotLeft = { points: sampleLine(550, 170, 505, 235, 12) };
  assert.equal(recognizeGreekMultiStroke(crossTopLeftToBotRight, [crossTopRightToBotLeft]), null);
});

test('recognizeGreekSingleStroke rejects common Latin letters, digits, and cursive scribbles', () => {
  const ox = 120, oy = 120;
  const box = (pts, w = 52, h = 68) => pts.map(p => ({ x: ox + p.x * w, y: oy + p.y * h }));

  const cases = {
    latin_a: box([
      ...cubicPts({ x: 0.78, y: 0.24 }, { x: 0.14, y: 0.04 }, { x: 0.02, y: 0.94 }, { x: 0.72, y: 0.86 }, 16),
      ...samplePolyline([{ x: 0.80, y: 0.14 }, { x: 0.82, y: 0.92 }, { x: 0.96, y: 0.96 }], 5)
    ]),
    latin_b: box([
      ...sampleLine(0.10, 0.04, 0.10, 0.96, 10),
      ...cubicPts({ x: 0.10, y: 0.56 }, { x: 0.94, y: 0.36 }, { x: 0.96, y: 0.98 }, { x: 0.10, y: 0.94 }, 16).slice(1)
    ]),
    latin_d: box([
      ...cubicPts({ x: 0.80, y: 0.52 }, { x: 0.10, y: 0.36 }, { x: 0.04, y: 0.98 }, { x: 0.78, y: 0.92 }, 14),
      ...samplePolyline([{ x: 0.82, y: 0.92 }, { x: 0.82, y: 0.04 }, { x: 0.84, y: 0.96 }], 6).slice(1)
    ]),
    latin_e: box([
      ...sampleLine(0.12, 0.48, 0.90, 0.44, 8),
      ...cubicPts({ x: 0.90, y: 0.44 }, { x: 0.78, y: -0.02 }, { x: -0.02, y: 0.14 }, { x: 0.14, y: 0.84 }, 16).slice(1),
      ...cubicPts({ x: 0.14, y: 0.84 }, { x: 0.36, y: 1.02 }, { x: 0.74, y: 0.96 }, { x: 0.94, y: 0.82 }, 10).slice(1)
    ], 54, 54),
    latin_g: (() => {
      const pts = [];
      for (let i = 0; i <= 20; i++) {
        const a = (i / 20) * Math.PI * 2;
        pts.push({ x: 0.46 + Math.cos(a) * 0.38, y: 0.26 + Math.sin(a) * 0.24 });
      }
      pts.push(...cubicPts({ x: 0.84, y: 0.24 }, { x: 0.86, y: 0.88 }, { x: 0.58, y: 1.02 }, { x: 0.16, y: 0.86 }, 14).slice(1));
      return box(pts, 48, 76);
    })(),
    latin_h: box([
      ...samplePolyline([{ x: 0.12, y: 0.04 }, { x: 0.12, y: 0.96 }, { x: 0.12, y: 0.52 }], 6),
      ...cubicPts({ x: 0.12, y: 0.52 }, { x: 0.34, y: 0.34 }, { x: 0.84, y: 0.38 }, { x: 0.88, y: 0.96 }, 16).slice(1)
    ]),
    latin_m: box([
      ...sampleLine(0.06, 0.96, 0.08, 0.06, 8),
      ...cubicPts({ x: 0.08, y: 0.18 }, { x: 0.22, y: -0.02 }, { x: 0.48, y: 0.04 }, { x: 0.50, y: 0.96 }, 12).slice(1),
      ...cubicPts({ x: 0.50, y: 0.24 }, { x: 0.66, y: -0.02 }, { x: 0.92, y: 0.06 }, { x: 0.94, y: 0.96 }, 12).slice(1)
    ], 68, 48),
    latin_n: box([
      ...sampleLine(0.08, 0.96, 0.12, 0.06, 8),
      ...cubicPts({ x: 0.12, y: 0.28 }, { x: 0.34, y: -0.04 }, { x: 0.86, y: 0.02 }, { x: 0.90, y: 0.96 }, 16).slice(1)
    ], 50, 50),
    latin_s: box([
      ...cubicPts({ x: 0.86, y: 0.14 }, { x: 0.22, y: -0.02 }, { x: 0.04, y: 0.38 }, { x: 0.52, y: 0.50 }, 14),
      ...cubicPts({ x: 0.52, y: 0.50 }, { x: 0.96, y: 0.62 }, { x: 0.82, y: 1.02 }, { x: 0.10, y: 0.86 }, 14).slice(1)
    ], 44, 64),
    latin_u: box([
      ...cubicPts({ x: 0.08, y: 0.06 }, { x: 0.08, y: 0.98 }, { x: 0.72, y: 0.98 }, { x: 0.82, y: 0.08 }, 16),
      ...samplePolyline([{ x: 0.82, y: 0.08 }, { x: 0.84, y: 0.94 }, { x: 0.96, y: 0.94 }], 5).slice(1)
    ], 54, 52),
    latin_w: box(samplePolyline([
      { x: 0.04, y: 0.06 },
      { x: 0.26, y: 0.96 },
      { x: 0.50, y: 0.24 },
      { x: 0.74, y: 0.96 },
      { x: 0.96, y: 0.06 }
    ], 8), 72, 48),
    latin_y: box([
      ...cubicPts({ x: 0.10, y: 0.08 }, { x: 0.14, y: 0.62 }, { x: 0.66, y: 0.62 }, { x: 0.82, y: 0.08 }, 14),
      ...cubicPts({ x: 0.82, y: 0.08 }, { x: 0.82, y: 0.72 }, { x: 0.68, y: 1.02 }, { x: 0.18, y: 0.90 }, 14).slice(1)
    ], 50, 74),
    latin_z: box(samplePolyline([
      { x: 0.06, y: 0.06 },
      { x: 0.94, y: 0.06 },
      { x: 0.06, y: 0.94 },
      { x: 0.94, y: 0.94 }
    ], 8), 52, 58),
    digit_2: box([
      ...cubicPts({ x: 0.10, y: 0.24 }, { x: 0.26, y: -0.04 }, { x: 0.92, y: 0.04 }, { x: 0.78, y: 0.42 }, 14),
      ...samplePolyline([{ x: 0.78, y: 0.42 }, { x: 0.08, y: 0.94 }, { x: 0.94, y: 0.94 }], 6).slice(1)
    ]),
    digit_3: box([
      ...cubicPts({ x: 0.12, y: 0.12 }, { x: 0.88, y: -0.02 }, { x: 0.92, y: 0.44 }, { x: 0.36, y: 0.48 }, 14),
      ...cubicPts({ x: 0.36, y: 0.48 }, { x: 0.96, y: 0.52 }, { x: 0.92, y: 0.98 }, { x: 0.10, y: 0.86 }, 14).slice(1)
    ]),
    digit_5: box([
      ...samplePolyline([{ x: 0.88, y: 0.06 }, { x: 0.18, y: 0.06 }, { x: 0.14, y: 0.44 }], 6),
      ...cubicPts({ x: 0.14, y: 0.44 }, { x: 0.96, y: 0.36 }, { x: 0.96, y: 0.98 }, { x: 0.12, y: 0.90 }, 16).slice(1)
    ]),
    digit_6: box([
      ...cubicPts({ x: 0.76, y: 0.04 }, { x: 0.14, y: 0.14 }, { x: 0.02, y: 0.92 }, { x: 0.50, y: 0.96 }, 16),
      ...cubicPts({ x: 0.50, y: 0.96 }, { x: 0.96, y: 0.94 }, { x: 0.88, y: 0.44 }, { x: 0.18, y: 0.58 }, 14).slice(1)
    ]),
    digit_8: (() => {
      const pts = [];
      for (let i = 0; i <= 18; i++) {
        const a = -Math.PI * 0.5 + (i / 18) * Math.PI * 2;
        pts.push({ x: 0.50 + Math.cos(a) * 0.34, y: 0.27 + Math.sin(a) * 0.24 });
      }
      for (let i = 0; i <= 18; i++) {
        const a = -Math.PI * 0.5 + (i / 18) * Math.PI * 2;
        pts.push({ x: 0.50 + Math.cos(a) * 0.40, y: 0.74 + Math.sin(a) * 0.24 });
      }
      return box(pts);
    })(),
    digit_9: (() => {
      const pts = [];
      for (let i = 0; i <= 18; i++) {
        const a = (i / 18) * Math.PI * 2;
        pts.push({ x: 0.46 + Math.cos(a) * 0.38, y: 0.28 + Math.sin(a) * 0.24 });
      }
      pts.push(...sampleLine(0.84, 0.24, 0.80, 0.96, 10).slice(1));
      return box(pts);
    })(),
    zigzag_scribble: samplePolyline([
      { x: 100, y: 140 },
      { x: 120, y: 110 },
      { x: 140, y: 165 },
      { x: 160, y: 112 },
      { x: 185, y: 162 },
      { x: 205, y: 115 }
    ], 6)
  };

  for (const [name, pts] of Object.entries(cases)) {
    const res = recognizeGreekSingleStroke(addJitter(pts, 1.0));
    assert.equal(res, null, `Expected ${name} NOT to snap to Greek, got ${res?.symbol} (score ${res?.score})`);
  }
});

test('recognizeGreekMultiStroke rejects distant lookback, +, t, H, and parallel diagonals', () => {
  const oval = [];
  for (let i = 0; i <= 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    oval.push({ x: 200 + Math.cos(a) * 22, y: 200 + Math.sin(a) * 28 });
  }
  const thetaBar = sampleLine(176, 200, 224, 200, 10);

  // Lookback > 3 tratti precedenti: l'ovale disegnato troppo tempo fa non va catturato
  const oldOvalPlusIntervening = [
    { points: oval },
    { points: sampleLine(40, 40, 80, 40, 6) },
    { points: sampleLine(40, 60, 80, 60, 6) },
    { points: sampleLine(40, 80, 80, 80, 6) }
  ];
  assert.equal(recognizeGreekMultiStroke(thetaBar, oldOvalPlusIntervening), null);

  // Segno '+' (due barre incrociate, senza ovale né U)
  const plusV = { points: sampleLine(200, 175, 200, 225, 10) };
  const plusH = sampleLine(175, 200, 225, 200, 10);
  assert.equal(recognizeGreekMultiStroke(plusH, [plusV]), null);

  // Lettera 'H' (due gambe verticali + barra centrale a metà altezza, non un tetto di π)
  const hLeft = { points: sampleLine(410, 180, 410, 250, 10) };
  const hRight = { points: sampleLine(448, 180, 448, 250, 10) };
  const hMid = sampleLine(408, 215, 450, 215, 10);
  assert.equal(recognizeGreekMultiStroke(hMid, [hLeft, hRight]), null);

  // Barra decentrata sull'ovale (non θ)
  const offCenterBar = sampleLine(176, 218, 224, 218, 10);
  assert.equal(recognizeGreekMultiStroke(offCenterBar, [{ points: oval }]), null);

  // Due diagonali parallele `\` + `\` (non λ)
  const diag1 = { points: sampleLine(510, 170, 550, 235, 12) };
  const diag2 = sampleLine(525, 170, 565, 235, 12);
  assert.equal(recognizeGreekMultiStroke(diag2, [diag1]), null);
});

test('recognizeGreekSingleStroke handles natural handwritten α and β styles reliably', () => {
  const box = (pts, w = 55, h = 55) => pts.map(p => ({ x: 140 + p.x * w, y: 140 + p.y * h }));

  // α pesciolino compatto / codine corte
  const alphaCompact = box([
    ...cubicPts({ x: 0.78, y: 0.20 }, { x: 0.55, y: 0.85 }, { x: 0.15, y: 0.98 }, { x: 0.05, y: 0.52 }, 14),
    ...cubicPts({ x: 0.05, y: 0.52 }, { x: 0.05, y: 0.02 }, { x: 0.55, y: 0.05 }, { x: 0.85, y: 0.88 }, 16).slice(1)
  ]);
  assert.equal(recognizeGreekSingleStroke(addJitter(alphaCompact, 0.9))?.symbol, 'α');

  // α con partenza alto-centro/destra antioraria + incrocio destro
  const alphaUpperStart = box([
    ...cubicPts({ x: 0.78, y: 0.10 }, { x: 0.25, y: 0.02 }, { x: 0.02, y: 0.45 }, { x: 0.14, y: 0.84 }, 14),
    ...cubicPts({ x: 0.14, y: 0.84 }, { x: 0.35, y: 1.02 }, { x: 0.72, y: 0.62 }, { x: 0.92, y: 0.12 }, 14).slice(1),
    ...cubicPts({ x: 0.92, y: 0.12 }, { x: 0.78, y: 0.55 }, { x: 0.80, y: 0.84 }, { x: 0.98, y: 0.92 }, 10).slice(1)
  ]);
  assert.equal(recognizeGreekSingleStroke(addJitter(alphaUpperStart, 0.8))?.symbol, 'α');

  // β corsiva inclinata dal basso all'alto
  const betaItalicBottomUp = box([
    ...sampleLine(0.05, 0.98, 0.25, 0.12, 12),
    ...cubicPts({ x: 0.25, y: 0.12 }, { x: 0.35, y: 0.00 }, { x: 0.82, y: 0.02 }, { x: 0.78, y: 0.24 }, 12).slice(1),
    ...cubicPts({ x: 0.78, y: 0.24 }, { x: 0.74, y: 0.38 }, { x: 0.38, y: 0.42 }, { x: 0.32, y: 0.44 }, 8).slice(1),
    ...cubicPts({ x: 0.32, y: 0.44 }, { x: 0.92, y: 0.46 }, { x: 0.94, y: 0.82 }, { x: 0.22, y: 0.74 }, 14).slice(1)
  ], 44, 78);
  assert.equal(recognizeGreekSingleStroke(addJitter(betaItalicBottomUp, 0.9))?.symbol, 'β');

  // β tracciata dall'alto con pancia inferiore quasi chiusa sul gambo
  const betaTopDownFlush = box([
    ...sampleLine(0.16, 0.05, 0.08, 0.96, 10),
    ...sampleLine(0.08, 0.96, 0.20, 0.14, 10).slice(1),
    ...cubicPts({ x: 0.20, y: 0.14 }, { x: 0.35, y: 0.00 }, { x: 0.85, y: 0.04 }, { x: 0.78, y: 0.28 }, 12).slice(1),
    ...cubicPts({ x: 0.78, y: 0.28 }, { x: 0.70, y: 0.42 }, { x: 0.42, y: 0.44 }, { x: 0.36, y: 0.45 }, 8).slice(1),
    ...cubicPts({ x: 0.36, y: 0.45 }, { x: 0.96, y: 0.48 }, { x: 0.94, y: 0.88 }, { x: 0.28, y: 0.82 }, 12).slice(1)
  ], 46, 76);
  assert.equal(recognizeGreekSingleStroke(addJitter(betaTopDownFlush, 0.8))?.symbol, 'β');

  // β rapida con pancia inferiore aperta a metà
  const betaQuick = box([
    ...sampleLine(0.08, 0.98, 0.22, 0.18, 10),
    ...cubicPts({ x: 0.22, y: 0.18 }, { x: 0.28, y: 0.00 }, { x: 0.78, y: 0.02 }, { x: 0.72, y: 0.25 }, 12).slice(1),
    ...cubicPts({ x: 0.72, y: 0.25 }, { x: 0.65, y: 0.40 }, { x: 0.32, y: 0.42 }, { x: 0.28, y: 0.43 }, 8).slice(1),
    ...cubicPts({ x: 0.28, y: 0.43 }, { x: 0.88, y: 0.46 }, { x: 0.92, y: 0.82 }, { x: 0.42, y: 0.80 }, 12).slice(1)
  ], 42, 74);
  assert.equal(recognizeGreekSingleStroke(addJitter(betaQuick, 0.9))?.symbol, 'β');

  // α compatta su singolo rigo (16x14 px) e con codine destre ravvicinate
  const alphaRuledSmall = box([
    ...cubicPts({ x: 0.94, y: 0.16 }, { x: 0.72, y: 0.55 }, { x: 0.46, y: 0.98 }, { x: 0.18, y: 0.96 }, 14),
    ...cubicPts({ x: 0.18, y: 0.96 }, { x: -0.02, y: 0.92 }, { x: -0.02, y: 0.12 }, { x: 0.24, y: 0.04 }, 14).slice(1),
    ...cubicPts({ x: 0.24, y: 0.04 }, { x: 0.52, y: -0.04 }, { x: 0.72, y: 0.88 }, { x: 0.96, y: 0.94 }, 14).slice(1)
  ], 16, 14);
  assert.equal(recognizeGreekSingleStroke(alphaRuledSmall)?.symbol, 'α');

  const alphaCloseTails = box([
    ...cubicPts({ x: 0.92, y: 0.35 }, { x: 0.72, y: 0.65 }, { x: 0.42, y: 0.98 }, { x: 0.16, y: 0.92 }, 14),
    ...cubicPts({ x: 0.16, y: 0.92 }, { x: -0.02, y: 0.82 }, { x: 0.02, y: 0.08 }, { x: 0.32, y: 0.04 }, 14).slice(1),
    ...cubicPts({ x: 0.32, y: 0.04 }, { x: 0.62, y: 0.04 }, { x: 0.78, y: 0.44 }, { x: 0.92, y: 0.48 }, 14).slice(1)
  ], 36, 30);
  assert.equal(recognizeGreekSingleStroke(addJitter(alphaCloseTails, 0.7))?.symbol, 'α');

  // β partita a metà stelo e β con strozzatura centrale morbida
  const betaMidStem = box([
    ...sampleLine(0.12, 0.48, 0.06, 0.96, 8),
    ...sampleLine(0.06, 0.96, 0.22, 0.14, 12).slice(1),
    ...cubicPts({ x: 0.22, y: 0.14 }, { x: 0.32, y: 0.00 }, { x: 0.80, y: 0.02 }, { x: 0.76, y: 0.24 }, 12).slice(1),
    ...cubicPts({ x: 0.76, y: 0.24 }, { x: 0.70, y: 0.38 }, { x: 0.40, y: 0.42 }, { x: 0.34, y: 0.43 }, 8).slice(1),
    ...cubicPts({ x: 0.34, y: 0.43 }, { x: 0.92, y: 0.46 }, { x: 0.90, y: 0.84 }, { x: 0.18, y: 0.78 }, 14).slice(1)
  ], 28, 48);
  assert.equal(recognizeGreekSingleStroke(addJitter(betaMidStem, 0.7))?.symbol, 'β');

  const betaSoftWaist = box([
    ...sampleLine(0.08, 0.98, 0.20, 0.16, 12),
    ...cubicPts({ x: 0.20, y: 0.16 }, { x: 0.28, y: 0.00 }, { x: 0.84, y: 0.04 }, { x: 0.76, y: 0.26 }, 12).slice(1),
    ...cubicPts({ x: 0.76, y: 0.26 }, { x: 0.72, y: 0.36 }, { x: 0.60, y: 0.40 }, { x: 0.64, y: 0.43 }, 8).slice(1),
    ...cubicPts({ x: 0.64, y: 0.43 }, { x: 0.94, y: 0.50 }, { x: 0.92, y: 0.84 }, { x: 0.20, y: 0.78 }, 14).slice(1)
  ], 28, 48);
  assert.equal(recognizeGreekSingleStroke(addJitter(betaSoftWaist, 0.7))?.symbol, 'β');

  // Non deve catturare una 'a' corsiva senza incrocio né una 'B' maiuscola a base piatta sullo stelo
  const latinACursive = box([
    ...cubicPts({ x: 0.82, y: 0.26 }, { x: 0.18, y: 0.02 }, { x: 0.02, y: 0.96 }, { x: 0.68, y: 0.88 }, 14),
    ...cubicPts({ x: 0.68, y: 0.88 }, { x: 0.82, y: 0.74 }, { x: 0.84, y: 0.32 }, { x: 0.82, y: 0.20 }, 10).slice(1),
    ...sampleLine(0.82, 0.20, 0.88, 0.94, 8).slice(1)
  ], 28, 28);
  assert.equal(recognizeGreekSingleStroke(latinACursive), null);

  const latinUpperB = box([
    ...sampleLine(0.10, 0.04, 0.10, 0.96, 10),
    ...cubicPts({ x: 0.10, y: 0.04 }, { x: 0.84, y: 0.04 }, { x: 0.84, y: 0.46 }, { x: 0.10, y: 0.48 }, 12).slice(1),
    ...cubicPts({ x: 0.10, y: 0.48 }, { x: 0.90, y: 0.50 }, { x: 0.90, y: 0.96 }, { x: 0.10, y: 0.96 }, 12).slice(1)
  ], 30, 52);
  assert.equal(recognizeGreekSingleStroke(latinUpperB), null);
});

test('recognizeGreekMultiStroke detects 2-stroke β in either draw order and rejects separated "1 3"', () => {
  const stem = sampleLine(112, 105, 106, 175, 10);
  const bellies = [
    ...cubicPts({ x: 112, y: 112 }, { x: 148, y: 102 }, { x: 150, y: 134 }, { x: 120, y: 136 }, 12),
    ...cubicPts({ x: 120, y: 136 }, { x: 156, y: 138 }, { x: 154, y: 166 }, { x: 112, y: 162 }, 12).slice(1)
  ];

  const fwd = recognizeGreekMultiStroke(bellies, [{ points: stem }]);
  assert.equal(fwd?.symbol, 'β');
  assert.equal(fwd?.updates?.length, 1);

  const rev = recognizeGreekMultiStroke(stem, [{ points: bellies }]);
  assert.equal(rev?.symbol, 'β');
  assert.equal(rev?.updates?.length, 1);

  const digit1 = { points: sampleLine(100, 110, 100, 170, 10) };
  const digit3 = [
    ...cubicPts({ x: 126, y: 114 }, { x: 158, y: 106 }, { x: 158, y: 138 }, { x: 132, y: 140 }, 12),
    ...cubicPts({ x: 132, y: 140 }, { x: 162, y: 142 }, { x: 162, y: 170 }, { x: 124, y: 166 }, 12).slice(1)
  ];
  assert.equal(recognizeGreekMultiStroke(digit3, [digit1]), null);
});

test('recognizeGreekSingleStroke detects compact upper-tab α while rejecting narrow cursive a and uppercase B variants', () => {
  const box = (pts, w = 28, h = 42) => pts.map(p => ({ x: 140 + p.x * w, y: 140 + p.y * h }));

  // α compatta ("schiacciata") che parte dalla linguetta in alto a destra, gira su se stessa e chiude in basso
  const alphaTopTabLoopPts = [
    ...cubicPts({ x: 0.80, y: 0.04 }, { x: 0.68, y: 0.24 }, { x: 0.42, y: 0.02 }, { x: 0.14, y: 0.22 }, 12),
    ...cubicPts({ x: 0.14, y: 0.22 }, { x: -0.02, y: 0.50 }, { x: 0.04, y: 0.96 }, { x: 0.40, y: 0.96 }, 14).slice(1),
    ...cubicPts({ x: 0.40, y: 0.96 }, { x: 0.72, y: 0.90 }, { x: 0.76, y: 0.36 }, { x: 0.68, y: 0.14 }, 14).slice(1),
    ...cubicPts({ x: 0.68, y: 0.14 }, { x: 0.64, y: 0.52 }, { x: 0.70, y: 0.82 }, { x: 0.84, y: 0.98 }, 10).slice(1)
  ];
  assert.equal(recognizeGreekSingleStroke(addJitter(box(alphaTopTabLoopPts, 24, 42), 0.5))?.symbol, 'α');
  assert.equal(recognizeGreekSingleStroke(addJitter(box(alphaTopTabLoopPts, 28, 42), 0.5))?.symbol, 'α');
  assert.equal(recognizeGreekSingleStroke(addJitter(box(alphaTopTabLoopPts, 34, 40), 0.5))?.symbol, 'α');

  // Variante compatta oraria da linguetta alta con chiusura raccolta in basso
  const alphaTopTabCwPts = [
    ...cubicPts({ x: 0.84, y: 0.05 }, { x: 0.66, y: 0.42 }, { x: 0.44, y: 0.96 }, { x: 0.18, y: 0.94 }, 14),
    ...cubicPts({ x: 0.18, y: 0.94 }, { x: -0.02, y: 0.86 }, { x: 0.00, y: 0.16 }, { x: 0.28, y: 0.12 }, 14).slice(1),
    ...cubicPts({ x: 0.28, y: 0.12 }, { x: 0.56, y: 0.08 }, { x: 0.64, y: 0.66 }, { x: 0.72, y: 0.96 }, 14).slice(1)
  ];
  assert.equal(recognizeGreekSingleStroke(addJitter(box(alphaTopTabCwPts, 24, 42), 0.5))?.symbol, 'α');

  // Una 'a' corsiva stretta senza incrocio deve restare testo libero
  const narrowCursiveA = box([
    ...cubicPts({ x: 0.82, y: 0.26 }, { x: 0.18, y: 0.02 }, { x: 0.02, y: 0.96 }, { x: 0.68, y: 0.88 }, 14),
    ...cubicPts({ x: 0.68, y: 0.88 }, { x: 0.82, y: 0.74 }, { x: 0.84, y: 0.32 }, { x: 0.82, y: 0.20 }, 10).slice(1),
    ...sampleLine(0.82, 0.20, 0.88, 0.94, 8).slice(1)
  ], 22, 38);
  assert.equal(recognizeGreekSingleStroke(narrowCursiveA), null);

  // Varianti di 'B' maiuscola a 1 tratto (dal basso, ripassata dall'alto, chiusura morbida a base piatta) non vanno mai scambiate per β
  const upperBBottomUp = box([
    ...sampleLine(0.10, 0.98, 0.12, 0.06, 12),
    ...cubicPts({ x: 0.12, y: 0.06 }, { x: 0.78, y: 0.00 }, { x: 0.82, y: 0.38 }, { x: 0.20, y: 0.46 }, 12).slice(1),
    ...cubicPts({ x: 0.20, y: 0.46 }, { x: 0.94, y: 0.50 }, { x: 0.94, y: 0.98 }, { x: 0.12, y: 0.98 }, 12).slice(1)
  ], 42, 72);
  assert.equal(recognizeGreekSingleStroke(addJitter(upperBBottomUp, 0.6)), null);

  const upperBTopDownSoftWaist = box([
    ...sampleLine(0.12, 0.04, 0.12, 0.98, 12),
    ...sampleLine(0.12, 0.98, 0.16, 0.08, 12).slice(1),
    ...cubicPts({ x: 0.16, y: 0.08 }, { x: 0.78, y: 0.00 }, { x: 0.86, y: 0.36 }, { x: 0.28, y: 0.46 }, 12).slice(1),
    ...cubicPts({ x: 0.28, y: 0.46 }, { x: 0.94, y: 0.50 }, { x: 0.94, y: 0.96 }, { x: 0.14, y: 0.96 }, 12).slice(1)
  ], 42, 72);
  assert.equal(recognizeGreekSingleStroke(addJitter(upperBTopDownSoftWaist, 0.6)), null);

  const upperBSloppyOpen = box([
    ...sampleLine(0.14, 0.02, 0.10, 0.98, 12),
    ...sampleLine(0.10, 0.98, 0.18, 0.08, 12).slice(1),
    ...cubicPts({ x: 0.18, y: 0.08 }, { x: 0.80, y: 0.00 }, { x: 0.84, y: 0.36 }, { x: 0.22, y: 0.46 }, 12).slice(1),
    ...cubicPts({ x: 0.22, y: 0.46 }, { x: 0.94, y: 0.52 }, { x: 0.94, y: 0.96 }, { x: 0.36, y: 0.95 }, 12).slice(1)
  ], 42, 72);
  assert.equal(recognizeGreekSingleStroke(addJitter(upperBSloppyOpen, 0.6)), null);
});

test('recognizeGreekMultiStroke rejects 2-stroke uppercase B flush at baseline while keeping compact 2-stroke β', () => {
  const stem = sampleLine(100, 100, 100, 160, 10);
  const flushBelly = [
    ...cubicPts({ x: 102, y: 102 }, { x: 140, y: 98 }, { x: 140, y: 126 }, { x: 104, y: 130 }, 12),
    ...cubicPts({ x: 104, y: 130 }, { x: 144, y: 134 }, { x: 144, y: 159 }, { x: 102, y: 159 }, 12).slice(1)
  ];
  assert.equal(recognizeGreekMultiStroke(flushBelly, [{ points: stem }]), null);
  assert.equal(recognizeGreekMultiStroke(stem, [{ points: flushBelly }]), null);

  const smallStem = sampleLine(100, 100, 96, 134, 10);
  const descenderBelly = [
    ...cubicPts({ x: 100, y: 104 }, { x: 118, y: 98 }, { x: 118, y: 114 }, { x: 102, y: 116 }, 12),
    ...cubicPts({ x: 102, y: 116 }, { x: 120, y: 118 }, { x: 120, y: 129 }, { x: 99, y: 128 }, 12).slice(1)
  ];
  assert.equal(recognizeGreekMultiStroke(descenderBelly, [{ points: smallStem }])?.symbol, 'β');
});


