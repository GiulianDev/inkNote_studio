/**
 * @module features/tools/text-helpers
 *
 * Funzioni pure di normalizzazione e generazione ID per le caselle di testo.
 * Estratto da text.js per evitare cicli con `history/history.js`.
 */

import { PAGE_WIDTH } from '../render/canvas-helpers.js';
import { normalizeTextBoxAngle } from '../render/stroke-geometry.js';
import {
  TEXT_FONTS,
  TEXT_LINE_HEIGHT_MULT,
  TEXT_PAD_Y
} from '../render/text-box-render.js';

export const DEFAULT_BOX_WIDTH = 260;
export const MIN_BOX_WIDTH = 80;

export function generateTextBoxId() {
  return `tb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function normalizeTextBox(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = typeof raw.text === 'string' ? raw.text : '';
  const fontSize = typeof raw.fontSize === 'number'
    ? Math.max(10, Math.min(72, Math.round(raw.fontSize)))
    : 18;
  const width = typeof raw.width === 'number'
    ? Math.max(MIN_BOX_WIDTH, Math.min(PAGE_WIDTH - 16, raw.width))
    : DEFAULT_BOX_WIDTH;
  const x = typeof raw.x === 'number' ? raw.x : 40;
  const y = typeof raw.y === 'number' ? raw.y : 60;
  const height = typeof raw.height === 'number'
    ? Math.max(24, raw.height)
    : Math.ceil(fontSize * TEXT_LINE_HEIGHT_MULT + TEXT_PAD_Y * 2);

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : generateTextBoxId(),
    x,
    y,
    width,
    height,
    angle: normalizeTextBoxAngle(raw.angle),
    text,
    fontFamily: TEXT_FONTS[raw.fontFamily] ? raw.fontFamily : 'sans',
    fontSize,
    bold: !!raw.bold,
    italic: !!raw.italic,
    align: raw.align === 'center' || raw.align === 'right' ? raw.align : 'left',
    color: typeof raw.color === 'string' && raw.color ? raw.color : '#000000'
  };
}

export function normalizeTextBoxes(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const nb = normalizeTextBox(list[i]);
    if (nb) out.push(nb);
  }
  return out;
}
