/**
 * @module features/render/canvas-overlay
 *
 * Helper condivisi di pulizia per il canvas overlay della pagina
 * e tracciamento incrementale del bounding box sporco.
 */

import { setNonEnumerable } from '../../shared/core/helpers.js';
import { sliderToBaseSize } from './canvas-helpers.js';
import { getRawStrokeBBox, mergeDirtyBBox } from './stroke-geometry.js';
import { releaseHdLiveSurface } from './hd-zoom.js';

export function markOverlayDirty(pageData) {
  if (pageData) pageData._overlayDirty = true;
}

/**
 * Stabilisce se il punto iniziale disegnato al `pointerdown` da `renderStrokeDot`
 * richieda davvero di pulire e ridisegnare da `drawnIdx = 0` al primo movimento.
 *
 * - `pencil` disegna grafite/scaglie semitrasparenti direttamente su `overlayCtx`:
 *   senza rebase `p0` verrebbe sommato in alpha.
 * - tratti tratteggiati/punteggiati (non highlighter) usano un punto pieno in
 *   attesa del tracciato tratteggiato.
 * - `marker`, `pen`, `highlighter` solidi usano `source-over` opaco su overlay
 *   (opacità e blend gestiti via CSS sul canvas), quindi non richiedono rebase
 *   salvo modifiche retroattive a `p0` (`_pendingInitialPressure` / `landingStabilizePx`).
 */
export function shouldRebaseAfterInitialDot(stroke) {
  if (!stroke) return false;
  if (stroke.tool === 'pencil') return true;
  if (stroke.tool !== 'highlighter' && stroke.style && stroke.style !== 'solid') return true;
  return false;
}

/**
 * Calcola un padding prudenziale in coordinate logiche A4 che copre l'intero
 * spessore massimo possibile del tratto (pressione massima, tilt, grafite/evidenziatore).
 */
export function computeOverlayStrokeDirtyPad(stroke) {
  const baseSize = sliderToBaseSize(stroke?.size != null ? stroke.size : 4);
  const heavyMul = stroke?.inkParams?.heavyMul || 3.5;
  return Math.max(28, Math.ceil(baseSize * Math.max(4.5, heavyMul * 2.8) + 18));
}

function _expandDirtyBoxWithPoints(acc, points, pad, fromIdx = 0) {
  if (!Array.isArray(points) || points.length === 0) return acc;
  const start = Math.max(0, fromIdx | 0);
  if (start >= points.length) return acc;

  let minX = acc ? acc.minX : Infinity;
  let maxX = acc ? acc.maxX : -Infinity;
  let minY = acc ? acc.minY : Infinity;
  let maxY = acc ? acc.maxY : -Infinity;

  for (let i = start; i < points.length; i++) {
    const p = points[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const x0 = p.x - pad;
    const x1 = p.x + pad;
    const y0 = p.y - pad;
    const y1 = p.y + pad;
    if (x0 < minX) minX = x0;
    if (x1 > maxX) maxX = x1;
    if (y0 < minY) minY = y0;
    if (y1 > maxY) maxY = y1;
  }

  if (!Number.isFinite(minX)) return acc;
  if (acc) {
    acc.minX = minX;
    acc.maxX = maxX;
    acc.minY = minY;
    acc.maxY = maxY;
    return acc;
  }
  return { minX, maxX, minY, maxY };
}

/**
 * Espande il bounding box sporco accumulato dello stroke su `overlay` o `hd`.
 */
export function trackOverlayDirtyPoints(stroke, points, { target = 'overlay', fromIdx = 0 } = {}) {
  if (!stroke || !Array.isArray(points) || points.length === 0) return null;
  const pad = computeOverlayStrokeDirtyPad(stroke);
  const prop = target === 'hd' ? '_hdDirtyBBox' : '_overlayDirtyBBox';
  const next = _expandDirtyBoxWithPoints(stroke[prop] || null, points, pad, fromIdx);
  if (next && stroke[prop] !== next) {
    setNonEnumerable(stroke, prop, next);
  }
  return next;
}

export function clearOverlayBBox(pageData, bbox, { resetStyles = true } = {}) {
  if (!pageData || !pageData.overlayCtx || !bbox) return;
  const canvas = pageData.overlayCanvas;
  const dpr = pageData.overlayDpr || pageData.dpr || 1;
  const octx = pageData.overlayCtx;
  const maxW = canvas ? canvas.width : Infinity;
  const maxH = canvas ? canvas.height : Infinity;
  const x = Math.max(0, Math.floor(bbox.minX * dpr));
  const y = Math.max(0, Math.floor(bbox.minY * dpr));
  const right = Math.min(maxW, Math.ceil(bbox.maxX * dpr));
  const bottom = Math.min(maxH, Math.ceil(bbox.maxY * dpr));
  const w = Math.max(0, right - x);
  const h = Math.max(0, bottom - y);
  if (w > 0 && h > 0) {
    octx.save();
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(x, y, w, h);
    octx.restore();
  }
  if (resetStyles && canvas) {
    canvas.style.opacity = '';
    canvas.style.mixBlendMode = '';
  }
}

export function clearHdLiveBBox(pageData, bbox, { resetStyles = false } = {}) {
  if (!pageData || !pageData._hdLiveCtx || !pageData._hdLiveCanvas || !pageData._hdRegion) return;
  const c = pageData._hdLiveCanvas;
  const ctx = pageData._hdLiveCtx;
  const region = pageData._hdRegion;
  const dpr = region.dpr || 1;

  if (!bbox) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.restore();
  } else {
    const x = Math.max(0, Math.floor((bbox.minX - region.x) * dpr));
    const y = Math.max(0, Math.floor((bbox.minY - region.y) * dpr));
    const right = Math.min(c.width, Math.ceil((bbox.maxX - region.x) * dpr));
    const bottom = Math.min(c.height, Math.ceil((bbox.maxY - region.y) * dpr));
    const w = Math.max(0, right - x);
    const h = Math.max(0, bottom - y);
    if (w > 0 && h > 0) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(x, y, w, h);
      ctx.restore();
    }
  }

  if (resetStyles) {
    c.style.opacity = '';
    c.style.mixBlendMode = '';
  }
}

