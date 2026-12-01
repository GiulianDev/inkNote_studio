/**
 * @module features/render/paper-background
 *
 * Cache offscreen e disegno dello sfondo carta e dei pattern
 * (blank, ruled, grid, dots) con supporto a tema scuro e colori custom.
 */

import { state } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import { buildPaperPatternPrimitives } from './paper-pattern-spec.js';

const BACKGROUND_DPR = 2;

let _bgCache = { key: null, canvas: null };

export function getBackgroundCanvas(patternName, isDark, paperColor, patternColor) {
  const key = `${patternName}|${isDark ? 'dark' : 'light'}|${paperColor || 'auto'}|${patternColor || 'auto'}`;
  if (_bgCache.key === key) return _bgCache.canvas;

  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(PAGE_WIDTH * BACKGROUND_DPR);
  canvas.height = Math.floor(PAGE_HEIGHT * BACKGROUND_DPR);
  const bctx = canvas.getContext('2d');
  bctx.scale(BACKGROUND_DPR, BACKGROUND_DPR);

  const bgFill     = paperColor   || (isDark ? '#18191C' : '#FFFFFF');
  const lineColor  = patternColor || (isDark ? '#2B2C32' : '#E4E4E7');
  const dotColor   = patternColor || (isDark ? '#52525B' : '#A1A1AA');

  bctx.fillStyle = bgFill;
  bctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);

  const spec = buildPaperPatternPrimitives(patternName, PAGE_WIDTH, PAGE_HEIGHT);
  if (spec.lines.length > 0) {
    bctx.strokeStyle = lineColor;
    bctx.lineWidth = spec.lineWidth || 1;
    for (let i = 0; i < spec.lines.length; i++) {
      const ln = spec.lines[i];
      bctx.beginPath();
      bctx.moveTo(ln.x1, ln.y1);
      bctx.lineTo(ln.x2, ln.y2);
      bctx.stroke();
    }
  }
  if (spec.dots.length > 0) {
    bctx.fillStyle = dotColor;
    for (let i = 0; i < spec.dots.length; i++) {
      const dt = spec.dots[i];
      bctx.beginPath();
      bctx.arc(dt.x, dt.y, dt.r, 0, Math.PI * 2);
      bctx.fill();
    }
  }

  _bgCache = { key, canvas };
  return canvas;
}

export function drawPaperBackground(ctx, isDark) {
  const bg = getBackgroundCanvas(
    state.bgPattern,
    isDark,
    state.paperColor,
    state.patternColor
  );
  ctx.drawImage(bg, 0, 0, PAGE_WIDTH, PAGE_HEIGHT);
}
