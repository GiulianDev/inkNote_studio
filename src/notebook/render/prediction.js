// ============================================================
// PREDICTED EVENTS: maschera la latenza del driver penna.
// Canvas separato, DPR 1, effimero: clear ad ogni frame.
// Solo per pointerType 'pen' e solo se il browser supporta
// PointerEvent.getPredictedEvents().
// ============================================================

import { state } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, sliderToBaseSize, getEffectiveColor, isPaperDark } from './canvas-helpers.js';
import {
  getDeviceProfile,
  getPenCapabilities,
  getAdaptivePredictionDpr
} from '../platform/profiles/index.js';
import { getPressureParams, computePredictionWidth } from '../tools/ink/pen-style.js';
import {
  acquireDelegatedInkPresenter,
  isDelegatedInkSupported,
  shouldUseDelegatedInk,
  updateDelegatedInkTrail
} from './delegated-ink.js';

export const PREDICTION_ALPHA = 0.80;

export function acquirePredictionContext(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  try {
    return canvas.getContext('2d', { desynchronized: true }) || canvas.getContext('2d');
  } catch {
    return canvas.getContext('2d');
  }
}

export function computePredictionPolylinePoints(lastPoint, bridgePoints, predictedEvents, rect) {
  if (!lastPoint || !rect || !rect.width || !rect.height) return null;
  const scaleX = PAGE_WIDTH / rect.width;
  const scaleY = PAGE_HEIGHT / rect.height;

  let minX = lastPoint.x;
  let maxX = lastPoint.x;
  let minY = lastPoint.y;
  let maxY = lastPoint.y;
  const pts = [[lastPoint.x, lastPoint.y]];

  if (Array.isArray(bridgePoints)) {
    for (let i = 0; i < bridgePoints.length; i++) {
      const bp = bridgePoints[i];
      if (!bp || !Number.isFinite(bp.x) || !Number.isFinite(bp.y)) continue;
      pts.push([bp.x, bp.y]);
      if (bp.x < minX) minX = bp.x;
      if (bp.x > maxX) maxX = bp.x;
      if (bp.y < minY) minY = bp.y;
      if (bp.y > maxY) maxY = bp.y;
    }
  }

  if (Array.isArray(predictedEvents)) {
    for (let i = 0; i < predictedEvents.length; i++) {
      const ev = predictedEvents[i];
      if (!ev || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) continue;
      const x = (ev.clientX - rect.left) * scaleX;
      const y = (ev.clientY - rect.top) * scaleY;
      pts.push([x, y]);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (pts.length < 2) return null;
  return { pts, minX, maxX, minY, maxY };
}

/**
 * Calcola dinamicamente l'orizzonte temporale (ms) della predizione cinematica
 * in base al frame rate reale dello schermo (es. ~16.7ms a 60Hz vs ~8.3ms a 120Hz)
 * e all'eventuale ritardo intenzionale dello stabilizzatore live nella fascia alta.
 */
export function computeDynamicPredictionHorizonMs({
  frameMedianDtMs = null,
  defaultDtMs = 16.67,
  stabilization = 0.30
} = {}) {
  const baseFrameDt = (Number.isFinite(frameMedianDtMs) && frameMedianDtMs >= 3.5 && frameMedianDtMs <= 34)
    ? frameMedianDtMs
    : (Number.isFinite(defaultDtMs) && defaultDtMs >= 3.5 && defaultDtMs <= 34 ? defaultDtMs : 16.67);
  let horizon = Math.min(20, Math.max(6.5, baseFrameDt * 0.88));
  const stab = Math.max(0, Math.min(1, Number.isFinite(stabilization) ? stabilization : 0));
  if (stab > 0.65) {
    const extraFrac = (stab - 0.65) / 0.35;
    horizon += extraFrac * Math.min(5.0, baseFrameDt * 0.28);
  }
  return Math.round(horizon * 100) / 100;
}

/**
 * Predizione cinematica leggera (1 frame) usata quando il driver o WebView
 * non fornisce `getPredictedEvents()` o restituisce un array vuoto.
 */
export function computeKinematicPredictionPoints(strokePoints, bridgePoints = null, {
  horizonMs = 14,
  maxAdvancePx = 28,
  minStepPx = 1.2
} = {}) {
  const trail = [];
  if (Array.isArray(strokePoints) && strokePoints.length > 0) {
    const start = Math.max(0, strokePoints.length - 4);
    for (let i = start; i < strokePoints.length; i++) {
      const p = strokePoints[i];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) trail.push(p);
    }
  }
  if (Array.isArray(bridgePoints) && bridgePoints.length > 0) {
    const start = Math.max(0, bridgePoints.length - 4);
    for (let i = start; i < bridgePoints.length; i++) {
      const p = bridgePoints[i];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) trail.push(p);
    }
  }

  const n = trail.length;
  if (n < 2) return [];

  const pCurr = trail[n - 1];
  const pPrev = trail[n - 2];
  const dx = pCurr.x - pPrev.x;
  const dy = pCurr.y - pPrev.y;
  const stepDist = Math.hypot(dx, dy);
  if (stepDist < minStepPx) return [];

  let accelX = 0;
  let accelY = 0;
  let dirScale = 1.0;
  if (n >= 3) {
    const pPrev2 = trail[n - 3];
    const pdx = pPrev.x - pPrev2.x;
    const pdy = pPrev.y - pPrev2.y;
    const prevDist = Math.hypot(pdx, pdy);
    if (prevDist >= 0.5) {
      const dot = (dx * pdx + dy * pdy) / (stepDist * prevDist);
      if (dot < -0.25) return [];
      if (dot < 0.35) dirScale = 0.45;
      accelX = (dx - pdx) * 0.22;
      accelY = (dy - pdy) * 0.22;
    }
  }

  let projScale = 0.85;
  const t1 = pCurr.timeStamp;
  const t0 = pPrev.timeStamp;
  if (Number.isFinite(t1) && Number.isFinite(t0) && t1 > t0) {
    const dt = Math.min(34, Math.max(2, t1 - t0));
    projScale = Math.min(1.6, Math.max(0.35, horizonMs / dt));
  }

  let advX = (dx + accelX) * projScale * dirScale;
  let advY = (dy + accelY) * projScale * dirScale;
  const advLen = Math.hypot(advX, advY);
  if (advLen < 1.2) return [];
  if (advLen > maxAdvancePx) {
    const s = maxAdvancePx / advLen;
    advX *= s;
    advY *= s;
  }

  return [
    [pCurr.x + advX * 0.5, pCurr.y + advY * 0.5],
    [pCurr.x + advX, pCurr.y + advY]
  ];
}

