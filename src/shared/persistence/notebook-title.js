/**
 * @module shared/persistence/notebook-title
 *
 * Normalizzazione e fallback del titolo quaderno allineati ai vincoli Firestore
 * (`title.size() >= 1 && title.size() <= 160`).
 */

export const DEFAULT_NOTEBOOK_TITLE = 'Quaderno senza titolo';
export const MAX_NOTEBOOK_TITLE_LENGTH = 160;

export function normalizeNotebookTitle(rawTitle, fallbackTitle = DEFAULT_NOTEBOOK_TITLE) {
  const cleaned = typeof rawTitle === 'string'
    ? rawTitle.trim().slice(0, MAX_NOTEBOOK_TITLE_LENGTH).trim()
    : '';
  if (cleaned.length > 0) return cleaned;

  const fallback = typeof fallbackTitle === 'string'
    ? fallbackTitle.trim().slice(0, MAX_NOTEBOOK_TITLE_LENGTH).trim()
    : '';
  return fallback.length > 0 ? fallback : DEFAULT_NOTEBOOK_TITLE;
}
