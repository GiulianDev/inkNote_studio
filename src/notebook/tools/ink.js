/**
 * @module features/tools/ink
 *
 * TOOL INK — pen / pencil / marker / highlighter unificati.
 */

import { state, viewport } from '../../shared/core/state.js';
import {
  getDeviceProfile,
  getPenCapabilities
} from '../platform/profiles/index.js';
import { SHAPE_CAPABLE_TOOLS, isPaperDark, sliderToBaseSize } from '../render/canvas-helpers.js';
import { emit } from '../../shared/core/events.js';
import { showToast } from '../../shared/ui-components/toast.js';
import {
  drawDotOnly,
  renderFullStroke,
  renderStrokeDot,
  getStrokeSmoothness,
  invalidateStrokeRenderVectors
} from '../render/stroke-renderer.js';
import {
  clearOverlay,
  markOverlayDirty,
  shouldRebaseAfterInitialDot,
  trackOverlayDirtyPoints,
  clearCommittedStrokeOverlay
} from '../render/canvas-overlay.js';
import {
  redrawPageCanvas,
  renderStrokeOntoHdRegion
} from '../render/render.js';
import {
  getStrokeBBox,
  invalidateStrokePacked,
  setNonEnumerable
} from '../render/stroke-geometry.js';
import { invalidateStrokeBitmap, isStrokeCacheable } from '../render/stroke-cache.js';
import {
  isSmoothWorkerAvailable,
  schedulePostSmoothStrokeInWorker,
  schedulePagePrewarmInWorker
} from '../render/render-worker-client.js';
import { acquireHdLiveSurface } from '../render/hd-zoom.js';
import { isPointInsideHdRegion } from '../render/hd-zoom-helpers.js';
import { renderPendingShapeOnOverlay } from './shapes/shape-preview.js';
import { clearPredictions } from '../render/prediction.js';
import {
  finalizePendingShape, applyAngleSnap,
  detectReleaseShapeOrSymbol, trySnapHighlighter,
  scaleShapePointsFromCenter
} from './shapes/shapes.js';
import {
  getPressureParams,
  cloneInkParams,
  createPressureSmoother,
  resolvePressureNormalizationContext
} from './ink/pen-style.js';
import {
  getZoomAwareDedupMinDistPx,
  shouldDiscardDedupPoint
} from './filters/dedup.js';
import {
  createStrokeStabilizer,
  shouldSuspendPredictionForLazyString
} from './filters/live-stabilizer.js';
import { finalizeScribble } from './scribble.js';
import { pushHistory } from '../history/history.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import {
  getCanvasCoords, getCanvasRect, resetLastValidPenPressure, seedLastValidPenPressure
} from './pointer-utils.js';
import { fastHypot } from '../../shared/core/helpers.js';
import {
  pushPointsToBatch, getPendingBatchPoints, scheduleFlush,
  isPredictionSupported, drawPredictions, clearLineHoldTimer
} from './tool-shared.js';
import {
  extractPointerEventsBatch,
  filterUnseenPointerMoveEvents,
  markRawPointerUpdateProcessed
} from './raw-pointer-helpers.js';

function _ensureStrokePressureContext(stroke, preloadedParams = null, preloadedCaps = null) {
  const params = preloadedParams || getPressureParams();
  const caps = preloadedCaps || getPenCapabilities();
  const adaptivePressure = state.settings?.adaptivePressure !== false;
  const plat = state.platform.family;
  const sens = params.sensitivity;
  const existing = stroke?._pressureNormCtx;
  if (existing &&
      existing._capsRef === caps &&
      existing.sensitivity === sens &&
      existing.platform === plat &&
      existing.adaptivePressure === adaptivePressure) {
    return existing;
  }
  const resolved = resolvePressureNormalizationContext({
    platform: plat,
    sensitivity: sens,
    hasDynamicPressure: caps.hasDynamicPressure,
    observedPressureMin: caps.pressureMin,
    observedPressureMax: caps.pressureMax,
    adaptivePressure,
    capsRef: caps,
    target: existing || {}
  });
  if (stroke && !existing) {
    setNonEnumerable(stroke, '_pressureNormCtx', resolved);
  }
  return resolved;
}

