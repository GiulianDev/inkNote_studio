/**
 * @module notebook/editor/open-guard
 *
 * Macchina a stati pura per serializzare apertura e chiusura quaderni in `editor.js`,
 * tracciando sia il token asincrono sia l'ID attualmente in fase di caricamento
 * (`openingNotebookId`) così che `closeNotebookIfOpen(id)` possa invalidare un'apertura
 * ancora in corso prima che `setCurrentNotebook()` venga eseguito.
 */

export function createOpenGuard() {
  let _token = 0;
  let _isOpening = false;
  let _openingNotebookId = null;

  return {
    beginOpen(id) {
      _token += 1;
      _isOpening = true;
      _openingNotebookId = id ?? null;
      return _token;
    },

    isCurrent(token) {
      return token === _token;
    },

    finishOpen(token) {
      if (token !== _token) return false;
      _isOpening = false;
      _openingNotebookId = null;
      return true;
    },

    cancelIfTarget(id, currentNotebookId = null) {
      const isCurrentTarget = currentNotebookId != null && currentNotebookId === id;
      const isOpeningTarget = _isOpening && _openingNotebookId != null && _openingNotebookId === id;
      if (!isCurrentTarget && !isOpeningTarget) {
        return {
          cancelled: false,
          isCurrentTarget: false,
          isOpeningTarget: false
        };
      }
      _token += 1;
      _isOpening = false;
      _openingNotebookId = null;
      return {
        cancelled: true,
        isCurrentTarget,
        isOpeningTarget
      };
    },

    cancelAll() {
      _token += 1;
      _isOpening = false;
      _openingNotebookId = null;
      return _token;
    },

    getActiveOrOpeningId(currentNotebookId = null) {
      if (currentNotebookId != null) return currentNotebookId;
      return _isOpening ? _openingNotebookId : null;
    },

    getState() {
      return {
        token: _token,
        isOpening: _isOpening,
        openingNotebookId: _openingNotebookId
      };
    }
  };
}
