// ============================================================
// TOOLS COMMON — helper condivisi fra tutti i tool:
// coordinate, smoothing, batching rAF, prediction clear, hold snap.
// ============================================================

import {
  drawPredictions,
  clearPredictions,
  isPredictionSupported,
  warmDelegatedInkPresenter,
  presentDelegatedInkPoint
} from '../render/prediction.js';
import { drawIncrementalBatch, renderFullStroke, renderStrokeDot } from '../render/stroke-renderer.js';
import { clearOverlay } from '../render/canvas-overlay.js';
import { releaseHdLiveSurface } from '../render/hd-zoom.js';
import { isPointInsideHdRegion } from '../render/hd-zoom-helpers.js';
import {
  getRawStrokeBBox,
  setNonEnumerable,
  shouldRedrawActiveStrokeOverlay
} from '../render/stroke-geometry.js';
import { state, viewport } from '../../shared/core/state.js';
import {
  SHAPE_CAPABLE_TOOLS, isPaperDark, sliderToBaseSize
} from '../render/canvas-helpers.js';
import { fastHypot } from '../../shared/core/helpers.js';
import {
  getDeviceProfile,
  getPenCapabilities,
  getAdaptivePressureTauMs,
  recordDisplayFrameInterval
} from '../platform/profiles/index.js';
import { checkForScribble, drawScribbleSegment } from './scribble.js';
import { trySnapLineDuringDraw, trySnapGeometricShapeDuringDraw } from './shapes/shapes.js';
import {
  createStrokeStabilizer,
  getHoldMoveTolerancePx
} from './ink-calibration.js';
import { resetPointPool, seedLastValidPenPressure } from './pointer-utils.js';

const MAX_BATCH_POINTS = 16;

// Hold-to-snap stile GoodNotes SOLO per forme geometriche (cerchi, ellissi, rettangoli, triangoli)
const HOLD_SNAP_DELAY_MS = 320;

// pointerrawupdate gestito in dispatcher.js su profili che lo abilitano (es. desktop Surface/Windows)
// con deduplicazione automatica rispetto a pointermove.
export const _useRawPointerUpdate = true;

let _holdSnapTimer = null;
let _holdPageData = null;

export function clearLineHoldTimer() {
  if (_holdSnapTimer !== null) {
    clearTimeout(_holdSnapTimer);
    _holdSnapTimer = null;
  }
  _holdPageData = null;
}

function _hasGeometricHoldShapesEnabled() {
  if (!state.snapShapes) return false;
  return state.snapCircles !== false ||
         state.snapRectangles !== false ||
         state.snapTriangles !== false;
}

function _hasHoldSnapEnabled() {
  return state.snapLines !== false || _hasGeometricHoldShapesEnabled();
}

function _armShapeHoldTimer(pageData, stroke, delayMs) {
  clearLineHoldTimer();
  _holdPageData = pageData;
  _holdSnapTimer = setTimeout(() => {
    _holdSnapTimer = null;
    const targetPage = _holdPageData;
    _holdPageData = null;
    if (!targetPage || !state.isDrawing || state.pendingShape || state.scribbleMode) return;
    if (state.currentStroke !== stroke) return;
    if (!_hasHoldSnapEnabled() || !SHAPE_CAPABLE_TOOLS.includes(state.activeTool)) return;
    const pts = stroke.points;
    if (!pts || pts.length < 4) return;
    if (state.snapLines !== false && trySnapLineDuringDraw(targetPage, stroke)) {
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch {} }
      return;
    }
    if (_hasGeometricHoldShapesEnabled() && pts.length >= 8 && trySnapGeometricShapeDuringDraw(targetPage, stroke)) {
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch {} }
    }
  }, delayMs);
}

// ------------------------------------------------------------
// Batching rAF con buffer swap preallocato
// ------------------------------------------------------------
const _bufferA = [];
const _bufferB = [];
let _activeBuffer = _bufferA;

const _flushState = { rafId: null, pageData: null };

function _takeBuffer() {
  const batch = _activeBuffer;
  _activeBuffer = (_activeBuffer === _bufferA) ? _bufferB : _bufferA;
  _activeBuffer.length = 0;
  return batch;
}

export function pushPointsToBatch(points) {
  for (let i = 0; i < points.length; i++) _activeBuffer.push(points[i]);
}