export function beginInkStroke(point, pageData = null) {
  clearLineHoldTimer();
  resetLastValidPenPressure();
  const hasSyntheticInitial = point.pointerType === 'pen' && !!point._pressureFallback;
  if (point.pointerType === 'pen' && !hasSyntheticInitial) {
    seedLastValidPenPressure(point.pressure);
  }
  const now = performance.now();
  const startInkParams = getPressureParams();
  const startCaps = getPenCapabilities();
  const initialPt = {
    x: point.x, y: point.y, pressure: point.pressure,
    tiltX: point.tiltX, tiltY: point.tiltY, speed: 0, pointerType: point.pointerType,
    timeStamp: point.timeStamp || 0
  };
  state.currentStroke = {
    tool: state.activeTool,
    color: state.currentColor,
    size: state.strokeWidth,
    opacity: state.currentOpacity != null ? state.currentOpacity : 1.0,
    style: state.currentStyle || 'solid',
    stabilization: state.stabilization,
    lazyString: !!state.lazyString,
    pressureSmoothing: state.pressureSmoothing ?? 0,
    smoothing: state.smoothing,
    smoothingAlgorithm: state.smoothingAlgorithm || 'auto',
    captureScale: viewport.scale || 1.0,
    inkParams: cloneInkParams(startInkParams),
    startTime: now,
    _lastMoveTime: now,
    _holdAnchorX: point.x,
    _holdAnchorY: point.y,
    _pendingInitialPressure: hasSyntheticInitial,
    _hasSeenRealPressure: point.pointerType === 'pen' && !hasSyntheticInitial,
    _syntheticPointCount: hasSyntheticInitial ? 1 : 0,
    _needsOverlayRebase: false,
    _pressureSmoother: createPressureSmoother(initialPt.pressure, {
      initialTimeStamp: initialPt.timeStamp,
      dtMsHint: startCaps.pointerMedianDtMs || startCaps.frameMedianDtMs
    }),
    _stabilizer: createStrokeStabilizer(initialPt, {
      platform: state.platform.family,
      dtMsHint: startCaps.pointerMedianDtMs || startCaps.frameMedianDtMs
    }),
    _drawnIdx: 0,
    _lastSnapCheck: 0,
    points: [{
      x: point.x, y: point.y, pressure: point.pressure,
      tiltX: point.tiltX, tiltY: point.tiltY, speed: 0, pointerType: point.pointerType,
      timeStamp: point.timeStamp || 0
    }]
  };
  _ensureStrokePressureContext(state.currentStroke, startInkParams, startCaps);

  if (pageData && pageData.overlayCtx) {
    const stroke = state.currentStroke;
    const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const hdLive = (pageData._hdCtx && pageData._hdRegion && isPointInsideHdRegion(point, pageData._hdRegion, -2))
      ? acquireHdLiveSurface(pageData)
      : null;

    if (hdLive && hdLive.ctx && hdLive.canvas) {
      stroke._useHdLive = true;
      hdLive.canvas.style.opacity = opacity < 1.0 ? String(opacity) : '';
      hdLive.canvas.style.mixBlendMode = stroke.tool === 'highlighter'
        ? (state.isDarkMode ? 'screen' : 'multiply')
        : '';
      renderStrokeDot(hdLive.ctx, hdLive.region.dpr, stroke, inkDark, {
        applyHighlighterComposite: false,
        applyOpacity: false,
        offsetX: hdLive.region.x,
        offsetY: hdLive.region.y
      });
      trackOverlayDirtyPoints(stroke, stroke.points, { target: 'hd' });
    } else {
      stroke._useHdLive = false;
      const oc = pageData.overlayCanvas;
      if (oc) {
        oc.style.opacity = opacity < 1.0 ? String(opacity) : '';
        oc.style.mixBlendMode = stroke.tool === 'highlighter'
          ? (state.isDarkMode ? 'screen' : 'multiply')
          : '';
      }
      const overlayDpr = pageData.overlayDpr || pageData.dpr || 1;
      renderStrokeDot(pageData.overlayCtx, overlayDpr, stroke, inkDark, {
        applyHighlighterComposite: false,
        applyOpacity: false
      });
      markOverlayDirty(pageData);
      trackOverlayDirtyPoints(stroke, stroke.points, { target: 'overlay' });
    }
    stroke._needsOverlayRebase = shouldRebaseAfterInitialDot(stroke);
  }
}