/**
 * Converte la polilinea predittiva in micro-curve quadratiche con rastremazione
 * progressiva verso la punta per evitare code spigolose o tronche.
 */
export function computeTaperedPredictionSegments(pts, baseWidth, { tool = 'pen' } = {}) {
  if (!Array.isArray(pts) || pts.length < 2) return [];
  const wBase = Math.max(0.4, Number.isFinite(baseWidth) ? baseWidth : 1);
  const tipRatio = tool === 'highlighter' ? 1.0 : (tool === 'pen' ? 0.52 : 0.78);

  const rawSegs = [];
  if (pts.length === 2) {
    const [a, b] = pts;
    const mx = (a[0] + b[0]) * 0.5;
    const my = (a[1] + b[1]) * 0.5;
    rawSegs.push({ x0: a[0], y0: a[1], cx: (a[0] + mx) * 0.5, cy: (a[1] + my) * 0.5, x1: mx, y1: my });
    rawSegs.push({ x0: mx, y0: my, cx: (mx + b[0]) * 0.5, cy: (my + b[1]) * 0.5, x1: b[0], y1: b[1] });
  } else {
    let curX = pts[0][0];
    let curY = pts[0][1];
    for (let i = 1; i < pts.length - 1; i++) {
      const cpX = pts[i][0];
      const cpY = pts[i][1];
      const nextMidX = (cpX + pts[i + 1][0]) * 0.5;
      const nextMidY = (cpY + pts[i + 1][1]) * 0.5;
      rawSegs.push({ x0: curX, y0: curY, cx: cpX, cy: cpY, x1: nextMidX, y1: nextMidY });
      curX = nextMidX;
      curY = nextMidY;
    }
    const last = pts[pts.length - 1];
    rawSegs.push({
      x0: curX,
      y0: curY,
      cx: (curX + last[0]) * 0.5,
      cy: (curY + last[1]) * 0.5,
      x1: last[0],
      y1: last[1]
    });
  }

  const segCount = rawSegs.length;
  for (let i = 0; i < segCount; i++) {
    const t = segCount > 1 ? i / (segCount - 1) : 1;
    const factor = 1 - (1 - tipRatio) * t;
    rawSegs[i].width = Math.max(0.35, wBase * factor);
  }
  return rawSegs;
}

