/**
 * @module features/render/render
 *
 * RENDERING CANVAS — core di disegno stroke (full/incremental/dashed/dot),
 * cache bitmap per-stroke, compositing pagina e blit/clear bbox.
 *
 * Highlighter unificato a pen/marker:
 *   - jitter perpendicolare ±1.2px (bordo "ruvido")
 *   - width variation con pressione/velocità
 *   - rendering OPACO su overlay (alpha + multiply/screen al blit)
 *   - nessun campo `_lastHighlighterBBox` (era per-page, causava bleed)
 *
 * Pencil:
 *   - alpha interna 0.55 (grana grafite) × opacity utente
 *   - rende su main canvas (drawIncrementalBatch → drawFullStroke)
 *
 * Opacity:
 *   - applicata al BLIT (non al disegno) per evitare accumulo alpha
 *     tra segmenti adiacenti
 *
 * @see core/types.js  — Stroke, PageData, BBox
 * @see render/stroke-cache.js
 * @see render/ink-ribbon.js
 * @see render/paper-background.js
 */

import { getStrokeBitmap, buildStrokeBitmap } from './stroke-cache.js';
import {
  getRawStrokeBBox,
  bboxesOverlap,
  clampDirtyRect,
  getTextBoxAABB
} from './stroke-geometry.js';
import { doesBBoxOverlapHdRegion } from './hd-zoom-helpers.js';
import { state } from '../../shared/core/state.js';
import {
  PAGE_WIDTH, PAGE_HEIGHT, isPaperDark,
  sliderToBaseSize
} from './canvas-helpers.js';
import { drawPaperBackground, drawPaperBackgroundVector } from './paper-background.js';
import { drawTextBoxOnCanvas } from './text-box-render.js';
import { renderFullStroke, renderStrokeDot, getStrokeSmoothness } from './stroke-renderer.js';

const SCRIBBLE_TARGET_COLOR = 'rgba(239, 68, 68, 0.75)';

// ============================================================
// BBOX HELPERS (used by ink.js, dispatcher.js)
// ============================================================

export function getStrokeBBoxCanvas(stroke, pad = 24) {
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return null;
  return {
    minX: raw.minX - pad, maxX: raw.maxX + pad,
    minY: raw.minY - pad, maxY: raw.maxY + pad
  };
}

/**
 * Copia il bbox dell'overlay sulla main canvas, poi pulisce la stessa
 * area dall'overlay e RESETTA lo stile CSS di preview (mixBlendMode +
 * opacity). Il reset CSS è necessario perché durante lo stroke
 * highlighter l'overlay ha `mix-blend-mode: multiply; opacity: X` via
 * CSS, e va pulito per evitare bleed visivo sulla main.
 *
 * opts.alpha        — globalAlpha al blit (default 1.0)
 * opts.compositeOp  — globalCompositeOperation al blit (default 'source-over')
 */
export function blitAndClearBBox(pageData, bbox, opts = {}) {
  if (!pageData || !bbox) return;
  const pctx = pageData.ctx;
  const octx = pageData.overlayCtx;
  if (!pctx || !octx) return;
  const pDpr = pageData.dpr || 1;
  const oDpr = pageData.overlayDpr || pDpr;

  const px = Math.max(0, Math.floor(bbox.minX * pDpr));
  const py = Math.max(0, Math.floor(bbox.minY * pDpr));
  const pRight = Math.ceil(bbox.maxX * pDpr);
  const pBottom = Math.ceil(bbox.maxY * pDpr);
  const pw = Math.max(0, pRight - px);
  const ph = Math.max(0, pBottom - py);

  const ox = Math.max(0, Math.floor(bbox.minX * oDpr));
  const oy = Math.max(0, Math.floor(bbox.minY * oDpr));
  const oRight = Math.ceil(bbox.maxX * oDpr);
  const oBottom = Math.ceil(bbox.maxY * oDpr);
  const ow = Math.max(0, oRight - ox);
  const oh = Math.max(0, oBottom - oy);

  if (pw > 0 && ph > 0 && ow > 0 && oh > 0) {
    const alpha = opts.alpha != null ? opts.alpha : 1;
    const compositeOp = opts.compositeOp || 'source-over';

    pctx.save();
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.globalCompositeOperation = compositeOp;
    pctx.globalAlpha = alpha;
    pctx.drawImage(pageData.overlayCanvas, ox, oy, ow, oh, px, py, pw, ph);
    pctx.restore();

    octx.save();
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(ox, oy, ow, oh);
    octx.restore();
  }

  // Reset CSS preview (mixBlendMode + opacity) sull'overlay.
  if (pageData.overlayCanvas) {
    pageData.overlayCanvas.style.opacity = '';
    pageData.overlayCanvas.style.mixBlendMode = '';
  }
}

