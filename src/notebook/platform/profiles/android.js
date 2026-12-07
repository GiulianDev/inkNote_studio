/**
 * @module notebook/platform/profiles/android
 *
 * Profilo Android / Chrome / WebView tarato per tablet e stilo attivi (S Pen, USI, MPP):
 *   - Rendering incrementale unificato per live ink + tratto finale unificato + smoothPressurePass
 *   - Deduplica sub-pixel per stili 240/360 Hz (S Pen) adattiva allo zoom e 120 Hz
 *   - HiDPI sbloccato per overlay e zoom (display Android 2x–2.6x)
 *   - Stabilizzazione d'atterraggio, cattura filtrata di `pointerup` e pulizia micro-ganci
 *   - Riconoscimento forme migliorato (rettangoli ruotati, ellissi orientate, taglio coda)
 */

import {
  cleanStylusReleasePoints,
  cleanStylusShapePoints,
  cleanStylusLinePoints,
  shouldCaptureStylusPointerUpEndpoint
} from './stroke-cleaners.js';

export function cleanAndroidReleasePoints(rawPoints, tailTrimRadius = 6.0) {
  return cleanStylusReleasePoints(rawPoints, tailTrimRadius);
}

export function cleanAndroidShapePoints(rawPoints, tailTrimRadius = 9.5) {
  return cleanStylusShapePoints(rawPoints, tailTrimRadius);
}

export function cleanAndroidLinePoints(rawPoints, tailTrimRadius = 7.0) {
  return cleanStylusLinePoints(rawPoints, tailTrimRadius);
}

export const androidProfile = Object.freeze({
  family: 'android',

  pressure: Object.freeze({
    baseGain: 1.12,
    zeroPressureFallback: 0.28,
    minRenderWidthPx: 0.25
  }),

  input: Object.freeze({
    dropZeroPressureUnpressedMove: true,
    capturePointerUpEndpoint: true,
    dedupCoalescedMinDistPx: 0.85,
    landingStabilizePx: 2.0,
    shouldIgnoreUnpressedPenMove(e) {
      return Boolean(e && e.pointerType === 'pen' && e.buttons === 0 && !(e.pressure > 0));
    },
    shouldCapturePointerUpEndpoint(e, prevPt, lastPt, upPt) {
      return shouldCaptureStylusPointerUpEndpoint(e, prevPt, lastPt, upPt);
    }
  }),

  stabilizer: Object.freeze({
    defaultDtMs: 16.67,
    gaussianBlendScale: 0.90,
    gaussianShiftScale: 1.0,
    pressureTauMs: 0,
    minDeadzonePx: 0,
    restDeadzoneMinPx: 1.38,
    holdToleranceMinPx: 9.5
  }),

  rendering: Object.freeze({
    alwaysJoinThinSegments: true,
    jointMinWidthThresholdPx: 0,
    useContinuousRibbon: false,
    redrawActiveStrokeOnOverlay: false,
    nibTangentMinSpanPx: 5,
    smoothPressurePass: true,
    scratchMaxDim: 3200,
    maxOverlayDpr: 2.5,
    maxZoomDprBoost: 1.65,
    maxRenderDpr: 3.6,
    predictionDpr: 1,
    adjustSegmentSteps(baseSteps, segLen, smoothness) {
      if (baseSteps <= 1) return 1;
      const s = smoothness == null ? 0.5 : smoothness;
      if (s > 0.70 && segLen > 34) {
        return 5;
      }
      return baseSteps;
    }
  }),

  recognition: Object.freeze({
    cleanReleasePoints: cleanAndroidReleasePoints,
    cleanLinePoints: cleanAndroidLinePoints,
    cleanShapePoints: cleanAndroidShapePoints,
    shapeDetection: 'ios-istraw-rdp',
    releaseTailTrimRadius: 6.0,
    lineHold: Object.freeze({
      minChordLen: 42,
      minPathRatio: 0.91,
      maxRmsBase: 3.0,
      maxRmsFactor: 0.028,
      minTailCos: 0.62,
      signHysteresis: 2.8,
      tailTrimRadius: 7.5
    }),
    lineAuto: Object.freeze({
      minChordLen: 78,
      minPathRatio: 0.984,
      maxRmsBase: 1.3,
      maxRmsFactor: 0.008,
      maxPerpBase: 2.5,
      maxPerpFactor: 0.015,
      minEndCos: 0.92,
      axisSnapDeg: 2.8,
      maxSignChangesDivisor: 105,
      tailTrimRadius: 7.0
    })
  })
});
