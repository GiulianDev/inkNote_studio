/**
 * @module notebook/render/paper-pattern-spec
 *
 * Specifica pura delle coordinate di righe, quadretti e punti del foglio,
 * condivisa tra rendering canvas (`paper-background.js`) ed esportazione PDF
 * (`export-pdf.js`) per garantire allineamento 1:1 tra editor e PDF.
 */

export const PAPER_PATTERN_DEFAULTS = {
  ruledStartY: 60,
  ruledStepY: 32,
  gridStep: 25,
  dotsStartX: 20,
  dotsStepX: 20,
  dotsStartY: 20,
  dotsStepY: 24,
  dotRadius: 1.2,
  lineWidth: 1
};

/**
 * Genera le primitive geometriche nello spazio logico della pagina (`pageWidth x pageHeight`)
 * esattamente con gli stessi passi e margini del foglio nell'editor.
 */
export function buildPaperPatternPrimitives(patternName, pageWidth = 794, pageHeight = 1123) {
  const w = Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : 794;
  const h = Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 1123;
  const lines = [];
  const dots = [];

  if (patternName === 'ruled') {
    for (let y = PAPER_PATTERN_DEFAULTS.ruledStartY; y < h; y += PAPER_PATTERN_DEFAULTS.ruledStepY) {
      lines.push({ x1: 0, y1: y, x2: w, y2: y });
    }
    return { kind: 'ruled', lineWidth: PAPER_PATTERN_DEFAULTS.lineWidth, dotRadius: 0, lines, dots };
  }

  if (patternName === 'grid') {
    for (let x = 0; x < w; x += PAPER_PATTERN_DEFAULTS.gridStep) {
      lines.push({ x1: x, y1: 0, x2: x, y2: h });
    }
    for (let y = 0; y < h; y += PAPER_PATTERN_DEFAULTS.gridStep) {
      lines.push({ x1: 0, y1: y, x2: w, y2: y });
    }
    return { kind: 'grid', lineWidth: PAPER_PATTERN_DEFAULTS.lineWidth, dotRadius: 0, lines, dots };
  }

  if (patternName === 'dots') {
    for (let x = PAPER_PATTERN_DEFAULTS.dotsStartX; x < w; x += PAPER_PATTERN_DEFAULTS.dotsStepX) {
      for (let y = PAPER_PATTERN_DEFAULTS.dotsStartY; y < h; y += PAPER_PATTERN_DEFAULTS.dotsStepY) {
        dots.push({ x, y, r: PAPER_PATTERN_DEFAULTS.dotRadius });
      }
    }
    return { kind: 'dots', lineWidth: 0, dotRadius: PAPER_PATTERN_DEFAULTS.dotRadius, lines, dots };
  }

  return { kind: 'blank', lineWidth: 0, dotRadius: 0, lines, dots };
}
