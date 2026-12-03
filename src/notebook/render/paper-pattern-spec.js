/**
 * @module notebook/render/paper-pattern-spec
 *
 * Specifica pura delle coordinate di righe, quadretti, punti a tutta pagina,
 * due margini verticali laterali di stampa A4 e palette predefinita del foglio
 * (Light & Dark stile OneNote), condivisa tra rendering canvas (`paper-background.js`),
 * miniature (`pages-sidebar.js`), controlli UI (`toolbar.js`) ed esportazione PDF (`export-pdf.js`).
 */

export const PAPER_PATTERN_DEFAULTS = {
  marginLeft: 47,
  marginRight: 47,
  ruledStartY: 60,
  ruledStepY: 32,
  gridStep: 25,
  dotsStartX: 20,
  dotsStepX: 20,
  dotsStartY: 20,
  dotsStepY: 24,
  dotRadius: 1.2,
  lineWidth: 1,
  marginLineWidth: 0.9
};

export const DEFAULT_PAPER_PALETTE = {
  light: {
    paper: '#ffffff',
    line: '#e4e4e7',
    dot: '#a1a1aa',
    margin: '#f5c2c7'
  },
  dark: {
    paper: '#131416',
    line: '#1e2d45',
    dot: '#2e4366',
    margin: '#4a262b'
  }
};

/**
 * Restituisce i colori predefiniti del foglio per il tema indicato.
 * In tema scuro adotta una palette nero-carbone stile OneNote con righe blu discrete.
 */
export function getDefaultPaperColors(isDark) {
  return isDark ? DEFAULT_PAPER_PALETTE.dark : DEFAULT_PAPER_PALETTE.light;
}

/**
 * Risolve i colori effettivi (carta, righe, punti, margini) combinando
 * eventuali override dell'utente (`paperColor`, `patternColor`) con i default del tema.
 */
export function resolvePaperColors({ isDark = false, paperColor = null, patternColor = null } = {}) {
  const defaults = getDefaultPaperColors(!!isDark);
  return {
    bgFill: paperColor || defaults.paper,
    lineColor: patternColor || defaults.line,
    dotColor: patternColor || defaults.dot,
    marginColor: defaults.margin
  };
}

/**
 * Restituisce le coordinate X delle due linee verticali dei margini di stampa A4.
 */
export function getPaperMarginBounds(pageWidth = 794, pageHeight = 1123) {
  const w = Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : 794;
  const h = Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 1123;
  const left = Math.min(PAPER_PATTERN_DEFAULTS.marginLeft, Math.floor(w * 0.25));
  const right = Math.max(left + 1, w - Math.min(PAPER_PATTERN_DEFAULTS.marginRight, Math.floor(w * 0.25)));
  return { left, right, top: 0, bottom: h, width: right - left, height: h };
}

/**
 * Genera le primitive geometriche nello spazio logico della pagina (`pageWidth x pageHeight`):
 * - `lines` / `dots`: pattern a tutta pagina (bordo-bordo) come nei fogli tradizionali
 * - `marginLines`: solo due linee verticali laterali leggere per i margini di stampa A4 (`showMargins !== false`)
 */
export function buildPaperPatternPrimitives(
  patternName,
  pageWidth = 794,
  pageHeight = 1123,
  options = {}
) {
  const w = Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : 794;
  const h = Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 1123;
  const includePattern = options.includePattern !== false;
  const showMargins = options.showMargins !== false;

  const bounds = getPaperMarginBounds(w, h);
  const { left, right } = bounds;
  const lines = [];
  const dots = [];
  const marginLines = showMargins
    ? [
        { x1: left, y1: 0, x2: left, y2: h },
        { x1: right, y1: 0, x2: right, y2: h }
      ]
    : [];

  if (!includePattern) {
    return {
      kind: patternName === 'ruled' || patternName === 'grid' || patternName === 'dots' ? patternName : 'blank',
      lineWidth: PAPER_PATTERN_DEFAULTS.lineWidth,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: 0,
      bounds,
      lines,
      dots,
      marginLines
    };
  }

  if (patternName === 'ruled') {
    for (let y = PAPER_PATTERN_DEFAULTS.ruledStartY; y < h; y += PAPER_PATTERN_DEFAULTS.ruledStepY) {
      lines.push({ x1: 0, y1: y, x2: w, y2: y });
    }
    return {
      kind: 'ruled',
      lineWidth: PAPER_PATTERN_DEFAULTS.lineWidth,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: 0,
      bounds,
      lines,
      dots,
      marginLines
    };
  }

  if (patternName === 'grid') {
    for (let x = 0; x < w; x += PAPER_PATTERN_DEFAULTS.gridStep) {
      lines.push({ x1: x, y1: 0, x2: x, y2: h });
    }
    for (let y = 0; y < h; y += PAPER_PATTERN_DEFAULTS.gridStep) {
      lines.push({ x1: 0, y1: y, x2: w, y2: y });
    }
    return {
      kind: 'grid',
      lineWidth: PAPER_PATTERN_DEFAULTS.lineWidth,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: 0,
      bounds,
      lines,
      dots,
      marginLines
    };
  }

  if (patternName === 'dots') {
    for (let x = PAPER_PATTERN_DEFAULTS.dotsStartX; x < w; x += PAPER_PATTERN_DEFAULTS.dotsStepX) {
      for (let y = PAPER_PATTERN_DEFAULTS.dotsStartY; y < h; y += PAPER_PATTERN_DEFAULTS.dotsStepY) {
        dots.push({ x, y, r: PAPER_PATTERN_DEFAULTS.dotRadius });
      }
    }
    return {
      kind: 'dots',
      lineWidth: 0,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: PAPER_PATTERN_DEFAULTS.dotRadius,
      bounds,
      lines,
      dots,
      marginLines
    };
  }

  return {
    kind: 'blank',
    lineWidth: 0,
    marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
    dotRadius: 0,
    bounds,
    lines,
    dots,
    marginLines
  };
}
