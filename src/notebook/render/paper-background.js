/**
 * @module features/render/paper-background
 *
 * Cache offscreen e disegno dello sfondo carta, dei pattern
 * (blank, ruled, grid, dots) e dei margini interni con supporto
 * a tema scuro stile OneNote e colori custom.
 */

import { state } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import { buildPaperPatternPrimitives, resolvePaperColors } from './paper-pattern-spec.js';
import { createCanvasSurface } from './canvas-factory.js';

const BACKGROUND_DPR = 2;

let _bgCache = { key: null, canvas: null };

export function getBackgroundCanvas(patternName, isDark, paperColor, patternColor, showMargins = true) {
  const marginsFlag = showMargins !== false;
  const key = `${patternName}|${isDark ? 'dark' : 'light'}|${paperColor || 'auto'}|${patternColor || 'auto'}|${marginsFlag ? 'm1' : 'm0'}`;
  if (_bgCache.key === key) return _bgCache.canvas;

  const canvas = createCanvasSurface(
    Math.floor(PAGE_WIDTH * BACKGROUND_DPR),
    Math.floor(PAGE_HEIGHT * BACKGROUND_DPR)
  );
  if (!canvas) return null;
  const bctx = canvas.getContext('2d');
  if (!bctx) return null;
  bctx.scale(BACKGROUND_DPR, BACKGROUND_DPR);

  const { bgFill, lineColor, dotColor, marginColor } = resolvePaperColors({
    isDark: !!isDark,
    paperColor,
    patternColor
  });

  bctx.fillStyle = bgFill;
  bctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);

  const spec = buildPaperPatternPrimitives(patternName, PAGE_WIDTH, PAGE_HEIGHT, {
    includePattern: true,
    showMargins: marginsFlag
  });

  if (spec.lines.length > 0) {
    bctx.strokeStyle = lineColor;
    bctx.lineWidth = spec.lineWidth || 1;
    bctx.beginPath();
    for (let i = 0; i < spec.lines.length; i++) {
      const ln = spec.lines[i];
      bctx.moveTo(ln.x1, ln.y1);
      bctx.lineTo(ln.x2, ln.y2);
    }
    bctx.stroke();
  }
  if (spec.dots.length > 0) {
    bctx.fillStyle = dotColor;
    bctx.beginPath();
    for (let i = 0; i < spec.dots.length; i++) {
      const dt = spec.dots[i];
      bctx.moveTo(dt.x + dt.r, dt.y);
      bctx.arc(dt.x, dt.y, dt.r, 0, Math.PI * 2);
    }
    bctx.fill();
  }
  if (spec.marginLines.length > 0) {
    bctx.strokeStyle = marginColor;
    bctx.lineWidth = spec.marginLineWidth || 0.9;
    bctx.beginPath();
    for (let i = 0; i < spec.marginLines.length; i++) {
      const ln = spec.marginLines[i];
      bctx.moveTo(ln.x1, ln.y1);
      bctx.lineTo(ln.x2, ln.y2);
    }
    bctx.stroke();
  }

  _bgCache = { key, canvas };
  return canvas;
}

export function drawPaperBackground(ctx, isDark) {
  const bg = getBackgroundCanvas(
    state.bgPattern,
    isDark,
    state.paperColor,
    state.patternColor,
    state.showMargins !== false
  );
  ctx.drawImage(bg, 0, 0, PAGE_WIDTH, PAGE_HEIGHT);
}

/**
 * Disegna lo sfondo e il pattern direttamente in vettoriale (senza passare per
 * la bitmap cache 2x), opzionalmente ritagliato alla regione visibile `clipRect`
 * per mantenere righe, quadretti e punti nitidi anche a 300%–400% di zoom.
 */
export function drawPaperBackgroundVector(ctx, isDark, clipRect = null) {
  const marginsFlag = state.showMargins !== false;
  const { bgFill, lineColor, dotColor, marginColor } = resolvePaperColors({
    isDark: !!isDark,
    paperColor: state.paperColor,
    patternColor: state.patternColor
  });

  const minX = clipRect ? Math.max(0, clipRect.minX ?? clipRect.x ?? 0) : 0;
  const minY = clipRect ? Math.max(0, clipRect.minY ?? clipRect.y ?? 0) : 0;
  const maxX = clipRect
    ? Math.min(PAGE_WIDTH, clipRect.maxX ?? ((clipRect.x ?? 0) + (clipRect.w ?? PAGE_WIDTH)))
    : PAGE_WIDTH;
  const maxY = clipRect
    ? Math.min(PAGE_HEIGHT, clipRect.maxY ?? ((clipRect.y ?? 0) + (clipRect.h ?? PAGE_HEIGHT)))
    : PAGE_HEIGHT;

  if (maxX <= minX || maxY <= minY) return;

  ctx.fillStyle = bgFill;
  ctx.fillRect(minX, minY, maxX - minX, maxY - minY);

  const spec = buildPaperPatternPrimitives(state.bgPattern, PAGE_WIDTH, PAGE_HEIGHT, {
    includePattern: true,
    showMargins: marginsFlag
  });

  if (spec.lines.length > 0) {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = spec.lineWidth || 1;
    ctx.beginPath();
    for (let i = 0; i < spec.lines.length; i++) {
      const ln = spec.lines[i];
      const lx0 = Math.min(ln.x1, ln.x2);
      const lx1 = Math.max(ln.x1, ln.x2);
      const ly0 = Math.min(ln.y1, ln.y2);
      const ly1 = Math.max(ln.y1, ln.y2);
      if (lx1 < minX - 2 || lx0 > maxX + 2 || ly1 < minY - 2 || ly0 > maxY + 2) continue;
      ctx.moveTo(ln.x1, ln.y1);
      ctx.lineTo(ln.x2, ln.y2);
    }
    ctx.stroke();
  }

  if (spec.dots.length > 0) {
    ctx.fillStyle = dotColor;
    ctx.beginPath();
    for (let i = 0; i < spec.dots.length; i++) {
      const dt = spec.dots[i];
      if (dt.x + dt.r < minX || dt.x - dt.r > maxX || dt.y + dt.r < minY || dt.y - dt.r > maxY) continue;
      ctx.moveTo(dt.x + dt.r, dt.y);
      ctx.arc(dt.x, dt.y, dt.r, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  if (spec.marginLines.length > 0) {
    ctx.strokeStyle = marginColor;
    ctx.lineWidth = spec.marginLineWidth || 0.9;
    ctx.beginPath();
    for (let i = 0; i < spec.marginLines.length; i++) {
      const ln = spec.marginLines[i];
      const lx0 = Math.min(ln.x1, ln.x2);
      const lx1 = Math.max(ln.x1, ln.x2);
      const ly0 = Math.min(ln.y1, ln.y2);
      const ly1 = Math.max(ln.y1, ln.y2);
      if (lx1 < minX - 2 || lx0 > maxX + 2 || ly1 < minY - 2 || ly0 > maxY + 2) continue;
      ctx.moveTo(ln.x1, ln.y1);
      ctx.lineTo(ln.x2, ln.y2);
    }
    ctx.stroke();
  }
}