function _getPredictionDpr() {
  const profile = getDeviceProfile(state.platform?.family);
  const caps = getPenCapabilities();
  const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
  return getAdaptivePredictionDpr(profile, {
    deviceDpr,
    refreshTier: caps.refreshTier
  });
}

export function ensurePredictionCanvas(pageData) {
  if (!pageData || !pageData.wrapper) return null;
  const dpr = _getPredictionDpr();
  if (pageData._predCanvas) {
    if (pageData._predDpr !== dpr) {
      pageData._predCanvas.width = Math.floor(PAGE_WIDTH * dpr);
      pageData._predCanvas.height = Math.floor(PAGE_HEIGHT * dpr);
      pageData._predCtx = acquirePredictionContext(pageData._predCanvas);
      pageData._predDpr = dpr;
      pageData._lastPredBBox = null;
    } else if (!pageData._predCtx) {
      pageData._predCtx = acquirePredictionContext(pageData._predCanvas);
    }
    return pageData._predCtx;
  }
  const c = document.createElement('canvas');
  c.className = 'prediction-canvas';
  c.width = Math.floor(PAGE_WIDTH * dpr);
  c.height = Math.floor(PAGE_HEIGHT * dpr);
  pageData.wrapper.appendChild(c);
  pageData._predCanvas = c;
  pageData._predCtx = acquirePredictionContext(c);
  pageData._predDpr = dpr;
  return pageData._predCtx;
}

/**
 * Pulisce le predizioni precedenti.
 *
 * Se pageData._lastPredBBox è null, significa che non c'è nulla da
 * pulire (canvas appena creato o appena pulito). Il vecchio fallback
 * a clearRect full-canvas (794×1123 = ~890k px) costava 5-10ms su
 * Surface Go 1, ed era chiamato ad ogni flush quando la penna non
 * emetteva predizioni (o con touch). Ora è O(1).
 *
 * NOTA: pageData._lastPredBBox è PER-PAGE. Prima era una variabile
 * module-level condivisa, con rischio di clearRect su coordinate
 * sbagliate quando si cambiava pagina.
 */
export function clearPredictions(pageData, forceFull = false) {
  if (!pageData || !pageData._predCtx) return;
  const ctx = pageData._predCtx;
  if (forceFull) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pageData._predCanvas.width, pageData._predCanvas.height);
    ctx.restore();
    pageData._lastPredBBox = null;
    return;
  }
  if (!pageData._lastPredBBox) return;
  const dpr = pageData._predDpr || _getPredictionDpr();
  const pad = 12;
  const b = pageData._lastPredBBox;
  const x = Math.max(0, Math.floor((b.x - pad) * dpr));
  const y = Math.max(0, Math.floor((b.y - pad) * dpr));
  const r = Math.min(pageData._predCanvas.width, Math.ceil((b.x + b.w + pad) * dpr));
  const bt = Math.min(pageData._predCanvas.height, Math.ceil((b.y + b.h + pad) * dpr));
  if (r > x && bt > y) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(x, y, r - x, bt - y);
    ctx.restore();
  }
  pageData._lastPredBBox = null;
}

/**
 * Disegna le predizioni.
 *
 * @param {Object} pageData
 * @param {PointerEvent[]} events        — eventi predetti da getPredictedEvents()
 * @param {DOMRect} [rect]               — rect del canvas, passato da getCanvasRect()
 *                                         per riusare la cache di tool-shared.js.
 *                                         Se omesso, fallback a getBoundingClientRect
 *                                         (retrocompat, ma 1-3ms su canvas con scale).
 * @param {Array<{x:number,y:number}>} [bridgePoints] — punti reali in attesa di rAF
 */
