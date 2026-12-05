/**
 * @module notebook/editor/pdf-export-core
 *
 * Logica pura (zero DOM diretto) condivisa fra main thread fallback e Web Worker
 * per generazione documenti PDF vettoriali A4 via `pdf-lib` con eventuale
 * fallback raster HD (`OffscreenCanvas` o `<canvas>`) per matita grafite e font `'hand'`.
 */

import {
  PDFDocument,
  StandardFonts,
  rgb,
  degrees,
  BlendMode,
  LineCapStyle,
  LineJoinStyle,
  setLineJoin
} from 'pdf-lib';
import { redrawPageCanvas } from '../render/render.js';
import { buildPaperPatternPrimitives, resolvePaperColors } from '../render/paper-pattern-spec.js';
import { partitionStrokesForPdfExport, computeStrokePdfVector } from './stroke-pdf-vector.js';
import { computePdfTextBoxPlacements } from './pdf-text-layout.js';
import { TEXT_PAD_X } from '../render/text-box-render.js';
import {
  PAGE_WIDTH,
  PAGE_HEIGHT,
  parseHexRgb,
  isPaperDark,
  getEffectiveColor
} from '../render/canvas-helpers.js';
import {
  createCanvasSurface,
  releaseCanvasSurface,
  canvasSurfaceToPngBytes
} from '../render/canvas-factory.js';
import { serializeStrokeForRenderWorker } from '../render/stroke-bitmap-core.js';

export const PDF_WIDTH = 595.28;   // A4 width in pt
export const PDF_HEIGHT = 841.89;  // A4 height in pt
export const EXPORT_DPR = 2;

function _rgbFromHex(hex, fallbackHex = '#000000') {
  const parsed = parseHexRgb(hex) || parseHexRgb(fallbackHex) || { r: 0, g: 0, b: 0 };
  return rgb(parsed.r / 255, parsed.g / 255, parsed.b / 255);
}

function _isNearWhite(hex) {
  const p = parseHexRgb(hex);
  if (!p) return false;
  return (0.299 * p.r + 0.587 * p.g + 0.114 * p.b) >= 235;
}

function _fontKeyForTextBox(tb) {
  const fam = tb?.fontFamily === 'serif' || tb?.fontFamily === 'mono' ? tb.fontFamily : 'sans';
  const bold = !!tb?.bold;
  const italic = !!tb?.italic;
  return `${fam}|${bold ? 1 : 0}|${italic ? 1 : 0}`;
}

