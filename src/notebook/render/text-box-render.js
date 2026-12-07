/**
 * @module features/render/text-box-render
 *
 * Layout a righe, caching metriche, rendering canvas e selezione overlay
 * per le caselle di testo.
 */

import { clearOverlay, markOverlayDirty } from './canvas-overlay.js';
import { state, viewport } from '../../shared/core/state.js';
import { getEffectiveColor, isPaperDark, roundRect } from './canvas-helpers.js';

export const TEXT_FONTS = {
  sans: 'Inter, system-ui, -apple-system, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  hand: '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive'
};

export const TEXT_LINE_HEIGHT_MULT = 1.35;
export const TEXT_PAD_X = 6;
export const TEXT_PAD_Y = 4;

export function buildTextCanvasFont(tb) {
  const family = TEXT_FONTS[tb?.fontFamily] || TEXT_FONTS.sans;
  const size = Math.max(10, Math.min(72, tb?.fontSize || 18));
  const italic = tb?.italic ? 'italic ' : '';
  const bold = tb?.bold ? 'bold ' : '';
  return `${italic}${bold}${size}px ${family}`;
}

export function layoutTextBox(ctx, tb) {
  const text = typeof tb.text === 'string' ? tb.text : '';
  const width = Math.max(80, tb.width || 240);
  const fontSize = Math.max(10, Math.min(72, tb.fontSize || 18));
  const fontFamily = tb.fontFamily || 'sans';
  const bold = !!tb.bold;
  const italic = !!tb.italic;

  const key = `${text}|${width}|${fontFamily}|${fontSize}|${bold ? 1 : 0}|${italic ? 1 : 0}`;
  if (tb._layoutCache && tb._layoutCache.key === key) {
    return tb._layoutCache;
  }

  ctx.save();
  ctx.font = buildTextCanvasFont(tb);

  const maxTextW = Math.max(20, width - TEXT_PAD_X * 2);
  const paragraphs = text.split(/\r?\n/);
  const lines = [];

  for (let p = 0; p < paragraphs.length; p++) {
    const para = paragraphs[p];
    if (para === '') {
      lines.push('');
      continue;
    }

    const words = para.split(' ');
    let currentLine = '';

    for (let w = 0; w < words.length; w++) {
      const word = words[w];
      const candidate = currentLine === '' ? word : `${currentLine} ${word}`;
      if (ctx.measureText(candidate).width <= maxTextW) {
        currentLine = candidate;
      } else {
        if (currentLine !== '') {
          lines.push(currentLine);
          currentLine = '';
        }
        if (ctx.measureText(word).width <= maxTextW) {
          currentLine = word;
        } else {
          let chunk = '';
          for (let c = 0; c < word.length; c++) {
            const ch = word[c];
            const nextChunk = chunk + ch;
            if (chunk !== '' && ctx.measureText(nextChunk).width > maxTextW) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk = nextChunk;
            }
          }
          currentLine = chunk;
        }
      }
    }
    lines.push(currentLine);
  }

  ctx.restore();

  if (lines.length === 0) lines.push('');
  const lineHeight = fontSize * TEXT_LINE_HEIGHT_MULT;
  const height = Math.ceil(Math.max(lineHeight + TEXT_PAD_Y * 2, lines.length * lineHeight + TEXT_PAD_Y * 2));
  tb.height = height;

  const result = { key, lines, lineHeight, height };
  Object.defineProperty(tb, '_layoutCache', {
    value: result,
    enumerable: false,
    configurable: true,
    writable: true
  });
  return result;
}

export function drawTextBoxOnCanvas(ctx, tb, forceTargetDark = state.isDarkMode) {
  if (!tb || !ctx) return;
  const layout = layoutTextBox(ctx, tb);
  const { lines, lineHeight, height } = layout;
  const fontSize = Math.max(10, Math.min(72, tb.fontSize || 18));
  const align = tb.align === 'center' || tb.align === 'right' ? tb.align : 'left';
  const width = Math.max(80, tb.width || 240);
  const boxH = tb.height || height;
  const angle = typeof tb.angle === 'number' && Number.isFinite(tb.angle) ? tb.angle : 0;

  let drawX = tb.x + TEXT_PAD_X;
  if (align === 'center') drawX = tb.x + width / 2;
  else if (align === 'right') drawX = tb.x + width - TEXT_PAD_X;

  const topOffset = (lineHeight - fontSize) * 0.5;

  ctx.save();
  if (angle !== 0) {
    const cx = tb.x + width * 0.5;
    const cy = tb.y + boxH * 0.5;
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.translate(-cx, -cy);
  }
  ctx.font = buildTextCanvasFont(tb);
  ctx.fillStyle = getEffectiveColor(tb.color || '#000000', forceTargetDark);
  ctx.textBaseline = 'top';
  ctx.textAlign = align;

  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === '') continue;
    ctx.fillText(lines[i], drawX, tb.y + TEXT_PAD_Y + topOffset + i * lineHeight);
  }
  ctx.restore();
}

export function drawTextBoxSelectionOnOverlay(pageData, tb, opts = {}) {
  clearOverlay(pageData);
  if (!pageData || !pageData.overlayCtx || !tb) return;
  markOverlayDirty(pageData);

  const octx = pageData.overlayCtx;
  const dpr = pageData.overlayDpr || pageData.dpr || 1;
  const scale = viewport.scale || 1;
  const w = Math.max(80, tb.width || 240);
  const layout = layoutTextBox(octx, tb);
  const h = tb.height || layout.height;
  const angle = typeof tb.angle === 'number' && Number.isFinite(tb.angle) ? tb.angle : 0;
  const strokeCol = state.isDarkMode ? 'rgba(129, 140, 248, 0.78)' : 'rgba(79, 70, 229, 0.65)';
  const fillCol = state.isDarkMode ? 'rgba(129, 140, 248, 0.045)' : 'rgba(79, 70, 229, 0.028)';
  const handleAccent = state.isDarkMode ? '#818cf8' : '#4f46e5';

  octx.save();
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (opts.drawBox) {
    drawTextBoxOnCanvas(octx, tb, isPaperDark(state.isDarkMode, state.paperColor));
  }

  if (angle !== 0) {
    const cx = tb.x + w * 0.5;
    const cy = tb.y + h * 0.5;
    octx.translate(cx, cy);
    octx.rotate(angle);
    octx.translate(-cx, -cy);
  }

  octx.fillStyle = fillCol;
  octx.strokeStyle = strokeCol;
  octx.lineWidth = 1 / scale;
  roundRect(octx, tb.x, tb.y, w, h, 4 / scale);
  octx.fill();
  octx.stroke();

  const handleW = 5 / scale;
  const handleH = Math.min(h * 0.52, 18 / scale);
  const midY = tb.y + h / 2;

  [tb.x, tb.x + w].forEach(hx => {
    octx.fillStyle = '#ffffff';
    octx.strokeStyle = handleAccent;
    octx.lineWidth = 1.25 / scale;
    roundRect(octx, hx - handleW / 2, midY - handleH / 2, handleW, handleH, handleW / 2);
    octx.fill();
    octx.stroke();
  });

  octx.restore();
}