export function drawPredictions(pageData, events, rect, bridgePoints = null) {
  const stroke = state.currentStroke;
  if (!pageData || !stroke || stroke.points.length === 0) return;
  const ctx = ensurePredictionCanvas(pageData);
  if (!ctx) return;
  const dpr = pageData._predDpr || _getPredictionDpr();

  // Cancella solo il bbox della predizione precedente (per-page)
  if (pageData._lastPredBBox) {
    const pad = 12;
    const b = pageData._lastPredBBox;
    const cx = Math.max(0, Math.floor((b.x - pad) * dpr));
    const cy = Math.max(0, Math.floor((b.y - pad) * dpr));
    const cr = Math.min(pageData._predCanvas.width, Math.ceil((b.x + b.w + pad) * dpr));
    const cb = Math.min(pageData._predCanvas.height, Math.ceil((b.y + b.h + pad) * dpr));
    if (cr > cx && cb > cy) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(cx, cy, cr - cx, cb - cy);
      ctx.restore();
    }
    pageData._lastPredBBox = null;
  }

  const last = stroke.points[stroke.points.length - 1];
  const r = rect || pageData.canvas?.getBoundingClientRect?.();
  const hasNativePredicted = Array.isArray(events) && events.length > 0;
  const basePoly = computePredictionPolylinePoints(last, bridgePoints, events, r);

  let pts;
  let minX;
  let maxX;
  let minY;
  let maxY;
  if (basePoly) {
    pts = basePoly.pts;
    minX = basePoly.minX;
    maxX = basePoly.maxX;
    minY = basePoly.minY;
    maxY = basePoly.maxY;
  } else {
    pts = [[last.x, last.y]];
    minX = maxX = last.x;
    minY = maxY = last.y;
  }

  const profile = getDeviceProfile(state.platform?.family);
  const caps = getPenCapabilities();
  const stabLevel = stroke.stabilization != null ? stroke.stabilization : (state.stabilization ?? 0.30);

  if (!hasNativePredicted && stabLevel >= 0.005) {
    const horizonMs = computeDynamicPredictionHorizonMs({
      frameMedianDtMs: caps.frameMedianDtMs,
      defaultDtMs: profile.stabilizer.defaultDtMs,
      stabilization: stabLevel
    });
    const kinPts = computeKinematicPredictionPoints(stroke.points, bridgePoints, { horizonMs });
    for (let i = 0; i < kinPts.length; i++) {
      const kp = kinPts[i];
      pts.push(kp);
      if (kp[0] < minX) minX = kp[0];
      if (kp[0] > maxX) maxX = kp[0];
      if (kp[1] < minY) minY = kp[1];
      if (kp[1] > maxY) maxY = kp[1];
    }
  }

  if (pts.length < 2) return;

  const pressureParams = getPressureParams();
  const baseSize = sliderToBaseSize(stroke.size != null ? stroke.size : state.strokeWidth);
  const adaptivePressure = state.settings?.adaptivePressure !== false;
  const tool = stroke.tool || state.activeTool;
  const strokeW = computePredictionWidth({
    tool,
    baseSize,
    lastPoint: last,
    predictedEvents: events,
    inkParams: stroke.inkParams || pressureParams,
    platform: state.platform.family,
    sensitivity: pressureParams.sensitivity,
    hasDynamicPressure: caps.hasDynamicPressure,
    observedPressureMin: caps.pressureMin,
    observedPressureMax: caps.pressureMax,
    adaptivePressure
  });
  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
  const strokeOpacity = stroke.opacity != null ? stroke.opacity : 1.0;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = PREDICTION_ALPHA * strokeOpacity;
  ctx.strokeStyle = getEffectiveColor(stroke.color || state.currentColor, inkDark);

  if (stabLevel < 0.005) {
    ctx.lineWidth = Math.max(0.4, strokeW);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.stroke();
  } else {
    const segments = computeTaperedPredictionSegments(pts, strokeW, { tool });
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      ctx.lineWidth = seg.width;
      ctx.beginPath();
      ctx.moveTo(seg.x0, seg.y0);
      ctx.quadraticCurveTo(seg.cx, seg.cy, seg.x1, seg.y1);
      ctx.stroke();
    }
  }
  ctx.restore();

  const bboxPad = Math.max(12, strokeW + 6);
  pageData._lastPredBBox = {
    x: minX - bboxPad, y: minY - bboxPad,
    w: (maxX - minX) + bboxPad * 2,
    h: (maxY - minY) + bboxPad * 2
  };
}

function _getDelegatedPresentationArea(pageData) {
  if (!pageData) return null;
  if (pageData.overlayCanvas && pageData.overlayCanvas.isConnected !== false) {
    return pageData.overlayCanvas;
  }
  return pageData.wrapper || pageData.canvas || null;
}

