/**
 * @module library/library-thumbnail-core
 *
 * Logica pura di rendering delle miniature di Pagina 1 (condivisa tra
 * main thread fallback e `render.worker.js` su `OffscreenCanvas`).
 */

import { unpackStroke } from '../shared/persistence/serialization.js';
import {
  PAGE_WIDTH,
  PAGE_HEIGHT,
  getEffectiveColor,
  isPaperDark,
  sliderToBaseSize
} from '../notebook/render/canvas-helpers.js';
import {
  buildPaperPatternPrimitives,
  resolvePaperColors
} from '../notebook/render/paper-pattern-spec.js';
import {
  computeStrokeWidth,
  _buildLineDash
} from '../notebook/render/stroke-renderer.js';
import { drawTextBoxOnCanvas } from '../notebook/render/text-box-render.js';
import { resolveNotebookThumbnailAppearance } from './library-helpers.js';

export const LIBRARY_THUMB_W = 240;
export const LIBRARY_THUMB_H = Math.round((240 * PAGE_HEIGHT) / PAGE_WIDTH); // 339

/**
 * Converte i dati Pagina 1 caricati da IndexedDB in un payload plain
 * sicuro per il trasferimento via `postMessage` verso un Web Worker.
 */
export function prepareThumbnailPagePayload(pageData) {
  if (!pageData || typeof pageData !== 'object') {
    return { strokes: [], textBoxes: [] };
  }
  const rawStrokes = Array.isArray(pageData.strokes) ? pageData.strokes : [];
  const strokes = [];
  for (let i = 0; i < rawStrokes.length; i++) {
    const raw = rawStrokes[i];
    if (!raw) continue;
    const stroke = (raw.packed && !raw.points) ? unpackStroke(raw) : raw;
    if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) continue;
    const pts = new Array(stroke.points.length);
    for (let j = 0; j < stroke.points.length; j++) {
      const p = stroke.points[j];
      pts[j] = { x: p.x, y: p.y };
    }
    strokes.push({
      tool: stroke.tool || 'pen',
      color: stroke.color,
      size: stroke.size,
      opacity: stroke.opacity,
      style: stroke.style || 'solid',
      points: pts
    });
  }

  const rawTextBoxes = Array.isArray(pageData.textBoxes) ? pageData.textBoxes : [];
  const textBoxes = [];
  for (let i = 0; i < rawTextBoxes.length; i++) {
    const tb = rawTextBoxes[i];
    if (!tb || typeof tb !== 'object') continue;
    textBoxes.push({
      x: tb.x || 0,
      y: tb.y || 0,
      width: tb.width || 240,
      height: tb.height || 0,
      text: typeof tb.text === 'string' ? tb.text : '',
      fontFamily: tb.fontFamily || 'sans',
      fontSize: tb.fontSize || 18,
      bold: !!tb.bold,
      italic: !!tb.italic,
      align: tb.align || 'left',
      color: tb.color || '#000000',
      angle: typeof tb.angle === 'number' ? tb.angle : 0
    });
  }

  return { strokes, textBoxes };
}