export function moveInkStroke(pageData, e, { fromRawUpdate = false } = {}) {
  if (state.pendingShape) {
    if (fromRawUpdate) return;
    const rawPoint = getCanvasCoords(e, pageData.canvas);
    const ps = state.pendingShape;
    if (Array.isArray(ps.basePoints) && ps.center && ps.holdAnchor) {
      const dragDeadzone = 10 / Math.max(0.25, viewport.scale);
      const dragDist = Math.hypot(rawPoint.x - ps.holdAnchor.x, rawPoint.y - ps.holdAnchor.y);
      if (dragDist >= dragDeadzone) {
        const baseR = Math.max(12, Math.hypot(ps.holdAnchor.x - ps.center.x, ps.holdAnchor.y - ps.center.y));
        const currR = Math.hypot(rawPoint.x - ps.center.x, rawPoint.y - ps.center.y);
        const factor = Math.max(0.25, Math.min(4.0, currR / baseR));
        ps.points = scaleShapePointsFromCenter(ps.basePoints, ps.center, factor);
        clearOverlay(pageData);
        renderPendingShapeOnOverlay(pageData);
      }
      return;
    }
    if (ps.start && ps.end) {
      if (ps.activeHandle === 'end') {
        const snapRes = applyAngleSnap(ps.start, rawPoint, ps._snapAxis, ps._snapRejected);
        ps.end = { x: snapRes.x, y: snapRes.y, pressure: 0.5 };
        ps._snapAxis = snapRes.axis;
        ps._snapRejected = snapRes.rejected;
      } else {
        const snapRes = applyAngleSnap(ps.end, rawPoint, ps._snapAxis, ps._snapRejected);
        ps.start = { x: snapRes.x, y: snapRes.y, pressure: 0.5 };
        ps._snapAxis = snapRes.axis;
        ps._snapRejected = snapRes.rejected;
      }
      clearOverlay(pageData);
      renderPendingShapeOnOverlay(pageData);
    }
    return;
  }

  if (!state.currentStroke) return;
  const rawEvents = extractPointerEventsBatch(e);
  const events = fromRawUpdate
    ? rawEvents
    : filterUnseenPointerMoveEvents(rawEvents, state.currentStroke);

  if (fromRawUpdate) {
    markRawPointerUpdateProcessed(state.currentStroke, rawEvents, e);
  }

  let cachedProfile = null;
  let cachedCaps = null;
  let cachedPressureCtx = null;

  if (events.length > 0) {
    cachedProfile = getDeviceProfile(state.platform?.family);
    cachedCaps = getPenCapabilities();
    const minDist = getZoomAwareDedupMinDistPx(cachedProfile, {
      refreshTier: cachedCaps.refreshTier,
      scale: viewport.scale
    });

    const strokePts = state.currentStroke.points;
    const lastStrokePt = strokePts && strokePts.length > 0 ? strokePts[strokePts.length - 1] : null;
    const pending = getPendingBatchPoints();
    cachedPressureCtx = _ensureStrokePressureContext(state.currentStroke, null, cachedCaps);
    const points = [];
    for (const ev of events) {
      const pt = getCanvasCoords(ev, pageData.canvas, e.pointerType, cachedPressureCtx);
      if (pt.pointerType === 'pen' && !pt._pressureFallback) {
        state.currentStroke._hasSeenRealPressure = true;
      }
      if (minDist > 0) {
        if (points.length > 0) {
          if (shouldDiscardDedupPoint(points[points.length - 1], pt, minDist)) {
            continue;
          }
        } else if (pending.length > 0 && !(state.currentStroke._pendingInitialPressure && !pt._pressureFallback)) {
          if (shouldDiscardDedupPoint(pending[pending.length - 1], pt, minDist)) {
            continue;
          }
        } else if (lastStrokePt && !(state.currentStroke._pendingInitialPressure && !pt._pressureFallback)) {
          if (shouldDiscardDedupPoint(lastStrokePt, pt, minDist)) {
            continue;
          }
        }
      }
      points.push(pt);
    }
    if (points.length > 0) {
      pushPointsToBatch(points);
      scheduleFlush(pageData);
    }
  }

  if (e.pointerType === 'pen' && !state.scribbleMode) {
    if (
      fromRawUpdate ||
      (state.lazyString && shouldSuspendPredictionForLazyString(state.stabilization, viewport.scale, state.platform?.family))
    ) {
      if (!fromRawUpdate && pageData._lastPredBBox) {
        clearPredictions(pageData);
      }
      return;
    }

    const predicted = isPredictionSupported(e) ? e.getPredictedEvents() : null;
    const pending = getPendingBatchPoints();
    const latestStrokePt = state.currentStroke?.points?.length
      ? state.currentStroke.points[state.currentStroke.points.length - 1]
      : null;
    const hasPredicted = Array.isArray(predicted) && predicted.length > 0;
    const hasVisibleBridge = pending.length > 0 &&
      latestStrokePt &&
      (pending.length >= 2 ||
        fastHypot(pending[pending.length - 1].x - latestStrokePt.x, pending[pending.length - 1].y - latestStrokePt.y) >= 0.75);
    if (hasPredicted || hasVisibleBridge) {
      const rect = getCanvasRect(pageData.canvas);
      drawPredictions(pageData, hasPredicted ? predicted : [], rect, pending, {
        profile: cachedProfile,
        caps: cachedCaps,
        pressureCtx: cachedPressureCtx || state.currentStroke._pressureNormCtx || null,
        scale: viewport.scale
      });
    } else if (pageData._lastPredBBox) {
      clearPredictions(pageData);
    }
  }
}

