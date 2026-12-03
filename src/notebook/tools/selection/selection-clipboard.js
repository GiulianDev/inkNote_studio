/**
 * @module features/tools/selection-clipboard
 *
 * Logica pura (senza dipendenze DOM) per il calcolo degli offset di incolla
 * tra pagine (Copia, Taglia, Incolla ripetuto, Incolla qui centrato su un punto).
 */

export const DEFAULT_PASTE_STEP_PX = 20;
export const DEFAULT_PASTE_MAX_STEPS = 6;
export const DEFAULT_PAGE_MARGIN_PX = 8;

/**
 * Determina lo spostamento a cascata `(dx, dy)` per un incolla su `targetPageId`:
 * - Su una pagina diversa da sorgente e dall'ultimo incolla -> offset 0.
 * - Subito dopo "Taglia" (`wasCut === true`) nella stessa pagina -> primo incolla a offset 0.
 * - Incolla ripetuti nella stessa pagina -> cascata di `stepPx` modulo `maxSteps`.
 *
 * @param {object} params
 * @param {string|null} [params.sourcePageId]
 * @param {string|null} [params.lastTargetPageId]
 * @param {string|null} [params.targetPageId]
 * @param {number} [params.targetPasteCount=0]
 * @param {boolean} [params.wasCut=false]
 * @param {number} [params.stepPx=20]
 * @param {number} [params.maxSteps=6]
 * @returns {{
 *   dx: number,
 *   dy: number,
 *   nextTargetPasteCount: number,
 *   nextLastTargetPageId: string|null
 * }}
 */
export function resolveClipboardPasteOffset({
  sourcePageId = null,
  lastTargetPageId = null,
  targetPageId = null,
  targetPasteCount = 0,
  wasCut = false,
  stepPx = DEFAULT_PASTE_STEP_PX,
  maxSteps = DEFAULT_PASTE_MAX_STEPS
} = {}) {
  const safeMaxSteps = Math.max(1, Math.floor(Number(maxSteps) || DEFAULT_PASTE_MAX_STEPS));
  const safeStepPx = Number.isFinite(Number(stepPx)) ? Number(stepPx) : DEFAULT_PASTE_STEP_PX;

  const isSameAsLastTarget = Boolean(targetPageId && lastTargetPageId && targetPageId === lastTargetPageId);
  const count = isSameAsLastTarget ? Math.max(0, Math.floor(Number(targetPasteCount) || 0)) : 0;

  const isSameAsSourceOnFirstPaste = count === 0 && Boolean(sourcePageId && targetPageId && sourcePageId === targetPageId);
  const stepIndex = (isSameAsSourceOnFirstPaste && !wasCut)
    ? 1
    : (count % safeMaxSteps);

  const offset = stepIndex * safeStepPx;
  return {
    dx: offset,
    dy: offset,
    nextTargetPasteCount: (isSameAsSourceOnFirstPaste && !wasCut) ? 2 : count + 1,
    nextLastTargetPageId: targetPageId || null
  };
}

/**
 * Calcola il delta `(dx, dy)` necessario per centrare un bounding box sul punto `atPoint`,
 * clampando entro i bordi della pagina con margine di sicurezza.
 *
 * @param {object} params
 * @param {{ minX: number, maxX: number, minY: number, maxY: number } | null} params.bbox
 * @param {{ x: number, y: number } | null} params.atPoint
 * @param {number} params.pageWidth
 * @param {number} params.pageHeight
 * @param {number} [params.margin=8]
 * @returns {{ dx: number, dy: number }}
 */
export function computeCenterPasteDelta({
  bbox,
  atPoint,
  pageWidth,
  pageHeight,
  margin = DEFAULT_PAGE_MARGIN_PX
} = {}) {
  if (!bbox || !atPoint || !Number.isFinite(atPoint.x) || !Number.isFinite(atPoint.y)) {
    return { dx: 0, dy: 0 };
  }

  const m = Math.max(0, Number(margin) || 0);
  const pw = Math.max(m * 2 + 1, Number(pageWidth) || 0);
  const ph = Math.max(m * 2 + 1, Number(pageHeight) || 0);

  const cx = (bbox.minX + bbox.maxX) * 0.5;
  const cy = (bbox.minY + bbox.maxY) * 0.5;
  let dx = atPoint.x - cx;
  let dy = atPoint.y - cy;

  const boxW = bbox.maxX - bbox.minX;
  const boxH = bbox.maxY - bbox.minY;

  if (boxW <= pw - m * 2) {
    if (bbox.maxX + dx > pw - m) dx = (pw - m) - bbox.maxX;
    if (bbox.minX + dx < m) dx = m - bbox.minX;
  } else {
    dx = (pw * 0.5) - cx;
  }

  if (boxH <= ph - m * 2) {
    if (bbox.maxY + dy > ph - m) dy = (ph - m) - bbox.maxY;
    if (bbox.minY + dy < m) dy = m - bbox.minY;
  } else {
    dy = (ph * 0.5) - cy;
  }

  return { dx, dy };
}
