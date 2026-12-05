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