export function endInkStroke(pageData) {
  clearLineHoldTimer();

  if (!pageData || !pageData.canvas) {
    state.currentStroke = null;
    return 'aborted';
  }

  if (state.pendingShape) {
    finalizePendingShape();
    return 'pendingShape';
  }

  if (state.scribbleMode) {
    finalizeScribble(pageData);
    state.currentStroke = null;
    return 'scribble';
  }

  if (!state.currentStroke || state.currentStroke.points.length < 1) {
    state.currentStroke = null;
    return 'empty';
  }

  const stroke = state.currentStroke;
  const pts = stroke.points;

  if (stroke.lazyString && pts.length >= 2 && stroke._stabilizer && typeof stroke._stabilizer.flushTail === 'function') {
    const tailPts = stroke._stabilizer.flushTail({
      lazyString: true,
      stabilization: stroke.stabilization != null ? stroke.stabilization : state.stabilization,
      scale: viewport.scale,
      speedPx: stroke._emaSpeed || pts[pts.length - 1].speed || 0,
      prevPoint: pts[pts.length - 2],
      lastPressure: pts[pts.length - 1].pressure
    });
    for (let i = 0; i < tailPts.length; i++) {
      pts.push(tailPts[i]);
    }
  }

  const extraStrokes = [];
  let snapped = false;
  if (pts.length > 2) {
    if (state.activeTool === 'highlighter') {
      if (state.snapShapes && trySnapHighlighter(stroke)) {
        showToast('Evidenziatore raddrizzato', '🖍️');
        snapped = true;
      }
    } else if (SHAPE_CAPABLE_TOOLS.includes(state.activeTool)) {
      if (detectReleaseShapeOrSymbol(stroke, pageData, extraStrokes)) {
        snapped = true;
      }
    }
  }

  const shouldOffloadSmooth = (
    !snapped &&
    stroke.tool !== 'highlighter' &&
    (!stroke.style || stroke.style === 'solid') &&
    pts.length >= 4 &&
    getStrokeSmoothness(stroke) > 0.005 &&
    isSmoothWorkerAvailable()
  );

  if (shouldOffloadSmooth) {
    setNonEnumerable(stroke, '_postSmoothPending', true);
  }

  pageData.strokes.push(stroke);
  for (let i = 0; i < extraStrokes.length; i++) {
    pageData.strokes.push(extraStrokes[i]);
  }
  _renderFinalStroke(pageData, stroke, snapped);
  for (let i = 0; i < extraStrokes.length; i++) {
    _renderFinalStroke(pageData, extraStrokes[i], true);
  }
  if (!state.pendingShape && !(state.selectedStrokes && state.selectedStrokes.length > 0)) {
    clearCommittedStrokeOverlay(pageData, stroke, extraStrokes);
  }
  clearPredictions(pageData, true);
  scheduleSave({ pageId: pageData.pageId });
  pushHistory();
  emit('ink:color-used', { color: stroke.color, tool: stroke.tool });
  state.currentStroke = null;

  const prewarmInkDark = isPaperDark(state.isDarkMode, state.paperColor);
  let hasCacheableNewStroke = isStrokeCacheable(stroke);
  if (!hasCacheableNewStroke) {
    for (let i = 0; i < extraStrokes.length; i++) {
      if (isStrokeCacheable(extraStrokes[i])) {
        hasCacheableNewStroke = true;
        break;
      }
    }
  }

  if (shouldOffloadSmooth) {
    const origLen = pts.length;
    const origX0 = pts[0].x;
    const origY0 = pts[0].y;
    schedulePostSmoothStrokeInWorker(stroke).then((res) => {
      setNonEnumerable(stroke, '_postSmoothPending', false);
      if (!pageData || !Array.isArray(pageData.strokes) || !pageData.strokes.includes(stroke)) return;
      if (!stroke.points || stroke.points.length !== origLen) return;
      if (stroke.points[0]?.x !== origX0 || stroke.points[0]?.y !== origY0) return;

      if (res && Array.isArray(res.points)) {
        setNonEnumerable(stroke, '_postSmoothCache', {
          key: res.cacheKey,
          points: res.points
        });
      }
      invalidateStrokeBitmap(stroke);
      invalidateStrokePacked(stroke);
      invalidateStrokeRenderVectors(stroke);
      const pad = Math.max(28, Math.ceil(sliderToBaseSize(stroke.size) * 4 + 14));
      const dirtyRect = getStrokeBBox(stroke, pad);
      if (dirtyRect && pageData.ctx && pageData.canvas) {
        redrawPageCanvas(pageData, state.isDarkMode, { dirtyRect, skipCacheBuild: true });
      }
      if (hasCacheableNewStroke) {
        schedulePagePrewarmInWorker(pageData, {
          dpr: pageData.dpr || 1,
          inkDark: isPaperDark(state.isDarkMode, state.paperColor),
          delayMs: 180
        });
      }
    }).catch(() => {
      setNonEnumerable(stroke, '_postSmoothPending', false);
      if (hasCacheableNewStroke && pageData && Array.isArray(pageData.strokes) && pageData.strokes.includes(stroke)) {
        schedulePagePrewarmInWorker(pageData, {
          dpr: pageData.dpr || 1,
          inkDark: isPaperDark(state.isDarkMode, state.paperColor),
          delayMs: 180
        });
      }
    });
  } else if (hasCacheableNewStroke) {
    schedulePagePrewarmInWorker(pageData, {
      dpr: pageData.dpr || 1,
      inkDark: prewarmInkDark,
      delayMs: 180
    });
  }

  return 'ink';
}

