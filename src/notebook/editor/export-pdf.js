// ============================================================
// EXPORT PDF (Vettoriale nativo A4 via pdf-lib + fallback raster HD)
//
// Caratteristiche:
//   - Modale opzioni: Tutte le pagine / Solo pagina corrente,
//     Tema chiaro/scuro, toggle "Includi colore sfondo",
//     toggle "Includi righe / quadretti / punti".
//   - Sfondo e pattern (righe/quadretti/punti) condivisi con
//     `paper-pattern-spec.js` per allineamento 1:1 con l'editor.
//   - Tratti (penna, pennarello, evidenziatore) esportati come path
//     vettoriali PDF (mantenendo in raster HD solo la matita grafite
//     e i testi non-WinAnsi o font 'hand', preservando l'ordine Z).
//   - Caselle di testo esportate come testo PDF vettoriale ruotabile
//     selezionabile e ricercabile (font 'hand' preservato via raster HD
//     con layer di testo invisibile ricercabile sottostante).
// ============================================================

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
import { state } from '../../shared/core/state.js';
import { getSettings } from '../../shared/core/app-settings.js';
import { getCurrentNotebook } from '../../shared/persistence/session.js';
import { finalizePendingShape } from '../tools/shapes/shapes.js';
import { commitActiveTextBox } from '../tools/text.js';
import { closeAllEditorMenus } from '../toolbar/toolbar.js';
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
  escapeHtml,
  sanitizeDownloadFilename
} from '../../shared/core/helpers.js';
import { saveExportFile } from '../../shared/platform/desktop-bridge.js';
import { showToast } from '../../shared/ui-components/toast.js';
import { openModalOverlay } from '../../shared/ui-components/modal.js';

const PDF_WIDTH = 595.28;   // A4 width in pt
const PDF_HEIGHT = 841.89;  // A4 height in pt
const EXPORT_DPR = 2;

function _buildPdfExportFilename(rawTitle, { scope = 'all', pageNumber = 1 } = {}) {
  const safeTitle = sanitizeDownloadFilename(rawTitle, 'quaderno');
  if (scope === 'current') {
    const safePage = Math.max(1, Math.floor(Number(pageNumber) || 1));
    return `${safeTitle} - Pagina ${safePage}.pdf`;
  }
  return `${safeTitle}.pdf`;
}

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

function _canvasToPngBytes(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('Impossibile convertire la pagina in PNG'));
        return;
      }
      try {
        const buf = await blob.arrayBuffer();
        resolve(new Uint8Array(buf));
      } catch (err) {
        reject(err);
      }
    }, 'image/png');
  });
}