export function paintLibraryThumbnailOntoSurface(targetCanvas, { nb, pageData, isDarkMode = false }) {
  if (!targetCanvas) return false;
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return false;

  const w = targetCanvas.width || LIBRARY_THUMB_W;
  const h = targetCanvas.height || LIBRARY_THUMB_H;
  const appearance = resolveNotebookThumbnailAppearance(nb, isDarkMode);
  const inkDark = isPaperDark(appearance.isDarkMode, appearance.paperColor);

  const scaleX = w / PAGE_WIDTH;
  const scaleY = h / PAGE_HEIGHT;
  const scale = Math.min(scaleX, scaleY);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);

  ctx.save();
  ctx.scale(scaleX, scaleY);

  // 1. Sfondo carta, pattern e margini
  const { bgFill, lineColor, dotColor, marginColor } = resolvePaperColors({
    isDark: appearance.isDarkMode,
    paperColor: appearance.paperColor,
    patternColor: appearance.patternColor
  });

  ctx.fillStyle = bgFill;
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);

  const spec = buildPaperPatternPrimitives(appearance.pattern, PAGE_WIDTH, PAGE_HEIGHT, {
    includePattern: true,
    showMargins: appearance.showMargins
  });

  if (spec.lines.length > 0) {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = Math.max(spec.lineWidth || 1, 0.7 / scale);
    ctx.beginPath();
    for (let i = 0; i < spec.lines.length; i++) {
      const ln = spec.lines[i];
      ctx.moveTo(ln.x1, ln.y1);
      ctx.lineTo(ln.x2, ln.y2);
    }
    ctx.stroke();
  }

  if (spec.dots.length > 0) {
    ctx.fillStyle = dotColor;
    const r = Math.max(spec.dotRadius || 1.2, 0.55 / scale);
    ctx.beginPath();
    for (let i = 0; i < spec.dots.length; i++) {
      const dt = spec.dots[i];
      ctx.moveTo(dt.x + r, dt.y);
      ctx.arc(dt.x, dt.y, r, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  if (spec.marginLines.length > 0) {
    ctx.strokeStyle = marginColor;
    ctx.lineWidth = Math.max(spec.marginLineWidth || 0.9, 0.65 / scale);
    ctx.beginPath();
    for (let i = 0; i < spec.marginLines.length; i++) {
      const ln = spec.marginLines[i];
      ctx.moveTo(ln.x1, ln.y1);
      ctx.lineTo(ln.x2, ln.y2);
    }
    ctx.stroke();
  }

  // 2. Tratti (strokes) della pagina 1
  const rawStrokes = Array.isArray(pageData?.strokes) ? pageData.strokes : [];
  if (rawStrokes.length > 0) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < rawStrokes.length; i++) {
      const raw = rawStrokes[i];
      const stroke = (raw && raw.packed && !raw.points) ? unpackStroke(raw) : raw;
      const pts = stroke?.points;
      if (!pts || pts.length === 0) continue;

      const tool = stroke.tool || 'pen';
      const baseOpacity = stroke.opacity != null ? stroke.opacity : 1.0;
      const baseSize = sliderToBaseSize(stroke.size);

      let color;
      let alpha = baseOpacity;
      let gco = 'source-over';
      let lineWidth;

      if (tool === 'highlighter') {
        color = stroke.color || '#FFEB3B';
        gco = inkDark ? 'screen' : 'multiply';
        lineWidth = Math.max(1.4 / scale, baseSize * 4.0);
      } else {
        color = getEffectiveColor(stroke.color || '#000000', inkDark);
        if (tool === 'pencil') alpha *= 0.55;
        const realW = computeStrokeWidth(tool, stroke.size, 0.5, 0, 0, 1.0, baseSize);
        lineWidth = Math.max(0.75 / scale, realW);
      }

      ctx.save();
      ctx.globalCompositeOperation = gco;
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = lineWidth;

      if (tool !== 'highlighter') {
        const lineDash = _buildLineDash(stroke.style, Math.max(baseSize, lineWidth * 0.8));
        if (lineDash) {
          ctx.setLineDash(lineDash);
          ctx.lineDashOffset = 0;
        }
      }

      if (pts.length === 1) {
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(pts[0].x, pts[0].y, lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let j = 1; j < pts.length; j++) {
          ctx.lineTo(pts[j].x, pts[j].y);
        }
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  // 3. Caselle di testo della pagina 1
  const textBoxes = Array.isArray(pageData?.textBoxes) ? pageData.textBoxes : [];
  if (textBoxes.length > 0) {
    for (let i = 0; i < textBoxes.length; i++) {
      if (textBoxes[i]) drawTextBoxOnCanvas(ctx, textBoxes[i], inkDark);
    }
  }

  ctx.restore();
  return true;
}