function _standardFontName(fam, bold, italic) {
  if (fam === 'serif') {
    if (bold && italic) return StandardFonts.TimesRomanBoldItalic;
    if (bold) return StandardFonts.TimesRomanBold;
    if (italic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (fam === 'mono') {
    if (bold && italic) return StandardFonts.CourierBoldOblique;
    if (bold) return StandardFonts.CourierBold;
    if (italic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  // 'sans' e 'hand' usano Helvetica per wrapping/testo vettoriale affidabile
  if (bold && italic) return StandardFonts.HelveticaBoldOblique;
  if (bold) return StandardFonts.HelveticaBold;
  if (italic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

function _wrapTextForPdfFont(text, pdfFont, pdfFontSize, maxPdfWidth) {
  const paragraphs = (typeof text === 'string' ? text : '').split(/\r?\n/);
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
      if (pdfFont.widthOfTextAtSize(candidate, pdfFontSize) <= maxPdfWidth) {
        currentLine = candidate;
      } else {
        if (currentLine !== '') {
          lines.push(currentLine);
          currentLine = '';
        }
        if (pdfFont.widthOfTextAtSize(word, pdfFontSize) <= maxPdfWidth) {
          currentLine = word;
        } else {
          let chunk = '';
          for (let c = 0; c < word.length; c++) {
            const ch = word[c];
            const nextChunk = chunk + ch;
            if (chunk !== '' && pdfFont.widthOfTextAtSize(nextChunk, pdfFontSize) > maxPdfWidth) {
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

  return lines.length > 0 ? lines : [''];
}

function _canFontEncodeText(pdfFont, text) {
  try {
    pdfFont.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

function _yieldFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function _drawVectorPageBackground(pdfPage, options, paperConfig) {
  const { includeBackground, includePattern, includeMargins = true, themeDark } = options;
  const { bgPattern = 'ruled', paperColor = null, patternColor = null } = paperConfig || {};
  const sx = PDF_WIDTH / PAGE_WIDTH;
  const sy = PDF_HEIGHT / PAGE_HEIGHT;

  // Se lo sfondo è stato rimosso (carta bianca), evita linee bianche/invisibili
  const safeCustomPattern = (!includeBackground && patternColor && _isNearWhite(patternColor))
    ? null
    : patternColor;

  const useDarkPalette = includeBackground ? themeDark : false;
  const { bgFill, lineColor, dotColor, marginColor } = resolvePaperColors({
    isDark: useDarkPalette,
    paperColor: includeBackground ? paperColor : null,
    patternColor: safeCustomPattern
  });

  const bgHex = includeBackground ? bgFill : '#ffffff';

  if (includeBackground && bgHex.toLowerCase() !== '#ffffff') {
    pdfPage.drawRectangle({
      x: 0,
      y: 0,
      width: PDF_WIDTH,
      height: PDF_HEIGHT,
      color: _rgbFromHex(bgHex)
    });
  }

  const drawPattern = !!(includePattern && bgPattern !== 'blank');
  const drawMargins = !!includeMargins;
  if (!drawPattern && !drawMargins) return;

  const spec = buildPaperPatternPrimitives(bgPattern, PAGE_WIDTH, PAGE_HEIGHT, {
    includePattern: drawPattern,
    showMargins: drawMargins
  });
  if (spec.lines.length > 0) {
    const color = _rgbFromHex(lineColor, '#e4e4e7');
    const thickness = Math.max(0.5, (spec.lineWidth || 1) * ((sx + sy) * 0.5));
    for (let i = 0; i < spec.lines.length; i++) {
      const ln = spec.lines[i];
      pdfPage.drawLine({
        start: { x: ln.x1 * sx, y: PDF_HEIGHT - ln.y1 * sy },
        end: { x: ln.x2 * sx, y: PDF_HEIGHT - ln.y2 * sy },
        thickness,
        color
      });
    }
  }
  if (spec.dots.length > 0) {
    const color = _rgbFromHex(dotColor, '#a1a1aa');
    const radiusScale = (sx + sy) * 0.5;
    for (let i = 0; i < spec.dots.length; i++) {
      const dt = spec.dots[i];
      pdfPage.drawCircle({
        x: dt.x * sx,
        y: PDF_HEIGHT - dt.y * sy,
        size: dt.r * radiusScale,
        color
      });
    }
  }
  if (spec.marginLines.length > 0) {
    const color = _rgbFromHex(marginColor, '#f5c2c7');
    const thickness = Math.max(0.45, (spec.marginLineWidth || 0.9) * ((sx + sy) * 0.5));
    for (let i = 0; i < spec.marginLines.length; i++) {
      const ln = spec.marginLines[i];
      pdfPage.drawLine({
        start: { x: ln.x1 * sx, y: PDF_HEIGHT - ln.y1 * sy },
        end: { x: ln.x2 * sx, y: PDF_HEIGHT - ln.y2 * sy },
        thickness,
        color
      });
    }
  }
}

function _mapPdfBlendMode(blendMode) {
  if (blendMode === 'multiply') return BlendMode.Multiply;
  if (blendMode === 'screen') return BlendMode.Screen;
  return undefined;
}

function _drawVectorTextBox(pdfPage, entry, { sx, sy, effectiveInkDark, opacityOverride = null }) {
  const { tb, pdfFont } = entry;
  const width = Math.max(80, tb.width || 240);
  const fontSize = Math.max(10, Math.min(72, tb.fontSize || 18));
  const pdfFontSize = fontSize * sy;
  const maxPdfW = Math.max(10, (width - TEXT_PAD_X * 2) * sx);
  const lines = _wrapTextForPdfFont(tb.text, pdfFont, pdfFontSize, maxPdfW);
  const placements = computePdfTextBoxPlacements(tb, {
    lines,
    sx,
    sy,
    pdfHeight: PDF_HEIGHT,
    measureLineWidth: (line, sz) => pdfFont.widthOfTextAtSize(line, sz)
  });
  const effectiveHex = getEffectiveColor(tb.color || '#000000', effectiveInkDark);
  const color = _rgbFromHex(effectiveHex, effectiveInkDark ? '#FFFFFF' : '#000000');

  for (let l = 0; l < placements.length; l++) {
    const item = placements[l];
    const drawOpts = {
      x: item.x,
      y: item.y,
      size: item.size,
      font: pdfFont,
      color
    };
    if (opacityOverride !== null) {
      drawOpts.opacity = opacityOverride;
    }
    if (item.rotateDeg !== 0) {
      drawOpts.rotate = degrees(item.rotateDeg);
    }
    pdfPage.drawText(item.line, drawOpts);
  }
}

/**
 * Prepara un payload serializzabile (senza riferimenti DOM o cache non-clonabili)
 * da inviare a `pdf-export.worker.js` o a `buildPdfDocumentCore`.
 */
export function serializePagesForPdfExport(pagesToExport) {
  if (!Array.isArray(pagesToExport)) return [];
  return pagesToExport.map((p, idx) => {
    const rawStrokes = Array.isArray(p?.strokes) ? p.strokes : [];
    const strokes = [];
    for (let i = 0; i < rawStrokes.length; i++) {
      const s = serializeStrokeForRenderWorker(rawStrokes[i]);
      if (s && s.points.length > 0) strokes.push(s);
    }
    const rawBoxes = Array.isArray(p?.textBoxes) ? p.textBoxes : [];
    const textBoxes = [];
    for (let i = 0; i < rawBoxes.length; i++) {
      const tb = rawBoxes[i];
      if (!tb || typeof tb !== 'object') continue;
      textBoxes.push({
        id: tb.id || `tb_${idx}_${i}`,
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
    return {
      index: p?.index != null ? p.index : idx,
      strokes,
      textBoxes
    };
  });
}

/**
 * Costruisce i byte del PDF A4 (vettoriale + eventuali batch raster su `OffscreenCanvas`/`<canvas>`).
 *
 * @param {object} payload
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<Uint8Array>}
 */
export async function buildPdfDocumentCore(payload, onProgress = null) {
  const {
    pages = [],
    options = {},
    notebookTitle = '',
    paperConfig = {},
    platformFamily = 'desktop',
    defaultSmoothing = 0.5,
    caps = null
  } = payload || {};

  const { includeBackground = true, themeDark = false } = options;
  const { paperColor = null } = paperConfig;
  const effectiveInkDark = includeBackground ? isPaperDark(themeDark, paperColor) : false;
  const sx = PDF_WIDTH / PAGE_WIDTH;
  const sy = PDF_HEIGHT / PAGE_HEIGHT;

  const pdfDoc = await PDFDocument.create();
  if (notebookTitle) {
    try { pdfDoc.setTitle(String(notebookTitle)); } catch {}
  }
  try { pdfDoc.setCreator('InkNote Studio'); } catch {}

  const fontCache = new Map();
  const getFontForTextBox = async (tb) => {
    const key = _fontKeyForTextBox(tb);
    if (fontCache.has(key)) return fontCache.get(key);
    const fam = tb?.fontFamily === 'serif' || tb?.fontFamily === 'mono' ? tb.fontFamily : 'sans';
    const stdName = _standardFontName(fam, !!tb?.bold, !!tb?.italic);
    const font = await pdfDoc.embedFont(stdName);
    fontCache.set(key, font);
    return font;
  };

  let offCanvas = null;
  let offCtx = null;
  const ensureRasterSurface = () => {
    if (!offCanvas) {
      offCanvas = createCanvasSurface(
        Math.floor(PAGE_WIDTH * EXPORT_DPR),
        Math.floor(PAGE_HEIGHT * EXPORT_DPR)
      );
      if (!offCanvas) {
        throw new Error('Superficie canvas non disponibile per rasterizzazione PDF');
      }
      offCtx = offCanvas.getContext('2d');
      if (!offCtx) {
        throw new Error('Contesto 2D non disponibile per rasterizzazione PDF');
      }
    }
    return { offCanvas, offCtx };
  };

  const rasterizeToPdfPage = async (pdfPage, pageData, { strokes = [], textBoxes = [], textBoxFilter = null, skipTextBoxes = true }) => {
    const { offCanvas: canvas, offCtx: ctx } = ensureRasterSurface();
    const fake = {
      canvas,
      ctx,
      dpr: EXPORT_DPR,
      overlayCanvas: null,
      overlayCtx: null,
      overlayDpr: 0,
      strokes,
      textBoxes,
      _isExport: true,
      index: pageData.index,
      wrapper: null
    };
    redrawPageCanvas(fake, themeDark, {
      skipBackground: true,
      skipTextBoxes,
      textBoxFilter,
      inkDark: effectiveInkDark,
      renderOpts: {
        platformFamily,
        defaultSmoothing,
        caps
      }
    });
    const pngBytes = await canvasSurfaceToPngBytes(canvas);
    const pngImage = await pdfDoc.embedPng(pngBytes);
    pdfPage.drawImage(pngImage, {
      x: 0,
      y: 0,
      width: PDF_WIDTH,
      height: PDF_HEIGHT
    });
  };

  try {
    for (let idx = 0; idx < pages.length; idx++) {
      const pageData = pages[idx];
      if (onProgress) onProgress(idx + 1, pages.length);

      const pdfPage = pdfDoc.addPage([PDF_WIDTH, PDF_HEIGHT]);
      _drawVectorPageBackground(pdfPage, options, paperConfig);

      // 1. Tratti: esportazione vettoriale nativa + batch raster HD solo per la matita (in ordine Z)
      const strokeBatches = partitionStrokesForPdfExport(pageData.strokes || []);
      let setRoundJoinOnPage = false;

      for (let b = 0; b < strokeBatches.length; b++) {
        const batch = strokeBatches[b];
        if (batch.type === 'raster') {
          await rasterizeToPdfPage(pdfPage, pageData, {
            strokes: batch.strokes,
            textBoxes: [],
            skipTextBoxes: true
          });
          continue;
        }

        for (let sIdx = 0; sIdx < batch.strokes.length; sIdx++) {
          const stroke = batch.strokes[sIdx];
          const vec = computeStrokePdfVector(stroke, {
            effectiveInkDark,
            sx,
            sy,
            platformFamily,
            defaultSmoothing,
            caps
          });
          if (!vec) continue;

          const blend = _mapPdfBlendMode(vec.blendMode);
          const color = _rgbFromHex(vec.colorHex, effectiveInkDark ? '#FFFFFF' : '#000000');

          if (vec.kind === 'fill') {
            const opts = {
              x: 0,
              y: PDF_HEIGHT,
              scale: 1,
              color,
              opacity: vec.opacity
            };
            if (blend) opts.blendMode = blend;
            pdfPage.drawSvgPath(vec.svgPath, opts);
          } else {
            if (!setRoundJoinOnPage) {
              pdfPage.pushOperators(setLineJoin(LineJoinStyle.Round));
              setRoundJoinOnPage = true;
            }
            const opts = {
              x: 0,
              y: PDF_HEIGHT,
              scale: 1,
              borderColor: color,
              borderWidth: vec.lineWidth,
              borderOpacity: vec.opacity,
              borderLineCap: LineCapStyle.Round
            };
            if (vec.dashArray && vec.dashArray.length > 0) {
              opts.borderDashArray = vec.dashArray;
            }
            if (blend) opts.blendMode = blend;
            pdfPage.drawSvgPath(vec.svgPath, opts);
          }
        }
      }

      // 2. Caselle di testo: 'sans'/'serif'/'mono' WinAnsi vettoriali; 'hand' e non-WinAnsi raster HD
      const textBoxes = Array.isArray(pageData.textBoxes) ? pageData.textBoxes : [];
      const vectorBoxes = [];
      const searchableOverlayBoxes = [];
      const fallbackTextIds = new Set();

      for (let i = 0; i < textBoxes.length; i++) {
        const tb = textBoxes[i];
        if (!tb || typeof tb.text !== 'string' || tb.text.trim() === '') continue;

        const pdfFont = await getFontForTextBox(tb);
        const testText = tb.text.replace(/\r?\n/g, ' ');
        const canEncode = _canFontEncodeText(pdfFont, testText);

        if (tb.fontFamily === 'hand') {
          if (tb.id) fallbackTextIds.add(tb.id);
          if (canEncode) searchableOverlayBoxes.push({ tb, pdfFont });
        } else if (canEncode) {
          vectorBoxes.push({ tb, pdfFont });
        } else if (tb.id) {
          fallbackTextIds.add(tb.id);
        }
      }

      // Layer invisibile ricercabile sotto ai box 'hand' WinAnsi
      for (let i = 0; i < searchableOverlayBoxes.length; i++) {
        _drawVectorTextBox(pdfPage, searchableOverlayBoxes[i], {
          sx,
          sy,
          effectiveInkDark,
          opacityOverride: 0
        });
      }

      // Rendering HD dei box 'hand' o con caratteri Unicode/emoji fuori WinAnsi
      if (fallbackTextIds.size > 0) {
        await rasterizeToPdfPage(pdfPage, pageData, {
          strokes: [],
          textBoxes,
          skipTextBoxes: false,
          textBoxFilter: (tb) => fallbackTextIds.has(tb.id)
        });
      }

      // Disegna le caselle di testo vettoriali selezionabili (con eventuale rotazione)
      for (let i = 0; i < vectorBoxes.length; i++) {
        _drawVectorTextBox(pdfPage, vectorBoxes[i], {
          sx,
          sy,
          effectiveInkDark
        });
      }

      if (idx < pages.length - 1) {
        await _yieldFrame();
      }
    }
  } finally {
    if (offCanvas) {
      releaseCanvasSurface(offCanvas);
      offCanvas = null;
      offCtx = null;
    }
  }

  return pdfDoc.save();
}