export function getPendingBatchPoints() {
  return _activeBuffer;
}

function _processPointerPoint(rawPoint, pageData) {
  if (state.pendingShape) return;
  if (!state.currentStroke || !state.isDrawing) return;
  const stroke = state.currentStroke;

  if (!stroke._stabilizer) {
    const firstPt = stroke.points[0] || rawPoint;
    const caps = getPenCapabilities();
    const profile = getDeviceProfile(state.platform?.family);
    stroke._stabilizer = createStrokeStabilizer(firstPt, {
      platform: state.platform.family,
      dtMsHint: caps.pointerMedianDtMs || caps.frameMedianDtMs,
      pressureTauMs: getAdaptivePressureTauMs(profile, caps)
    });
  }

  if (rawPoint.pointerType === 'pen' && !rawPoint._pressureFallback) {
    stroke._hasSeenRealPressure = true;
  }

  // iPadOS Apple Pencil a volte emette pressure=0 sul pointerdown iniziale prima
  // del primo valore reale su pointermove: sostituisce retroattivamente il fallback 0.28
  // per evitare il pallino spesso in testa ai tratti leggeri.
  if (stroke._pendingInitialPressure && rawPoint.pointerType === 'pen' && !rawPoint._pressureFallback) {
    const synCount = Math.min(stroke.points.length, stroke._syntheticPointCount || 1);
    for (let i = 0; i < synCount; i++) {
      stroke.points[i].pressure = rawPoint.pressure;
    }
    stroke._pendingInitialPressure = false;
    stroke._syntheticPointCount = 0;
    if (typeof stroke._stabilizer.seedInitialPressure === 'function') {
      stroke._stabilizer.seedInitialPressure(rawPoint.pressure);
    }
    seedLastValidPenPressure(rawPoint.pressure);
    if ((stroke._drawnIdx || 0) > 0) {
      stroke._needsOverlayRebase = true;
    } else if (stroke.points.length === 1 && pageData && pageData.overlayCtx) {
      stroke._initialDotDirty = true;
    }
  }

  const filt = stroke._stabilizer.filterPoint(rawPoint, {
    stabilization: state.stabilization,
    scale: viewport.scale,
    lazyString: stroke.lazyString !== undefined ? !!stroke.lazyString : !!state.lazyString
  });
  if (!filt.accepted) return;

  const prevSmoothed = stroke.points[stroke.points.length - 1];
  let speedPx = 0;
  if (prevSmoothed) {
    const dist = filt.distFromAccepted;
    const rawDt = filt.dtMs || 8.33;
    const instantSpeed = (dist / Math.max(2, rawDt)) * 16.67;
    const ema = stroke._emaSpeed !== undefined
      ? stroke._emaSpeed * 0.65 + instantSpeed * 0.35
      : instantSpeed;
    stroke._emaSpeed = ema;
    speedPx = ema;
  }
  if (rawPoint.timeStamp > 0) stroke._lastPointTs = rawPoint.timeStamp;

  const smoothedPoint = {
    x: filt.x,
    y: filt.y,
    pressure: rawPoint.pointerType === 'pen' ? filt.pressure : rawPoint.pressure,
    tiltX: rawPoint.tiltX,
    tiltY: rawPoint.tiltY,
    speed: speedPx,
    pointerType: rawPoint.pointerType
  };
  stroke.points.push(smoothedPoint);
  const profile = getDeviceProfile(state.platform?.family);
  const landingRadius = profile.input.landingStabilizePx || 0;
  if (landingRadius > 0 && stroke.points.length === 3) {
    const p0 = stroke.points[0];
    const p1 = stroke.points[1];
    const p2 = stroke.points[2];
    const d01 = fastHypot(p1.x - p0.x, p1.y - p0.y);
    const d12 = fastHypot(p2.x - p1.x, p2.y - p1.y);
    if (d01 > 0.05 && d01 <= landingRadius * 1.4 && d12 >= 3.0) {
      const dot = ((p1.x - p0.x) * (p2.x - p1.x) + (p1.y - p0.y) * (p2.y - p1.y)) / (d01 * d12);
      if (dot < 0.35) {
        const ux = (p2.x - p1.x) / d12;
        const uy = (p2.y - p1.y) / d12;
        const back = Math.min(1.0, d01 * 0.4);
        p0.x = p1.x - ux * back;
        p0.y = p1.y - uy * back;
        p0.pressure = p1.pressure;
        stroke._pathLen = fastHypot(p1.x - p0.x, p1.y - p0.y) + d12;
        stroke._needsOverlayRebase = true;
      }
    }
  }
  if (stroke._pendingInitialPressure && rawPoint.pointerType === 'pen' && rawPoint._pressureFallback) {
    stroke._syntheticPointCount = (stroke._syntheticPointCount || 1) + 1;
  }
  if (stroke._pathLen === undefined) stroke._pathLen = 0;
  if (stroke.points.length >= 2) {
    const prev = stroke.points[stroke.points.length - 2];
    stroke._pathLen += fastHypot(smoothedPoint.x - prev.x, smoothedPoint.y - prev.y);
  }

  // Aggiorna ancora "hold" solo se la punta filtrata si sposta oltre la tolleranza zoom-aware
  const holdTol = getHoldMoveTolerancePx(viewport.scale, state.platform?.family);
  if (stroke._holdAnchorX === undefined) {
    stroke._holdAnchorX = smoothedPoint.x;
    stroke._holdAnchorY = smoothedPoint.y;
    stroke._lastMoveTime = performance.now();
  } else {
    const hdx = smoothedPoint.x - stroke._holdAnchorX;
    const hdy = smoothedPoint.y - stroke._holdAnchorY;
    if (fastHypot(hdx, hdy) > holdTol) {
      stroke._holdAnchorX = smoothedPoint.x;
      stroke._holdAnchorY = smoothedPoint.y;
      stroke._lastMoveTime = performance.now();
      clearLineHoldTimer();
    }
  }

  if (state.scribbleMode) {
    drawScribbleSegment(pageData.overlayCtx, stroke,
                        pageData.overlayDpr || pageData.dpr);
  }
}

