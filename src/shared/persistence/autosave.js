/**
 * @module features/persistence/autosave
 *
 * AUTOSAVE — debounce 500ms + idle callback tracciabile + immediate save.
 */

import { emit } from '../core/events.js';
import { state } from '../core/state.js';
import { isQuotaExceededError } from './db.js';
import {
  getCurrentNotebook, saveCurrentNotebook,
  markPageDirty, markPageDeleted, markOrderDirty
} from './session.js';

let _timer = null;
let _idleId = null;
let _idleIsRic = false;
let _lastQuotaToastAt = 0;

function _cancelScheduled() {
  if (_timer !== null) {
    clearTimeout(_timer);
    _timer = null;
  }
  if (_idleId !== null) {
    if (_idleIsRic && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(_idleId);
    } else {
      clearTimeout(_idleId);
    }
    _idleId = null;
    _idleIsRic = false;
  }
}

export function hasPendingSave() {
  return _timer !== null || _idleId !== null;
}

export function scheduleSave(opts = {}) {
  if (!getCurrentNotebook()) return Promise.resolve();

  if (opts.markDirty !== false) {
    const activePage = state.pages[state.activePageIndex];
    const pageId = opts.pageId || activePage?.pageId;
    if (pageId) markPageDirty(pageId);
    const thumbKey = pageId ?? activePage?.index;
    if (thumbKey != null) {
      window.dispatchEvent(new CustomEvent('inknote:page-content-dirty', {
        detail: { key: thumbKey }
      }));
    }
  }
  
  if (opts.deletedPageId) {
    markPageDeleted(opts.deletedPageId);
  }
  if (opts.orderDirty) {
    markOrderDirty();
  }

  if (opts.silent !== true) {
    emit('autosave:status', {
      state: 'saving',
      label: 'Salvataggio...',
      isQuotaExceeded: false,
      shouldNotifyQuota: false
    });
  }

  if (opts.immediate) {
    _cancelScheduled();
    return _commitSync().catch(() => {});
  }

  _cancelScheduled();
  _timer = setTimeout(_commit, 1200);
  return Promise.resolve();
}

export function cancelPendingSave() {
  _cancelScheduled();
}

export function flushAutoSave() {
  const hadPending = _timer !== null || _idleId !== null;
  _cancelScheduled();
  if (!hadPending) return Promise.resolve();
  return _commitSync().catch(() => {});
}

export function forceSave() {
  _cancelScheduled();
  return _commitSync();
}

function _commit() {
  _timer = null;
  if (!getCurrentNotebook()) return;
  const run = () => {
    _idleId = null;
    _idleIsRic = false;
    _commitSync().catch(() => {});
  };
  if ('requestIdleCallback' in window) {
    _idleIsRic = true;
    _idleId = requestIdleCallback(run, { timeout: 3000 });
  } else {
    _idleIsRic = false;
    _idleId = setTimeout(run, 0);
  }
}

function _handleSaveError(err) {
  console.error('[autosave] save failed:', err);
  if (isQuotaExceededError(err)) {
    const now = Date.now();
    const shouldNotifyQuota = now - _lastQuotaToastAt > 15000;
    if (shouldNotifyQuota) {
      _lastQuotaToastAt = now;
    }
    emit('autosave:status', {
      state: 'error',
      label: 'Spazio esaurito',
      isQuotaExceeded: true,
      shouldNotifyQuota
    });
  } else {
    emit('autosave:status', {
      state: 'error',
      label: 'Errore salvataggio',
      isQuotaExceeded: false,
      shouldNotifyQuota: false
    });
  }
}

function _commitSync() {
  if (!getCurrentNotebook()) return Promise.resolve();
  try {
    return saveCurrentNotebook()
      .then(() => {
        emit('autosave:status', {
          state: 'saved',
          label: 'Salvato',
          isQuotaExceeded: false,
          shouldNotifyQuota: false
        });
      })
      .catch(err => {
        _handleSaveError(err);
        throw err;
      });
  } catch (err) {
    _handleSaveError(err);
    return Promise.reject(err);
  }
}