export function warmDelegatedInkPresenter(pageData) {
  if (!pageData || state.settings?.delegatedInk !== true) return;
  const profile = getDeviceProfile(state.platform?.family);
  if (!profile?.input?.useDelegatedInk || !isDelegatedInkSupported()) return;
  const area = _getDelegatedPresentationArea(pageData);
  acquireDelegatedInkPresenter(pageData, area);
}

/**
 * Verifica se DelegatedInk è abilitato, compatibile con lo strumento/modalità correnti
 * (escluso effetto cordino) e già pronto su `pageData`.
 */
export function isDelegatedInkReadyForStroke(pageData, e) {
  const stroke = state.currentStroke;
  if (!pageData || !stroke || !e) return false;
  if (state.settings?.delegatedInk !== true) return false;

  const profile = getDeviceProfile(state.platform?.family);
  if (!shouldUseDelegatedInk({
    enabled: true,
    stroke,
    pointerType: e.pointerType,
    scribbleMode: state.scribbleMode,
    pendingShape: state.pendingShape,
    isPanning: false,
    isPinching: false,
    stabilization: state.stabilization,
    lazyString: state.lazyString,
    profile
  })) {
    return false;
  }

  const area = _getDelegatedPresentationArea(pageData);
  return Boolean(acquireDelegatedInkPresenter(pageData, area));
}

/**
 * Aggiorna la scia predittiva nativa tramite Windows Ink / DelegatedInkTrailPresenter.
 * Deve essere chiamato dentro `requestAnimationFrame` (`_doFlush`) subito dopo
 * il rendering sull'overlay, passando l'ultimo `PointerEvent` appena disegnato.
 */
export function presentDelegatedInkPoint(pageData, e, rect = null) {
  const stroke = state.currentStroke;
  if (!pageData || !stroke || !e) return false;

  const profile = getDeviceProfile(state.platform?.family);
  if (!shouldUseDelegatedInk({
    enabled: state.settings?.delegatedInk === true,
    stroke,
    pointerType: e.pointerType,
    scribbleMode: state.scribbleMode,
    pendingShape: state.pendingShape,
    isPanning: false,
    isPinching: false,
    stabilization: state.stabilization,
    lazyString: state.lazyString,
    profile
  })) {
    return false;
  }

  const ts = Number.isFinite(e.timeStamp) ? e.timeStamp : 0;
  if (stroke._lastDelegatedInkTs && ts > 0 && ts <= stroke._lastDelegatedInkTs) {
    return Boolean(stroke._delegatedInkActive);
  }

  const last = stroke.points && stroke.points.length > 0
    ? stroke.points[stroke.points.length - 1]
    : null;
  const caps = getPenCapabilities();
  const pressureParams = getPressureParams();
  const baseSize = sliderToBaseSize(stroke.size != null ? stroke.size : state.strokeWidth);
  const adaptivePressure = state.settings?.adaptivePressure !== false;
  const tool = stroke.tool || state.activeTool;
  const liveEventPressure = Number.isFinite(e.pressure) && e.pressure > 0 ? e.pressure : null;
  const tipPoint = last || { pressure: liveEventPressure ?? 0.5 };
  const strokeWidthPagePx = computePredictionWidth({
    tool,
    baseSize,
    lastPoint: tipPoint,
    predictedEvents: liveEventPressure != null ? [{ pressure: liveEventPressure }] : null,
    inkParams: stroke.inkParams || pressureParams,
    platform: state.platform.family,
    sensitivity: pressureParams.sensitivity,
    hasDynamicPressure: caps.hasDynamicPressure,
    observedPressureMin: caps.pressureMin,
    observedPressureMax: caps.pressureMax,
    adaptivePressure
  });

  const resolvedRect = rect || pageData.canvas?.getBoundingClientRect?.();
  const paperDark = isPaperDark(state.isDarkMode, state.paperColor);
  const area = _getDelegatedPresentationArea(pageData);
  const res = updateDelegatedInkTrail(pageData, e, {
    stroke,
    strokeWidthPagePx,
    rect: resolvedRect,
    paperDark,
    presentationArea: area
  });

  if (res.presented) {
    stroke._delegatedInkActive = true;
    if (ts > 0) stroke._lastDelegatedInkTs = ts;
    if (pageData._lastPredBBox) {
      clearPredictions(pageData);
    }
    return true;
  }
  return false;
}

export function isPredictionSupported(e) {
  return e.pointerType === 'pen' && typeof e.getPredictedEvents === 'function';
}