function _runPostBatchChecks(pageData) {
  if (!state.currentStroke || !state.isDrawing) {
    clearLineHoldTimer();
    return;
  }
  if (state.pendingShape) {
    clearLineHoldTimer();
    return;
  }
  const pts = state.currentStroke.points;
  if (pts.length === 0) return;
  checkForScribble(pageData);
  if (!state.currentStroke || !state.isDrawing || state.pendingShape || state.scribbleMode) {
    clearLineHoldTimer();
    return;
  }

  // Snap live dopo breve pausa con punta ferma:
  //   - linee dritte (4+ punti) con maniglie e snap H/V
  //   - forme geometriche (8+ punti): cerchi, ellissi, rettangoli, triangoli
  const minHoldPts = (state.snapLines !== false) ? 4 : 8;
  if (_hasHoldSnapEnabled() &&
      SHAPE_CAPABLE_TOOLS.includes(state.activeTool) &&
      pts.length >= minHoldPts) {
    if (_holdSnapTimer === null || _holdPageData !== pageData) {
      const stroke = state.currentStroke;
      const elapsed = performance.now() - (stroke._lastMoveTime || stroke.startTime || performance.now());
      const remaining = Math.max(16, HOLD_SNAP_DELAY_MS - elapsed);
      _armShapeHoldTimer(pageData, stroke, remaining);
    }
  } else {
    clearLineHoldTimer();
  }
}

function _allStrokePointsInRegion(pts, region) {
  if (!pts || !region) return false;
  for (let i = 0; i < pts.length; i++) {
    if (!isPointInsideHdRegion(pts[i], region, 0)) return false;
  }
  return true;
}

