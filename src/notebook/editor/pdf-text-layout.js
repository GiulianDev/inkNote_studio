/**
 * @module notebook/editor/pdf-text-layout
 *
 * Calcolo puro del posizionamento e della rotazione delle righe di una casella di testo
 * dallo spazio canvas (Y-down, angolo orario in radianti) allo spazio PDF (Y-up, gradi antiorari).
 */

import { normalizeTextBoxAngle } from '../render/stroke-geometry.js';
import {
  TEXT_PAD_X,
  TEXT_PAD_Y,
  TEXT_LINE_HEIGHT_MULT
} from '../render/text-box-render.js';

export function computePdfTextBoxPlacements(tb, {
  lines = [],
  sx = 1,
  sy = 1,
  pdfHeight = 841.89,
  measureLineWidth
} = {}) {
  const width = Math.max(80, tb?.width || 240);
  const fontSize = Math.max(10, Math.min(72, tb?.fontSize || 18));
  const pdfFontSize = fontSize * sy;
  const lineHeight = fontSize * TEXT_LINE_HEIGHT_MULT;
  const height = Math.max(
    tb?.height || 0,
    Math.ceil(Math.max(lineHeight + TEXT_PAD_Y * 2, lines.length * lineHeight + TEXT_PAD_Y * 2))
  );
  const topOffset = (lineHeight - fontSize) * 0.5;
  const align = tb?.align === 'center' || tb?.align === 'right' ? tb.align : 'left';
  const angle = normalizeTextBoxAngle(tb?.angle);
  const rotateDeg = angle === 0 ? 0 : -(angle * 180) / Math.PI;
  const cx = (tb?.x || 0) + width * 0.5;
  const cy = (tb?.y || 0) + height * 0.5;
  const cos = angle === 0 ? 1 : Math.cos(angle);
  const sin = angle === 0 ? 0 : Math.sin(angle);

  const items = [];
  for (let l = 0; l < lines.length; l++) {
    const line = lines[l];
    if (!line) continue;

    let canvasX = (tb?.x || 0) + TEXT_PAD_X;
    if (align === 'center' || align === 'right') {
      const pdfLineW = typeof measureLineWidth === 'function'
        ? measureLineWidth(line, pdfFontSize)
        : 0;
      const canvasLineW = sx > 0 ? (pdfLineW / sx) : pdfLineW;
      if (align === 'center') {
        canvasX = (tb?.x || 0) + width * 0.5 - canvasLineW * 0.5;
      } else {
        canvasX = (tb?.x || 0) + width - TEXT_PAD_X - canvasLineW;
      }
    }

    const canvasTopY = (tb?.y || 0) + TEXT_PAD_Y + topOffset + l * lineHeight;
    const canvasBaselineY = canvasTopY + fontSize * 0.82;

    let worldX = canvasX;
    let worldY = canvasBaselineY;
    if (angle !== 0) {
      const ox = canvasX - cx;
      const oy = canvasBaselineY - cy;
      worldX = cx + ox * cos - oy * sin;
      worldY = cy + ox * sin + oy * cos;
    }

    items.push({
      line,
      x: worldX * sx,
      y: pdfHeight - worldY * sy,
      size: pdfFontSize,
      rotateDeg
    });
  }

  return items;
}
