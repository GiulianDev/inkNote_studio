/**
 * @module features/history/history-helpers
 *
 * Funzioni pure di hashing per la deduplicazione degli snapshot Undo/Redo.
 */

export function hashString(h, str) {
  let out = h | 0;
  const s = typeof str === 'string' ? str : String(str ?? '');
  for (let j = 0; j < s.length; j++) {
    out = ((out * 31) + s.charCodeAt(j)) | 0;
  }
  return out | 0;
}

export function computeHistoryStateHash(page, appearance = {}) {
  const bgPattern = appearance?.bgPattern || '';
  const paperColor = appearance?.paperColor || '';
  const patternColor = appearance?.patternColor || '';
  const showMargins = appearance?.showMargins !== false ? 1 : 0;

  if (!page) {
    let h = hashString(-1, bgPattern);
    h = hashString(h, paperColor);
    h = hashString(h, patternColor);
    h = ((h * 31) + showMargins) | 0;
    return h | 0;
  }

  const strokes = Array.isArray(page.strokes) ? page.strokes : [];
  let h = strokes.length | 0;

  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!s) continue;
    const pts = Array.isArray(s.points) ? s.points : [];
    h = hashString(h, s.tool || 'pen');
    h = ((h * 31) + (pts.length | 0)) | 0;
    h = ((h * 31) + (s.size | 0)) | 0;
    h = ((h * 31) + (((s.opacity != null ? s.opacity : 1.0) * 1000) | 0)) | 0;
    h = hashString(h, s.style || 'solid');
    h = hashString(h, s.color || '#000000');

    for (let k = 0; k < pts.length; k++) {
      const pt = pts[k];
      if (!pt) continue;
      h = ((h * 31) + Math.round((pt.x || 0) * 100)) | 0;
      h = ((h * 31) + Math.round((pt.y || 0) * 100)) | 0;
      h = ((h * 31) + Math.round(((pt.pressure != null ? pt.pressure : 0.5)) * 1000)) | 0;
    }
  }

  const textBoxes = Array.isArray(page.textBoxes) ? page.textBoxes : [];
  h = ((h * 31) + (textBoxes.length | 0)) | 0;
  for (let i = 0; i < textBoxes.length; i++) {
    const tb = textBoxes[i];
    if (!tb) continue;
    h = hashString(h, tb.id || '');
    h = hashString(h, tb.text || '');
    h = ((h * 31) + Math.round((tb.x || 0) * 10)) | 0;
    h = ((h * 31) + Math.round((tb.y || 0) * 10)) | 0;
    h = ((h * 31) + Math.round((tb.width || 0) * 10)) | 0;
    h = ((h * 31) + Math.round((tb.height || 0) * 10)) | 0;
    h = ((h * 31) + Math.round(tb.fontSize || 18)) | 0;
    h = ((h * 31) + Math.round((tb.angle || 0) * 10000)) | 0;
    h = ((h * 31) + (tb.bold ? 1 : 0) + (tb.italic ? 2 : 0)) | 0;
    h = hashString(h, tb.fontFamily || 'sans');
    h = hashString(h, tb.align || 'left');
    h = hashString(h, tb.color || '#000000');
  }

  h = hashString(h, bgPattern);
  h = hashString(h, paperColor);
  h = hashString(h, patternColor);
  h = ((h * 31) + showMargins) | 0;
  return h | 0;
}

/**
 * Determina se il ripristino di una pagina da snapshot (Undo/Redo)
 * deve pulire la selezione lazo o un tracciato lazo attivo sulla pagina.
 */
export function shouldClearSelectionOnRestore({
  hasSelection = false,
  hasLassoPath = false,
  selectionPageId = null,
  targetPageId = null,
  targetPageIndex = -1,
  activePageIndex = -1
} = {}) {
  if (!hasSelection && !hasLassoPath) return false;
  if (selectionPageId && targetPageId) {
    return selectionPageId === targetPageId;
  }
  return targetPageIndex === activePageIndex;
}