function _renderBatchTarget(pageData, drawnIdx) {
  if (!state.currentStroke) return;

  const stroke = state.currentStroke;
  const opacity = stroke.opacity != null ? stroke.opacity : 1.0;

  let useHdLive = Boolean(
    stroke._useHdLive &&
    pageData._hdLiveCanvas &&
    pageData._hdLiveCtx &&
    pageData._hdRegion &&
    pageData._hdLiveActive
  );
  if (useHdLive && !_allStrokePointsInRegion(stroke.points, pageData._hdRegion)) {
    // Fallback pulito sull'overlay full-page se il tratto supera il buffer HD
    releaseHdLiveSurface(pageData);
    stroke._useHdLive = false;
    stroke._prevOverlayBBox = null;
    useHdLive = false;
    drawnIdx = 0;
  }

  const oc = useHdLive ? pageData._hdLiveCanvas : pageData.overlayCanvas;
  const targetCtx = useHdLive ? pageData._hdLiveCtx : pageData.overlayCtx;
  const dpr = useHdLive ? pageData._hdRegion.dpr : (pageData.overlayDpr || pageData.dpr);
  const offsetX = useHdLive ? pageData._hdRegion.x : 0;
  const offsetY = useHdLive ? pageData._hdRegion.y : 0;

  if (oc) {
    oc.style.opacity = opacity < 1.0 ? String(opacity) : '';
    oc.style.mixBlendMode = stroke.tool === 'highlighter'
      ? (state.isDarkMode ? 'screen' : 'multiply')
      : '';
  }

  const profile = getDeviceProfile(state.platform?.family);
  if (shouldRedrawActiveStrokeOverlay(stroke, profile.rendering, 0)) {
    const rawBBox = oc && targetCtx ? getRawStrokeBBox(stroke) : null;
    if (rawBBox) {
      const pad = Math.max(24, sliderToBaseSize(stroke.size) * 3.5 + 16);
      const prevBox = stroke._prevOverlayBBox;
      const cMinX = prevBox ? Math.min(prevBox.minX, rawBBox.minX - pad) : (rawBBox.minX - pad);
      const cMinY = prevBox ? Math.min(prevBox.minY, rawBBox.minY - pad) : (rawBBox.minY - pad);
      const cMaxX = prevBox ? Math.max(prevBox.maxX, rawBBox.maxX + pad) : (rawBBox.maxX + pad);
      const cMaxY = prevBox ? Math.max(prevBox.maxY, rawBBox.maxY + pad) : (rawBBox.maxY + pad);
      const px0 = Math.max(0, Math.floor((cMinX - offsetX) * dpr));
      const py0 = Math.max(0, Math.floor((cMinY - offsetY) * dpr));
      const px1 = Math.min(oc.width, Math.ceil((cMaxX - offsetX) * dpr));
      const py1 = Math.min(oc.height, Math.ceil((cMaxY - offsetY) * dpr));
      const dirtyW = px1 > px0 ? (px1 - px0) : 0;
      const dirtyH = py1 > py0 ? (py1 - py0) : 0;
      const dirtyPixels = dirtyW * dirtyH;
      if (shouldRedrawActiveStrokeOverlay(stroke, profile.rendering, dirtyPixels)) {
        if (dirtyW > 0 && dirtyH > 0) {
          targetCtx.save();
          targetCtx.setTransform(1, 0, 0, 1, 0, 0);
          targetCtx.clearRect(px0, py0, dirtyW, dirtyH);
          targetCtx.restore();
        }
        setNonEnumerable(stroke, '_prevOverlayBBox', {
          minX: rawBBox.minX - pad,
          minY: rawBBox.minY - pad,
          maxX: rawBBox.maxX + pad,
          maxY: rawBBox.maxY + pad
        });
        targetCtx.save();
        targetCtx.setTransform(dpr, 0, 0, dpr, -offsetX * dpr, -offsetY * dpr);
        renderFullStroke(targetCtx, stroke, isPaperDark(state.isDarkMode, state.paperColor), null, { opaqueStroke: true });
        targetCtx.restore();
        stroke._drawnIdx = stroke.points.length;
        return;
      }
    }
  }
  drawIncrementalBatch(targetCtx, stroke, drawnIdx, dpr, offsetX, offsetY);
  stroke._drawnIdx = stroke.points.length;
}

export function scheduleFlush(pageData) {
  _flushState.pageData = pageData;
  if (_activeBuffer.length >= MAX_BATCH_POINTS) {
    if (_flushState.rafId !== null) { cancelAnimationFrame(_flushState.rafId); _flushState.rafId = null; }
    _doFlush(); return;
  }
  if (_flushState.rafId !== null) return;
  _flushState.rafId = requestAnimationFrame(_doFlush);
}

let _lastRafFrameTs = 0;