// ============================================================
// REDRAW PAGE
// ============================================================

export function drawStrokeWithCache(ctx, stroke, drawDpr, inkDark, isTarget = false, buildDpr = drawDpr) {
  if (!isTarget) {
    const strokeSmooth = getStrokeSmoothness(stroke);
    let cached = getStrokeBitmap(stroke, drawDpr, inkDark, strokeSmooth);
    if (!cached) {
      cached = buildStrokeBitmap(stroke, buildDpr, inkDark, strokeSmooth);
    }
    if (cached) {
      if (stroke.tool === 'highlighter') {
        const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
        ctx.save();
        ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
        ctx.globalAlpha = opacity;
        ctx.drawImage(
          cached.canvas,
          cached.bbox.x, cached.bbox.y,
          cached.bbox.w, cached.bbox.h
        );
        ctx.restore();
      } else if (cached.opaqueAlpha) {
        const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
        if (opacity < 0.999) {
          ctx.save();
          ctx.globalAlpha = opacity;
          ctx.drawImage(
            cached.canvas,
            cached.bbox.x, cached.bbox.y,
            cached.bbox.w, cached.bbox.h
          );
          ctx.restore();
        } else {
          ctx.drawImage(
            cached.canvas,
            cached.bbox.x, cached.bbox.y,
            cached.bbox.w, cached.bbox.h
          );
        }
      } else {
        ctx.drawImage(
          cached.canvas,
          cached.bbox.x, cached.bbox.y,
          cached.bbox.w, cached.bbox.h
        );
      }
      return;
    }
  }
  renderFullStroke(ctx, stroke, inkDark, isTarget ? SCRIBBLE_TARGET_COLOR : null);
}

