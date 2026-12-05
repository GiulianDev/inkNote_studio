// ============================================================
// COSTANTI & HELPER PURI PER CANVAS, COLORI E DIMENSIONI PAGINA
// ============================================================

export const PAGE_WIDTH = 794;
export const PAGE_HEIGHT = 1123;
export const PULL_THRESHOLD = 80;
export const SHAPE_CAPABLE_TOOLS = ['pen', 'pencil', 'marker'];

export function hexToRgbA(hex, alpha) {
  let c = hex.replace('#', '');
  if (c.length === 3) c = c.split('').map(x => x + x).join('');
  const num = parseInt(c, 16);
  return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
}

export function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function parseHexRgb(hex) {
  if (typeof hex !== 'string') return null;
  let c = hex.trim().replace('#', '');
  if (c.length === 3) c = c.split('').map(x => x + x).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(c)) return null;
  const num = parseInt(c, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255
  };
}

export function isDarkColorHex(hex) {
  const rgb = parseHexRgb(hex);
  if (!rgb) return false;
  return (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) < 128;
}

export function isPaperDark(themeDark, paperColor = null) {
  if (paperColor) {
    const rgb = parseHexRgb(paperColor);
    if (rgb) return (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) < 128;
  }
  return !!themeDark;
}

export function getEffectiveColor(color, forceDark) {
  if (!color) return '#000000';
  const isDarkColor = (color === '#000000' || color === '#0f172a' || color === '#090d16' || color === 'black');
  if (forceDark && isDarkColor) return '#FFFFFF';
  if (!forceDark && (color === '#FFFFFF' || color === '#ffffff')) return '#000000';
  return color;
}

const _baseSizeCache = { raw: -1, size: 0 };
export function sliderToBaseSize(rawSliderValue) {
  const v = Math.max(1, Math.min(25, rawSliderValue || 3));
  if (_baseSizeCache.raw === v) return _baseSizeCache.size;
  let mapped;
  if (v === 1) mapped = 0.52;
  else if (v === 2) mapped = 1.0;
  else if (v === 3) mapped = 1.65;
  else mapped = v;
  const s = 0.5 * Math.pow(mapped, 0.75);
  _baseSizeCache.raw = v;
  _baseSizeCache.size = s;
  return s;
}