function _yieldFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function _drawVectorPageBackground(pdfPage, options) {
  const { includeBackground, includePattern, includeMargins = true, themeDark } = options;
  const sx = PDF_WIDTH / PAGE_WIDTH;
  const sy = PDF_HEIGHT / PAGE_HEIGHT;

  // Se lo sfondo è stato rimosso (carta bianca), evita linee bianche/invisibili
  const safeCustomPattern = (!includeBackground && state.patternColor && _isNearWhite(state.patternColor))
    ? null
    : state.patternColor;

  const useDarkPalette = includeBackground ? themeDark : false;
  const { bgFill, lineColor, dotColor, marginColor } = resolvePaperColors({
    isDark: useDarkPalette,
    paperColor: includeBackground ? state.paperColor : null,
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

  const drawPattern = !!(includePattern && state.bgPattern !== 'blank');
  const drawMargins = !!includeMargins;
  if (!drawPattern && !drawMargins) return;

  const spec = buildPaperPatternPrimitives(state.bgPattern, PAGE_WIDTH, PAGE_HEIGHT, {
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

async function _buildPdfDocument(pagesToExport, options, onProgress) {
  const { includeBackground, themeDark } = options;
  const effectiveInkDark = includeBackground ? isPaperDark(themeDark, state.paperColor) : false;
  const sx = PDF_WIDTH / PAGE_WIDTH;
  const sy = PDF_HEIGHT / PAGE_HEIGHT;
  const platformFamily = state.platform?.family || 'desktop';
  const defaultSmoothing = state.smoothing;

  const pdfDoc = await PDFDocument.create();
  const nb = getCurrentNotebook();
  if (nb?.title) {
    try { pdfDoc.setTitle(String(nb.title)); } catch {}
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

  // Un solo canvas offscreen inizializzato solo se servono batch raster (matita, font 'hand', non-WinAnsi)
  let offCanvas = null;
  let offCtx = null;
  const ensureRasterSurface = () => {
    if (!offCanvas) {
      offCanvas = document.createElement('canvas');
      offCanvas.width = Math.floor(PAGE_WIDTH * EXPORT_DPR);
      offCanvas.height = Math.floor(PAGE_HEIGHT * EXPORT_DPR);
      offCtx = offCanvas.getContext('2d');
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
      wrapper: pageData.wrapper
    };
    redrawPageCanvas(fake, themeDark, {
      skipBackground: true,
      skipTextBoxes,
      textBoxFilter,
      inkDark: effectiveInkDark
    });
    const pngBytes = await _canvasToPngBytes(canvas);
    const pngImage = await pdfDoc.embedPng(pngBytes);
    pdfPage.drawImage(pngImage, {
      x: 0,
      y: 0,
      width: PDF_WIDTH,
      height: PDF_HEIGHT
    });
  };

  try {
    for (let idx = 0; idx < pagesToExport.length; idx++) {
      const pageData = pagesToExport[idx];
      if (onProgress) onProgress(idx + 1, pagesToExport.length);

      const pdfPage = pdfDoc.addPage([PDF_WIDTH, PDF_HEIGHT]);
      _drawVectorPageBackground(pdfPage, options);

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
            defaultSmoothing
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

      if (idx < pagesToExport.length - 1) {
        await _yieldFrame();
      }
    }
  } finally {
    if (offCanvas) {
      offCanvas.width = 0;
      offCanvas.height = 0;
    }
  }

  return pdfDoc.save();
}

export function exportToPDF() {
  closeAllEditorMenus();
  if (state.pendingShape) finalizePendingShape();
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }
  if (!state.pages || state.pages.length === 0) {
    showToast('Nessuna pagina da esportare', '⚠️');
    return;
  }
  if (document.getElementById('exportPdfModal')) return;

  const settings = getSettings();
  const totalPages = state.pages.length;
  const currentIdx = Math.max(0, Math.min(totalPages - 1, state.activePageIndex || 0));
  const defaultTheme = settings.printTheme === 'dark' ? 'dark' : 'light';
  const hasPattern = state.bgPattern && state.bgPattern !== 'blank';
  const defaultShowMargins = state.showMargins !== false;

  const patternLabels = {
    ruled: 'righe',
    grid: 'quadretti',
    dots: 'punti',
    blank: 'foglio bianco'
  };
  const patternLabel = patternLabels[state.bgPattern] || 'pattern';

  const overlay = document.createElement('div');
  overlay.id = 'exportPdfModal';
  overlay.className = 'fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  overlay.innerHTML = `
    <div class="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
      <div class="px-5 pt-5 pb-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
        <div>
          <h3 class="text-base font-bold text-slate-900 dark:text-white">Esporta PDF</h3>
          <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Testo e tratti vettoriali A4</p>
        </div>
        <button type="button" id="exportPdfCloseBtn" style="touch-action: manipulation;"
          class="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          aria-label="Chiudi">
          <svg class="w-4 h-4 pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>

      <div class="p-5 space-y-4 text-xs">
        <div>
          <span class="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Pagine</span>
          <div class="grid grid-cols-2 gap-2">
            <label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50/70 dark:has-[:checked]:bg-indigo-950/40">
              <input type="radio" name="exportPdfScope" value="all" checked class="accent-indigo-600">
              <span class="font-medium text-slate-800 dark:text-slate-200">Tutte (${totalPages})</span>
            </label>
            <label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50/70 dark:has-[:checked]:bg-indigo-950/40">
              <input type="radio" name="exportPdfScope" value="current" class="accent-indigo-600">
              <span class="font-medium text-slate-800 dark:text-slate-200">Corrente (${currentIdx + 1}/${totalPages})</span>
            </label>
          </div>
        </div>

        <div>
          <span class="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Tema</span>
          <div class="grid grid-cols-2 gap-2">
            <label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50/70 dark:has-[:checked]:bg-indigo-950/40">
              <input type="radio" name="exportPdfTheme" value="light" ${defaultTheme === 'light' ? 'checked' : ''} class="accent-indigo-600">
              <span class="font-medium text-slate-800 dark:text-slate-200">Chiaro (stampa)</span>
            </label>
            <label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50/70 dark:has-[:checked]:bg-indigo-950/40">
              <input type="radio" name="exportPdfTheme" value="dark" ${defaultTheme === 'dark' ? 'checked' : ''} class="accent-indigo-600">
              <span class="font-medium text-slate-800 dark:text-slate-200">Scuro (schermo)</span>
            </label>
          </div>
        </div>

        <div class="space-y-2 pt-1">
          <label class="flex items-start justify-between gap-3 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
            <div>
              <div class="font-semibold text-slate-800 dark:text-slate-200">Includi colore sfondo</div>
              <div class="text-[11px] text-slate-500 dark:text-slate-400">Disattiva per ottenere foglio bianco e risparmiare inchiostro</div>
            </div>
            <input type="checkbox" id="exportPdfIncludeBg" checked class="mt-0.5 w-4 h-4 accent-indigo-600 rounded cursor-pointer shrink-0">
          </label>

          <label class="flex items-start justify-between gap-3 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 ${hasPattern ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'}">
            <div>
              <div class="font-semibold text-slate-800 dark:text-slate-200">Includi ${escapeHtml(patternLabel)}</div>
              <div class="text-[11px] text-slate-500 dark:text-slate-400">${hasPattern ? 'Disattiva per esportare senza griglia o righe' : 'Il quaderno usa già sfondo bianco pulito'}</div>
            </div>
            <input type="checkbox" id="exportPdfIncludePattern" ${hasPattern ? 'checked' : 'disabled'} class="mt-0.5 w-4 h-4 accent-indigo-600 rounded shrink-0 ${hasPattern ? 'cursor-pointer' : ''}">
          </label>

          <label class="flex items-start justify-between gap-3 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
            <div>
              <div class="font-semibold text-slate-800 dark:text-slate-200">Includi margini</div>
              <div class="text-[11px] text-slate-500 dark:text-slate-400">Mostra o nascondi i margini interni del foglio</div>
            </div>
            <input type="checkbox" id="exportPdfIncludeMargins" ${defaultShowMargins ? 'checked' : ''} class="mt-0.5 w-4 h-4 accent-indigo-600 rounded cursor-pointer shrink-0">
          </label>
        </div>

        <p id="exportPdfHint" class="hidden text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl px-3 py-2 leading-relaxed"></p>

        <div id="exportPdfProgressBox" class="hidden space-y-1.5 pt-1">
          <div class="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            <span id="exportPdfProgressText">Preparazione PDF...</span>
            <span id="exportPdfProgressPct" class="tabular-nums">0%</span>
          </div>
          <div class="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div id="exportPdfProgressBar" class="h-full bg-indigo-600 transition-all duration-150" style="width: 0%"></div>
          </div>
        </div>
      </div>

      <div class="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60">
        <button type="button" id="exportPdfCancelBtn" style="touch-action: manipulation;"
          class="px-3.5 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 font-semibold text-xs transition cursor-pointer">
          Annulla
        </button>
        <button type="button" id="exportPdfConfirmBtn" style="touch-action: manipulation;"
          class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
          Scarica PDF
        </button>
      </div>
    </div>
  `;

  let isExporting = false;

  const includeBgInput = overlay.querySelector('#exportPdfIncludeBg');
  const includePatternInput = overlay.querySelector('#exportPdfIncludePattern');
  const includeMarginsInput = overlay.querySelector('#exportPdfIncludeMargins');
  const hintEl = overlay.querySelector('#exportPdfHint');
  const progressBox = overlay.querySelector('#exportPdfProgressBox');
  const progressText = overlay.querySelector('#exportPdfProgressText');
  const progressPct = overlay.querySelector('#exportPdfProgressPct');
  const progressBar = overlay.querySelector('#exportPdfProgressBar');
  const confirmBtn = overlay.querySelector('#exportPdfConfirmBtn');
  const cancelBtn = overlay.querySelector('#exportPdfCancelBtn');
  const closeBtn = overlay.querySelector('#exportPdfCloseBtn');

  const updateHint = () => {
    const themeVal = overlay.querySelector('input[name="exportPdfTheme"]:checked')?.value || 'light';
    const includeBg = !!includeBgInput?.checked;
    const themeDark = themeVal === 'dark';
    const paperIsDark = isPaperDark(themeDark, state.paperColor);

    if (!includeBg && paperIsDark) {
      hintEl.textContent = 'Senza sfondo, il PDF userà carta bianca e adatterà automaticamente inchiostro e testo in scuro per mantenerli leggibili.';
      hintEl.classList.remove('hidden');
    } else if (includeBg && state.paperColor && isPaperDark(themeDark, state.paperColor)) {
      hintEl.textContent = 'Il foglio ha uno sfondo scuro: per stampare risparmiando inchiostro puoi disattivare "Includi colore sfondo".';
      hintEl.classList.remove('hidden');
    } else {
      hintEl.classList.add('hidden');
    }
  };

  overlay.querySelectorAll('input[name="exportPdfTheme"], #exportPdfIncludeBg').forEach(el => {
    el.addEventListener('change', updateHint);
  });
  updateHint();

  const modalCtrl = openModalOverlay(overlay, {
    id: 'exportPdfModal',
    ariaLabel: 'Esporta PDF',
    canClose: () => !isExporting
  });

  const close = () => {
    modalCtrl.close('cancel');
  };

  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);

  confirmBtn.addEventListener('click', async () => {
    if (isExporting) return;
    isExporting = true;

    const scope = overlay.querySelector('input[name="exportPdfScope"]:checked')?.value === 'current'
      ? 'current'
      : 'all';
    const themeMode = overlay.querySelector('input[name="exportPdfTheme"]:checked')?.value === 'dark'
      ? 'dark'
      : 'light';
    const includeBackground = !!includeBgInput?.checked;
    const includePattern = hasPattern && !!includePatternInput?.checked;
    const includeMargins = !!includeMarginsInput?.checked;

    const pagesToExport = scope === 'current'
      ? [state.pages[currentIdx]].filter(Boolean)
      : state.pages;

    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    closeBtn.disabled = true;
    overlay.querySelectorAll('input').forEach(i => { i.disabled = true; });
    progressBox.classList.remove('hidden');

    try {
      const pdfBytes = await _buildPdfDocument(
        pagesToExport,
        { includeBackground, includePattern, includeMargins, themeDark: themeMode === 'dark' },
        (done, total) => {
          const pct = Math.round((done / Math.max(1, total)) * 100);
          progressText.textContent = `Esportazione pagina ${done} di ${total}...`;
          progressPct.textContent = `${pct}%`;
          progressBar.style.width = `${pct}%`;
        }
      );

      const filename = _buildPdfExportFilename(getCurrentNotebook()?.title, {
        scope,
        pageNumber: currentIdx + 1
      });

      const saveResult = await saveExportFile(pdfBytes, filename, {
        mimeType: 'application/pdf',
        filterName: 'Documento PDF',
        extensions: ['pdf']
      });
      if (saveResult.cancelled) {
        isExporting = false;
        confirmBtn.disabled = false;
        cancelBtn.disabled = false;
        closeBtn.disabled = false;
        overlay.querySelectorAll('input').forEach(i => {
          if (i.id === 'exportPdfIncludePattern' && !hasPattern) return;
          i.disabled = false;
        });
        progressBox.classList.add('hidden');
        return;
      }
      showToast('PDF esportato con successo', '📄');
      isExporting = false;
      close();
    } catch (err) {
      console.error('Errore esportazione PDF:', err);
      showToast('Errore durante la creazione del PDF', '⚠️');
      isExporting = false;
      confirmBtn.disabled = false;
      cancelBtn.disabled = false;
      closeBtn.disabled = false;
      overlay.querySelectorAll('input').forEach(i => {
        if (i.id === 'exportPdfIncludePattern' && !hasPattern) return;
        i.disabled = false;
      });
      progressBox.classList.add('hidden');
    }
  });
}