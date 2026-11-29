import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenGuard } from './open-guard.js';

test('cancelIfTarget invalidates an in-flight openNotebook(id) before currentNotebook is set', () => {
  const guard = createOpenGuard();
  const token = guard.beginOpen('nb_123');

  assert.equal(guard.isCurrent(token), true);
  assert.equal(guard.getActiveOrOpeningId(null), 'nb_123');

  // Altro ID non invalida l'apertura in corso
  const missed = guard.cancelIfTarget('nb_other', null);
  assert.equal(missed.cancelled, false);
  assert.equal(guard.isCurrent(token), true);

  // Chiusura sullo stesso ID mentre await loadNotebookWithPages è ancora pendente
  const hit = guard.cancelIfTarget('nb_123', null);
  assert.deepEqual(hit, {
    cancelled: true,
    isCurrentTarget: false,
    isOpeningTarget: true
  });
  assert.equal(guard.isCurrent(token), false);
  assert.equal(guard.getState().isOpening, false);
  assert.equal(guard.getState().openingNotebookId, null);
});

test('beginOpen supersedes prior open tokens cleanly and finishOpen only clears matching token', () => {
  const guard = createOpenGuard();
  const t1 = guard.beginOpen('nb_a');
  const t2 = guard.beginOpen('nb_b');

  assert.equal(guard.isCurrent(t1), false);
  assert.equal(guard.isCurrent(t2), true);
  assert.equal(guard.getState().openingNotebookId, 'nb_b');

  // Un finishOpen tardivo del vecchio token non resetta lo stato di nb_b
  assert.equal(guard.finishOpen(t1), false);
  assert.equal(guard.getState().isOpening, true);
  assert.equal(guard.getState().openingNotebookId, 'nb_b');

  assert.equal(guard.finishOpen(t2), true);
  assert.equal(guard.getState().isOpening, false);
  assert.equal(guard.getState().openingNotebookId, null);
});

test('cancelIfTarget handles closing an already-open notebook and cancelAll aborts any opening', () => {
  const guard = createOpenGuard();
  const t1 = guard.beginOpen('nb_open');
  guard.finishOpen(t1);

  const closed = guard.cancelIfTarget('nb_open', 'nb_open');
  assert.deepEqual(closed, {
    cancelled: true,
    isCurrentTarget: true,
    isOpeningTarget: false
  });
  assert.equal(guard.isCurrent(t1), false);

  const t2 = guard.beginOpen('nb_next');
  guard.cancelAll();
  assert.equal(guard.isCurrent(t2), false);
  assert.equal(guard.getState().isOpening, false);
  assert.equal(guard.getState().openingNotebookId, null);
});