export function redrawPageCanvas(pageData, forceTargetDark = state.isDarkMode, opts = {}) {
  const ctx = pageData.ctx;
  if (!ctx || !pageData.canvas) return;
  const dpr = pageData.dpr || 1;
  const skipBackground = !!opts.skipBackground;
  const skipTextBoxes = !!opts.skipTextBoxes;
  const textBoxFilter = typeof opts.textBoxFilter === 'function' ? opts.textBoxFilter : null;
  const inkDark = opts.inkDark != null
    ? !!opts.inkDark
    : isPaperDark(forceTargetDark, skipBackground ? null : state.paperColor);

  const dirtyRect = opts.dirtyRect
    ? clampDirtyRect(opts.dirtyRect, PAGE_WIDTH, PAGE_HEIGHT)
    : null;
  if (opts.dirtyRect && !dirtyRect) return;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  if (dirtyRect) {
    const px = Math.max(0, Math.floor(dirtyRect.minX * dpr));
    const py = Math.max(0, Math.floor(dirtyRect.minY * dpr));
    const pw = Math.min(pageData.canvas.width - px, Math.ceil(dirtyRect.maxX * dpr) - px);
    const ph = Math.min(pageData.canvas.height - py, Math.ceil(dirtyRect.maxY * dpr) - py);
    if (pw <= 0 || ph <= 0) {
      ctx.restore();
      return;
    }
    ctx.clearRect(px, py, pw, ph);
    ctx.beginPath();
    ctx.rect(px, py, pw, ph);
    ctx.clip();
  } else {
    ctx.clearRect(0, 0, pageData.canvas.width, pageData.canvas.height);
  }
  ctx.scale(dpr, dpr);

  if (!skipBackground) {
    drawPaperBackground(ctx, forceTargetDark);
  }

  const isExport = !!pageData._isExport;
  const targetSet = (!isExport && state.scribbleMode && state.scribbleTargets)
    ? new Set(state.scribbleTargets) : null;
  const selectedSet = (!isExport && state.selectedStrokes && state.selectedStrokes.length > 0)
    ? new Set(state.selectedStrokes) : null;

  for (let i = 0; i < pageData.strokes.length; i++) {
    const stroke = pageData.strokes[i];
    if (selectedSet && selectedSet.has(stroke)) continue;
    if (dirtyRect) {
      const raw = getRawStrokeBBox(stroke);
      if (!raw) continue;
      const baseSize = sliderToBaseSize(stroke.size);
      const pad = stroke.tool === 'highlighter'
        ? Math.max(24, baseSize * 2.5 + 10)
        : Math.max(20, baseSize * 2 + 12);
      if (!bboxesOverlap(raw, dirtyRect, pad)) continue;
    }
    const isTarget = !!(targetSet && targetSet.has(stroke));
    if (isExport) {
      renderFullStroke(ctx, stroke, inkDark, null, opts.renderOpts || null);
    } else {
      drawStrokeWithCache(ctx, stroke, dpr, inkDark, isTarget, dpr);
    }
  }

  if (!skipTextBoxes && Array.isArray(pageData.textBoxes) && pageData.textBoxes.length > 0) {
    const selectedTextSet = (!isExport && Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0)
      ? new Set(state.selectedTextBoxes) : null;
    for (let i = 0; i < pageData.textBoxes.length; i++) {
      const tb = pageData.textBoxes[i];
      if (!tb) continue;
      if (textBoxFilter && !textBoxFilter(tb)) continue;
      if (selectedTextSet && selectedTextSet.has(tb)) continue;
      if (!isExport && (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId)) {
        continue;
      }
      if (dirtyRect) {
        const w = Math.max(80, tb.width || 240);
        const hEst = Math.max(48, tb.height || (tb._layoutCache && tb._layoutCache.height) || 400);
        const aabb = getTextBoxAABB({ ...tb, width: w, height: hEst });
        const tbBox = aabb
          ? { minX: aabb.minX - 8, maxX: aabb.maxX + 8, minY: aabb.minY - 8, maxY: aabb.maxY + 12 }
          : { minX: tb.x - 8, maxX: tb.x + w + 8, minY: tb.y - 8, maxY: tb.y + hEst + 12 };
        if (!bboxesOverlap(tbBox, dirtyRect, 0)) continue;
      }
      drawTextBoxOnCanvas(ctx, tb, inkDark);
    }
  }

  ctx.restore();

  if (!opts.skipHdSync && pageData._hdCtx && pageData._hdRegion) {
    redrawPageRegion(
      pageData._hdCtx,
      pageData,
      pageData._hdRegion,
      pageData._hdRegion.dpr,
      forceTargetDark,
      { dirtyRect }
    );
  }
}

/**
 * Ri-vettorializza in HD solo la porzione `region` (`{ x, y, w, h, dpr, pxW, pxH }`)
 * di una pagina molto zoommata, senza allocare bitmap dell'intera pagina A4.
 */