/**
 * Pulisce il solo bounding box sporco durante un rebase live (o su aggiornamento
 * del punto iniziale) evitando il `clearRect` su tutta la pagina A4.
 */
export function clearActiveOverlayDirtyRect(pageData, stroke, { target = 'overlay', resetStyles = false } = {}) {
  if (!pageData || !stroke) return;
  if (target === 'hd') {
    clearHdLiveBBox(pageData, stroke._hdDirtyBBox || null, { resetStyles });
    setNonEnumerable(stroke, '_hdDirtyBBox', null);
    return;
  }
  const bbox = stroke._overlayDirtyBBox;
  if (bbox) {
    clearOverlayBBox(pageData, bbox, { resetStyles });
    setNonEnumerable(stroke, '_overlayDirtyBBox', null);
  } else {
    clearOverlay(pageData);
  }
}

/**
 * Pulisce al termine del tratto la sola area effettivamente sporcata sull'overlay
 * (includendo eventuale punto iniziale spostato e forme/tratti extra snappati)
 * e rilascia l'eventuale superficie HD live.
 */
export function clearCommittedStrokeOverlay(pageData, stroke, extraStrokes = null) {
  if (!pageData) return;

  let dirtyBBox = stroke?._overlayDirtyBBox
    ? { ...stroke._overlayDirtyBBox }
    : null;

  const mergeStrokeRaw = (s) => {
    const raw = getRawStrokeBBox(s);
    if (!raw) return;
    const pad = computeOverlayStrokeDirtyPad(s);
    dirtyBBox = mergeDirtyBBox(
      dirtyBBox,
      raw.minX - pad,
      raw.maxX + pad,
      raw.minY - pad,
      raw.maxY + pad
    );
  };

  if (stroke && !stroke._useHdLive && dirtyBBox) {
    mergeStrokeRaw(stroke);
  }
  if (dirtyBBox && Array.isArray(extraStrokes)) {
    for (let i = 0; i < extraStrokes.length; i++) {
      mergeStrokeRaw(extraStrokes[i]);
    }
  }

  if (dirtyBBox) {
    clearOverlayBBox(pageData, dirtyBBox, { resetStyles: true });
  } else if (!stroke?._useHdLive) {
    clearOverlay(pageData);
  } else if (pageData.overlayCanvas) {
    pageData.overlayCanvas.style.opacity = '';
    pageData.overlayCanvas.style.mixBlendMode = '';
  }

  if (stroke) {
    setNonEnumerable(stroke, '_overlayDirtyBBox', null);
    setNonEnumerable(stroke, '_hdDirtyBBox', null);
  }

  if (pageData._hdLiveActive || stroke?._useHdLive) {
    releaseHdLiveSurface(pageData);
  }
  pageData._overlayDirty = false;
}

/**
 * Svuota completamente l'overlay della pagina e resetta eventuale anteprima CSS.
 */
export function clearOverlay(pageData) {
  if (!pageData || !pageData.overlayCtx) return;
  const octx = pageData.overlayCtx;
  octx.save();
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, pageData.overlayCanvas.width, pageData.overlayCanvas.height);
  octx.restore();
  if (pageData.overlayCanvas) {
    pageData.overlayCanvas.style.opacity = '';
    pageData.overlayCanvas.style.mixBlendMode = '';
  }
  releaseHdLiveSurface(pageData);
  pageData._overlayDirty = false;
}