function _renderFinalStroke(pageData, stroke, _snapped) {
  if (pageData.overlayCanvas) {
    pageData.overlayCanvas.style.opacity = '';
    pageData.overlayCanvas.style.mixBlendMode = '';
  }

  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);

  if (stroke.tool === 'highlighter' && pageData.ctx && pageData.canvas) {
    const pad = Math.max(28, Math.ceil(sliderToBaseSize(stroke.size) * 4 + 14));
    const dirtyRect = getStrokeBBox(stroke, pad);
    if (dirtyRect) {
      redrawPageCanvas(pageData, state.isDarkMode, { dirtyRect, skipCacheBuild: true });
      return;
    }
  }

  // Disegno diretto sul canvas principale in un'unica passata immediata
  // (popola anche _renderVectorsCache riusabile sul layer HD); la rasterizzazione
  // di _cacheCanvas avviene in background su render.worker.js 180 ms dopo pointerup.
  const pctx = pageData.ctx;
  const dpr = pageData.dpr || 1;
  if (pctx) {
    pctx.save();
    pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (stroke.points.length === 1) {
      drawDotOnly(pageData, stroke);
    } else {
      renderFullStroke(pctx, stroke, inkDark);
    }
    pctx.restore();
  }
  if (pageData._hdCtx && pageData._hdRegion) {
    renderStrokeOntoHdRegion(pageData, stroke, state.isDarkMode);
  }
}