function _flushOverlayForActiveStroke(pageData, drawnIdx) {
  const stroke = state.currentStroke;
  if (!stroke || !state.isDrawing || state.pendingShape || state.scribbleMode) return;
  if (stroke.points.length >= 2) {
    if (stroke._needsOverlayRebase) {
      stroke._needsOverlayRebase = false;
      stroke._initialDotDirty = false;
      stroke._dashOffset = null;
      const keepHd = stroke._useHdLive && pageData._hdLiveActive && pageData._hdLiveCtx;
      if (keepHd) {
        const c = pageData._hdLiveCanvas;
        pageData._hdLiveCtx.save();
        pageData._hdLiveCtx.setTransform(1, 0, 0, 1, 0, 0);
        pageData._hdLiveCtx.clearRect(0, 0, c.width, c.height);
        pageData._hdLiveCtx.restore();
      } else {
        clearOverlay(pageData);
      }
      drawnIdx = 0;
    }
    _renderBatchTarget(pageData, drawnIdx);
  } else if (stroke._initialDotDirty && pageData.overlayCtx) {
    stroke._initialDotDirty = false;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const keepHd = stroke._useHdLive && pageData._hdLiveActive && pageData._hdLiveCtx && pageData._hdRegion;
    if (keepHd) {
      const c = pageData._hdLiveCanvas;
      pageData._hdLiveCtx.save();
      pageData._hdLiveCtx.setTransform(1, 0, 0, 1, 0, 0);
      pageData._hdLiveCtx.clearRect(0, 0, c.width, c.height);
      pageData._hdLiveCtx.restore();
      renderStrokeDot(pageData._hdLiveCtx, pageData._hdRegion.dpr, stroke, inkDark, {
        applyHighlighterComposite: false,
        offsetX: pageData._hdRegion.x,
        offsetY: pageData._hdRegion.y
      });
    } else {
      clearOverlay(pageData);
      const overlayDpr = pageData.overlayDpr || pageData.dpr || 1;
      renderStrokeDot(pageData.overlayCtx, overlayDpr, stroke, inkDark, { applyHighlighterComposite: false });
    }
    stroke._needsOverlayRebase = true;
  }
}

function _doFlush(rafTs = 0) {
  _flushState.rafId = null;
  if (Number.isFinite(rafTs) && rafTs > 0) {
    if (_lastRafFrameTs > 0) {
      recordDisplayFrameInterval(rafTs - _lastRafFrameTs);
    }
    _lastRafFrameTs = rafTs;
  }
  const pageData = _flushState.pageData;
  const batch = _takeBuffer();
  _flushState.pageData = null;
  try {
    if (!pageData || batch.length === 0) return;
    if (!state.currentStroke || !state.isDrawing) return;
    if (state.pendingShape) return;
    clearPredictions(pageData);

    const drawnIdx = state.currentStroke._drawnIdx || 0;

    for (const rawPoint of batch) {
      if (state.pendingShape) break;
      if (!state.currentStroke || !state.isDrawing) break;
      _processPointerPoint(rawPoint, pageData);
    }

    _flushOverlayForActiveStroke(pageData, drawnIdx);

    _runPostBatchChecks(pageData);
  } finally {
    batch.length = 0;
    resetPointPool();
  }
}

export function cancelFlush() {
  clearLineHoldTimer();
  if (_flushState.rafId !== null) { cancelAnimationFrame(_flushState.rafId); _flushState.rafId = null; }
  _activeBuffer.length = 0;
  _flushState.pageData = null;
  resetPointPool();
}

export function forceFlushNow(pageData) {
  if (_flushState.rafId !== null) { cancelAnimationFrame(_flushState.rafId); _flushState.rafId = null; }
  const batch = _takeBuffer();
  _flushState.pageData = null;
  try {
    if (!pageData || batch.length === 0) return;
    if (!state.currentStroke || !state.isDrawing) return;
    if (state.pendingShape) return;

    const drawnIdx = state.currentStroke._drawnIdx || 0;

    for (const rawPoint of batch) {
      if (state.pendingShape) break;
      if (!state.currentStroke || !state.isDrawing) break;
      _processPointerPoint(rawPoint, pageData);
    }

    _flushOverlayForActiveStroke(pageData, drawnIdx);

    if (!state.currentStroke || !state.isDrawing) return;
    checkForScribble(pageData);
  } finally {
    batch.length = 0;
    resetPointPool();
  }
}

export {
  isPredictionSupported,
  drawPredictions,
  warmDelegatedInkPresenter,
  presentDelegatedInkPoint
};