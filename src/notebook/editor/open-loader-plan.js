/**
 * @module notebook/editor/open-loader-plan
 *
 * Funzioni pure di pianificazione per il loader di apertura quaderno:
 * - stima lavoro pagina (tratti + caselle testo) per yield granulari su quaderni densi
 * - ordinamento slot pool centrato sulla pagina attiva (active page first)
 * - formattazione titolo dialog di apertura
 */

import { DEFAULT_NOTEBOOK_TITLE, normalizeNotebookTitle } from '../../shared/persistence/notebook-title.js';

/**
 * Stima le unità di lavoro per la preparazione DOM / unpacking di una pagina.
 *
 * @param {{ strokes?: Array, textBoxes?: Array } | null | undefined} pageData
 * @returns {number}
 */
export function countPageWorkUnits(pageData) {
  if (!pageData || typeof pageData !== 'object') return 1;
  const strokeCount = Array.isArray(pageData.strokes) ? pageData.strokes.length : 0;
  const textBoxCount = Array.isArray(pageData.textBoxes) ? pageData.textBoxes.length : 0;
  return 1 + strokeCount + textBoxCount * 2;
}

/**
 * Decide se cedere un tick alla UI durante il caricamento pagine nel DOM.
 * Copre sia quaderni con molte pagine sia quaderni con poche pagine molto dense.
 *
 * @param {object} params
 * @param {number} params.index Indice pagina corrente (0-based)
 * @param {number} params.total Numero totale di pagine
 * @param {number} [params.pendingWorkUnits=0] Unità accumulate dall'ultimo yield
 * @param {number} [params.batchMaxPages=8] Soglia massima di pagine consecutive senza yield
 * @param {number} [params.batchWorkBudget=320] Budget massimo di unità prima di cedere alla UI
 * @returns {boolean}
 */
export function shouldYieldPageBatch({
  index,
  total,
  pendingWorkUnits = 0,
  batchMaxPages = 8,
  batchWorkBudget = 320
}) {
  if (!Number.isFinite(index) || !Number.isFinite(total) || total <= 1) return false;
  if (index < 0 || index >= total - 1) return false;
  const maxPages = Math.max(1, Math.floor(batchMaxPages));
  const workBudget = Math.max(1, Math.floor(batchWorkBudget));
  if (pendingWorkUnits >= workBudget) return true;
  return ((index + 1) % maxPages) === 0;
}

/**
 * Restituisce l'ordine di rendering del pagePool centrato su `activeIndex`,
 * assicurando che la pagina visibile venga disegnata per prima e poi le adiacenti.
 *
 * @param {number} activeIndex
 * @param {number} totalPages
 * @param {number} [radius=2]
 * @returns {number[]}
 */
export function getPoolRenderOrder(activeIndex, totalPages, radius = 2) {
  if (!Number.isFinite(totalPages) || totalPages <= 0) return [];
  const clampedActive = Math.max(0, Math.min(totalPages - 1, Math.floor(activeIndex || 0)));
  const safeRadius = Math.max(0, Math.floor(radius));
  const order = [clampedActive];

  for (let offset = 1; offset <= safeRadius; offset++) {
    const prev = clampedActive - offset;
    const next = clampedActive + offset;
    if (prev >= 0) order.push(prev);
    if (next < totalPages) order.push(next);
  }
  return order;
}

/**
 * Formatta l'intestazione mostrata dal loader di apertura quaderno.
 *
 * @param {string | null | undefined} title
 * @returns {string}
 */
export function formatNotebookOpeningTitle(title) {
  const clean = normalizeNotebookTitle(title, '');
  if (!clean || clean === DEFAULT_NOTEBOOK_TITLE && !String(title || '').trim()) {
    return 'Apertura quaderno...';
  }
  return `Apertura "${clean}"`;
}
