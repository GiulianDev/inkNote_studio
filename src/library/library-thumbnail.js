/**
 * @module library/library-thumbnail
 *
 * Rendering progressivo e cached delle miniature reali della Pagina 1
 * per le card della libreria (griglia e vista lista).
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
import {
  resolveNotebookThumbnailAppearance,
  buildNotebookThumbnailCacheKey
} from './library-helpers.js';

export const LIBRARY_THUMB_W = 240;
export const LIBRARY_THUMB_H = Math.round((240 * PAGE_HEIGHT) / PAGE_WIDTH); // 339

const MAX_CACHE_ENTRIES = 120;
const BATCH_SIZE = 4;

/** @type {Map<string, HTMLCanvasElement>} */
const _cache = new Map();

let _queue = [];
let _rafId = null;
let _renderToken = 0;

function _trimCacheIfNeeded() {
  while (_cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = _cache.keys().next().value;
    if (oldestKey === undefined) break;
    _cache.delete(oldestKey);
  }
}

export function clearNotebookThumbnailCache() {
  _cache.clear();
}

export function invalidateNotebookThumbnailCache(notebookId) {
  if (!notebookId) return;
  const prefix = `${notebookId}|`;
  for (const key of Array.from(_cache.keys())) {
    if (key.startsWith(prefix)) {
      _cache.delete(key);
    }
  }
}

export function cancelPendingLibraryThumbnails() {
  _renderToken++;
  if (_rafId !== null) {
    cancelAnimationFrame(_rafId);
    _rafId = null;
  }
  _queue = [];
}

function _paintPageOntoCanvas(targetCanvas, { nb, pageData, isDarkMode }) {
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;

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
}

function _blitCanvas(sourceCanvas, targetCanvas) {
  if (!sourceCanvas || !targetCanvas) return;
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.drawImage(sourceCanvas, 0, 0, targetCanvas.width, targetCanvas.height);
}

/**
 * Disegna in cache + su tutti i canvas target visibili in libreria le miniature
 * della pagina 1, sfruttando cache in memoria e batch rAF progressivo.
 */
export function scheduleNotebookFirstPageThumbnails({
  items = [],
  firstPagesMap = new Map(),
  isDarkMode = false
} = {}) {
  cancelPendingLibraryThumbnails();
  if (!Array.isArray(items) || items.length === 0) return;

  const missing = [];

  for (const item of items) {
    if (!item || !item.nb || !item.canvas) continue;
    const key = buildNotebookThumbnailCacheKey(item.nb, isDarkMode);
    const cached = _cache.get(key);
    if (cached) {
      // Sposta in coda per LRU semplice
      _cache.delete(key);
      _cache.set(key, cached);
      _blitCanvas(cached, item.canvas);
    } else {
      missing.push({ nb: item.nb, canvas: item.canvas, key });
    }
  }

  if (missing.length === 0) return;

  const myToken = ++_renderToken;
  const immediate = missing.slice(0, BATCH_SIZE);
  _queue = missing.slice(BATCH_SIZE);

  const renderEntry = (entry) => {
    let source = _cache.get(entry.key);
    if (!source) {
      source = document.createElement('canvas');
      source.width = LIBRARY_THUMB_W;
      source.height = LIBRARY_THUMB_H;
      _paintPageOntoCanvas(source, {
        nb: entry.nb,
        pageData: firstPagesMap.get(entry.nb.id) || null,
        isDarkMode
      });
      _cache.set(entry.key, source);
      _trimCacheIfNeeded();
    }
    _blitCanvas(source, entry.canvas);
  };

  for (const entry of immediate) {
    renderEntry(entry);
  }

  if (_queue.length === 0) return;

  const pump = () => {
    _rafId = null;
    if (myToken !== _renderToken) return;
    const batch = _queue.splice(0, BATCH_SIZE);
    for (const entry of batch) {
      renderEntry(entry);
    }
    if (_queue.length > 0) {
      _rafId = requestAnimationFrame(pump);
    }
  };

  _rafId = requestAnimationFrame(pump);
}

/**
 * Restituisce i colori di fallback immediato dello sfondo pagina prima che il canvas completi.
 */
export function getNotebookPagePreviewBgColor(nb, isDarkMode = false) {
  const appearance = resolveNotebookThumbnailAppearance(nb, isDarkMode);
  return resolvePaperColors({
    isDark: appearance.isDarkMode,
    paperColor: appearance.paperColor,
    patternColor: appearance.patternColor
  }).bgFill;
}
