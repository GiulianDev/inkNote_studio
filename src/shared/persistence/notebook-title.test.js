import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_NOTEBOOK_TITLE,
  MAX_NOTEBOOK_TITLE_LENGTH,
  normalizeNotebookTitle
} from './notebook-title.js';

test('normalizeNotebookTitle trims valid titles and preserves non-empty input', () => {
  assert.equal(normalizeNotebookTitle('  Appunti di Analisi  ', 'Vecchio'), 'Appunti di Analisi');
  assert.equal(normalizeNotebookTitle('Fisica 1'), 'Fisica 1');
});

test('normalizeNotebookTitle restores fallback or default when input is empty or whitespace', () => {
  assert.equal(normalizeNotebookTitle('', 'Quaderno Storia'), 'Quaderno Storia');
  assert.equal(normalizeNotebookTitle('   \t\n ', 'Quaderno Storia'), 'Quaderno Storia');
  assert.equal(normalizeNotebookTitle(null, 'Quaderno Storia'), 'Quaderno Storia');
  assert.equal(normalizeNotebookTitle('', ''), DEFAULT_NOTEBOOK_TITLE);
  assert.equal(normalizeNotebookTitle('   ', '   '), DEFAULT_NOTEBOOK_TITLE);
});

test('normalizeNotebookTitle caps titles at 160 characters (Firestore limit)', () => {
  const longTitle = 'A'.repeat(220);
  const normalized = normalizeNotebookTitle(longTitle, 'Fallback');
  assert.equal(normalized.length, MAX_NOTEBOOK_TITLE_LENGTH);
  assert.equal(normalized, 'A'.repeat(MAX_NOTEBOOK_TITLE_LENGTH));
});