export function redrawPageRegion(ctx, pageData, region, hdDpr, forceTargetDark = state.isDarkMode, opts = {}) {
  if (!ctx || !pageData || !region || !(region.w > 0) || !(region.h > 0)) return;
  const dpr = hdDpr || region.dpr || 1;
  const inkDark = opts.inkDark != null
    ? !!opts.inkDark
    : isPaperDark(forceTargetDark, state.paperColor);

  let clipRect = {
    minX: region.x,
    minY: region.y,
    maxX: region.x + region.w,
    maxY: region.y + region.h
  };
  if (opts.dirtyRect) {
    const d = clampDirtyRect(opts.dirtyRect, PAGE_WIDTH, PAGE_HEIGHT);
    if (!d) return;
    clipRect = {
      minX: Math.max(clipRect.minX, d.minX),
      minY: Math.max(clipRect.minY, d.minY),
      maxX: Math.min(clipRect.maxX, d.maxX),
      maxY: Math.min(clipRect.maxY, d.maxY)
    };
    if (clipRect.maxX <= clipRect.minX || clipRect.maxY <= clipRect.minY) return;
  }

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  if (opts.dirtyRect) {
    const px = Math.max(0, Math.floor((clipRect.minX - region.x) * dpr));
    const py = Math.max(0, Math.floor((clipRect.minY - region.y) * dpr));
    const pw = Math.min((region.pxW || Math.round(region.w * dpr)) - px, Math.ceil((clipRect.maxX - region.x) * dpr) - px);
    const ph = Math.min((region.pxH || Math.round(region.h * dpr)) - py, Math.ceil((clipRect.maxY - region.y) * dpr) - py);
    if (pw <= 0 || ph <= 0) {
      ctx.restore();
      return;
    }
    ctx.clearRect(px, py, pw, ph);
    ctx.beginPath();
    ctx.rect(px, py, pw, ph);
    ctx.clip();
  } else {
    ctx.clearRect(0, 0, region.pxW || Math.round(region.w * dpr), region.pxH || Math.round(region.h * dpr));
  }

  ctx.setTransform(dpr, 0, 0, dpr, -region.x * dpr, -region.y * dpr);
  drawPaperBackgroundVector(ctx, forceTargetDark, clipRect);

  const targetSet = (state.scribbleMode && state.scribbleTargets)
    ? new Set(state.scribbleTargets) : null;
  const selectedSet = (state.selectedStrokes && state.selectedStrokes.length > 0)
    ? new Set(state.selectedStrokes) : null;

  const strokes = pageData.strokes || [];
  for (let i = 0; i < strokes.length; i++) {
    const stroke = strokes[i];
    if (selectedSet && selectedSet.has(stroke)) continue;
    const raw = getRawStrokeBBox(stroke);
    if (!raw) continue;
    const baseSize = sliderToBaseSize(stroke.size);
    const pad = stroke.tool === 'highlighter'
      ? Math.max(24, baseSize * 2.5 + 10)
      : Math.max(20, baseSize * 2 + 12);
    if (!bboxesOverlap(raw, clipRect, pad)) continue;
    const isTarget = !!(targetSet && targetSet.has(stroke));
    renderFullStroke(ctx, stroke, inkDark, isTarget ? SCRIBBLE_TARGET_COLOR : null);
  }

  if (Array.isArray(pageData.textBoxes) && pageData.textBoxes.length > 0) {
    const selectedTextSet = (Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0)
      ? new Set(state.selectedTextBoxes) : null;
    for (let i = 0; i < pageData.textBoxes.length; i++) {
      const tb = pageData.textBoxes[i];
      if (!tb) continue;
      if (selectedTextSet && selectedTextSet.has(tb)) continue;
      if (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId) continue;
      const w = Math.max(80, tb.width || 240);
      const hEst = Math.max(48, tb.height || (tb._layoutCache && tb._layoutCache.height) || 400);
      const aabb = getTextBoxAABB({ ...tb, width: w, height: hEst });
      const tbBox = aabb
        ? { minX: aabb.minX - 8, maxX: aabb.maxX + 8, minY: aabb.minY - 8, maxY: aabb.maxY + 12 }
        : { minX: tb.x - 8, maxX: tb.x + w + 8, minY: tb.y - 8, maxY: tb.y + hEst + 12 };
      if (!bboxesOverlap(tbBox, clipRect, 0)) continue;
      drawTextBoxOnCanvas(ctx, tb, inkDark);
    }
  }

  ctx.restore();
}

/**
 * Disegna un singolo stroke appena confermato anche sul layer HD visibile (se interseca).
 */
export function renderStrokeOntoHdRegion(pageData, stroke, forceTargetDark = state.isDarkMode) {
  if (!pageData || !pageData._hdCtx || !pageData._hdRegion || !stroke) return false;
  const region = pageData._hdRegion;
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return false;
  const baseSize = sliderToBaseSize(stroke.size);
  const pad = Math.max(24, baseSize * 3 + 12);
  if (!doesBBoxOverlapHdRegion(raw, region, pad)) return false;

  const ctx = pageData._hdCtx;
  const dpr = region.dpr || 1;
  const inkDark = isPaperDark(forceTargetDark, state.paperColor);
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, -region.x * dpr, -region.y * dpr);
  if (!stroke.points || stroke.points.length <= 1) {
    renderStrokeDot(ctx, dpr, stroke, inkDark, {
      applyHighlighterComposite: true,
      offsetX: region.x,
      offsetY: region.y
    });
  } else {
    renderFullStroke(ctx, stroke, inkDark);
  }
  ctx.restore();
  return true;
}