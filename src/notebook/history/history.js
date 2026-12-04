/**
 * @module features/history
 *
 * UNDO / REDO — snapshot per-pagina (identificati da pageId), debounced 800ms.
 */

import { state } from '../../shared/core/state.js';
import { emit } from '../../shared/core/events.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import { packStroke } from '../../shared/persistence/serialization.js';
import { normalizeTextBoxes } from '../tools/text-helpers.js';
import { isAnyModalOpen } from '../../shared/ui-components/modal.js';
import { computeHistoryStateHash } from './history-helpers.js';

let _commitActiveTextBox = () => false;
let _resetTextToolState = () => {};

export function registerHistoryTextAdapters({ commitActiveTextBox, resetTextToolState } = {}) {
  if (typeof commitActiveTextBox === 'function') _commitActiveTextBox = commitActiveTextBox;
  if (typeof resetTextToolState === 'function') _resetTextToolState = resetTextToolState;
}

const MAX_HISTORY_STEPS = 20;
const MAX_CACHED_PAGES = 64;
const _pageHistories = new Map(); // pageId -> { stack: Snapshot[], index: number }
let _activeHistoryPageId = null;

const historyState = { stack: [], index: -1, maxSteps: MAX_HISTORY_STEPS, isRestoring: false };

const HISTORY_DEBOUNCE_MS = 1000;
const MAX_CONTINUOUS_DRAW_MS = 8000;

let _pushHistoryTimer = null;
let _idlePushId = null;
let _idlePushIsRic = false;
let _lastSnapshotTime = 0;
let _batchStartTime = 0;

function _cancelIdlePush() {
  if (_idlePushId === null) return;
  if (_idlePushIsRic && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(_idlePushId);
  } else {
    clearTimeout(_idlePushId);
  }
  _idlePushId = null;
  _idlePushIsRic = false;
}


function _resolveHistoryPage(targetPageId = _activeHistoryPageId) {
  if (targetPageId) {
    const found = state.pages.find(p => p && p.pageId === targetPageId);
    if (found) return found;
  }
  return state.pages[state.activePageIndex] || null;
}

function _touchPageEntry(pageId, entry) {
  if (!pageId) return;
  if (_pageHistories.has(pageId)) _pageHistories.delete(pageId);
  _pageHistories.set(pageId, entry);
  while (_pageHistories.size > MAX_CACHED_PAGES) {
    const oldestKey = _pageHistories.keys().next().value;
    if (oldestKey === pageId) break;
    _pageHistories.delete(oldestKey);
  }
}

function _computeStateHash(page = _resolveHistoryPage()) {
  return computeHistoryStateHash(page, {
    bgPattern: state.bgPattern,
    paperColor: state.paperColor || null,
    patternColor: state.patternColor || null,
    showMargins: state.showMargins !== false
  });
}

function captureSnapshot(page = _resolveHistoryPage()) {
  if (!page) return null;
  const strokesClone = page.strokes.map(packStroke);
  const textBoxesClone = normalizeTextBoxes(page.textBoxes || []);
  return {
    pageId: page.pageId,
    pageIndex: page.index,
    strokes: strokesClone,
    textBoxes: textBoxesClone,
    bgPattern: state.bgPattern,
    paperColor: state.paperColor || null,
    patternColor: state.patternColor || null,
    showMargins: state.showMargins !== false
  };
}

export function pushHistory() {
  if (historyState.isRestoring) return;
  if (_pushHistoryTimer) clearTimeout(_pushHistoryTimer);

  const now = performance.now();
  if (_batchStartTime === 0) _batchStartTime = now;

  const elapsed = now - _batchStartTime;
  const forceNow = elapsed > MAX_CONTINUOUS_DRAW_MS;

  if (forceNow) {
    _pushHistoryTimer = null;
    _batchStartTime = 0;
    _scheduleIdlePush();
    return;
  }

  _pushHistoryTimer = setTimeout(() => {
    _pushHistoryTimer = null;
    _batchStartTime = 0;
    _doPushHistory();
  }, HISTORY_DEBOUNCE_MS);
}

function _scheduleIdlePush() {
  _cancelIdlePush();
  const run = () => {
    _idlePushId = null;
    _idlePushIsRic = false;
    _doPushHistory();
  };
  if ('requestIdleCallback' in window) {
    _idlePushIsRic = true;
    _idlePushId = requestIdleCallback(run, { timeout: 2000 });
  } else {
    _idlePushIsRic = false;
    _idlePushId = setTimeout(run, 0);
  }
}

function _doPushHistory() {
  if (historyState.isRestoring) return;

  const page = _resolveHistoryPage();
  if (!page) return;
  if (!_activeHistoryPageId) _activeHistoryPageId = page.pageId;

  const newHash = _computeStateHash(page);
  const lastSnap = historyState.stack[historyState.index];

  if (lastSnap && lastSnap._hash === newHash) return;

  if (historyState.index < historyState.stack.length - 1) {
    historyState.stack = historyState.stack.slice(0, historyState.index + 1);
  }

  const newSnap = captureSnapshot(page);
  if (!newSnap) return;
  newSnap._hash = newHash;
  historyState.stack.push(newSnap);
  if (historyState.stack.length > historyState.maxSteps) historyState.stack.shift();
  historyState.index = historyState.stack.length - 1;

  _touchPageEntry(page.pageId, { stack: historyState.stack, index: historyState.index });
  _lastSnapshotTime = performance.now();

  updateUndoRedoUI();
}

export function flushHistory() {
  const hadPending = _pushHistoryTimer !== null || _idlePushId !== null;
  if (_pushHistoryTimer) {
    clearTimeout(_pushHistoryTimer);
    _pushHistoryTimer = null;
  }
  _cancelIdlePush();
  _batchStartTime = 0;
  if (hadPending) {
    _doPushHistory();
  }
}

export function dropPageHistory(pageId) {
  if (!pageId) return;
  _pageHistories.delete(pageId);
  if (_activeHistoryPageId === pageId) {
    if (_pushHistoryTimer) { clearTimeout(_pushHistoryTimer); _pushHistoryTimer = null; }
    _cancelIdlePush();
    _batchStartTime = 0;
    _activeHistoryPageId = null;
    historyState.stack = [];
    historyState.index = -1;
  }
}

export function syncHistoryToPage() {
  flushHistory();

  const activePage = state.pages[state.activePageIndex];
  if (!activePage) {
    _activeHistoryPageId = null;
    historyState.stack = [];
    historyState.index = -1;
    updateUndoRedoUI();
    return;
  }

  const pageId = activePage.pageId;
  _activeHistoryPageId = pageId;

  let entry = pageId ? _pageHistories.get(pageId) : null;
  if (entry && entry.stack.length > 0) {
    _touchPageEntry(pageId, entry);
    historyState.stack = entry.stack;
    historyState.index = Math.min(entry.index, entry.stack.length - 1);
  } else {
    const snap = captureSnapshot(activePage);
    if (!snap) {
      historyState.stack = [];
      historyState.index = -1;
      updateUndoRedoUI();
      return;
    }
    snap._hash = _computeStateHash(activePage);
    entry = { stack: [snap], index: 0 };
    _touchPageEntry(pageId, entry);
    historyState.stack = entry.stack;
    historyState.index = 0;
  }

  _lastSnapshotTime = performance.now();
  updateUndoRedoUI();
}

export function resetHistory() {
  if (_pushHistoryTimer) { clearTimeout(_pushHistoryTimer); _pushHistoryTimer = null; }
  _cancelIdlePush();
  _batchStartTime = 0;
  _pageHistories.clear();
  _activeHistoryPageId = null;
  historyState.stack = [];
  historyState.index = -1;
  const activePage = state.pages[state.activePageIndex];
  const snap = captureSnapshot(activePage);
  _lastSnapshotTime = performance.now();
  if (!snap || !activePage) { updateUndoRedoUI(); return; }
  snap._hash = _computeStateHash(activePage);
  historyState.stack.push(snap);
  historyState.index = 0;
  _activeHistoryPageId = activePage.pageId;
  _touchPageEntry(activePage.pageId, { stack: historyState.stack, index: historyState.index });
  updateUndoRedoUI();
}

export function undo() {
  if (state.editingTextBoxId) {
    _commitActiveTextBox({ deselect: true });
  }
  flushHistory();
  if (historyState.index <= 0) return;
  historyState.index--;
  const pageId = _activeHistoryPageId || state.pages[state.activePageIndex]?.pageId;
  if (pageId) _touchPageEntry(pageId, { stack: historyState.stack, index: historyState.index });
  _applySnapshot(historyState.stack[historyState.index]);
}

export function redo() {
  if (state.editingTextBoxId) {
    _commitActiveTextBox({ deselect: true });
  }
  flushHistory();
  if (historyState.index >= historyState.stack.length - 1) return;
  historyState.index++;
  const pageId = _activeHistoryPageId || state.pages[state.activePageIndex]?.pageId;
  if (pageId) _touchPageEntry(pageId, { stack: historyState.stack, index: historyState.index });
  _applySnapshot(historyState.stack[historyState.index]);
}

function _applySnapshot(snap) {
  if (!snap) return;
  const activePage = state.pages[state.activePageIndex];
  const matchesPage = activePage && (
    snap.pageId ? snap.pageId === activePage.pageId : snap.pageIndex === state.activePageIndex
  );
  if (!matchesPage) {
    syncHistoryToPage();
    return;
  }

  historyState.isRestoring = true;

  state.pendingShape = null;
  state.isDrawing = false;
  state.currentStroke = null;
  state.currentPointerId = null;
  state.currentPageForPointer = null;
  _resetTextToolState();

  const prevPattern = state.bgPattern;
  const prevPaperColor = state.paperColor || null;
  const prevPatternColor = state.patternColor || null;
  const prevShowMargins = state.showMargins !== false;
  const patternChanged = !!(snap.bgPattern && snap.bgPattern !== prevPattern);
  if (snap.bgPattern) {
    state.bgPattern = snap.bgPattern;
  }
  const nextPaperColor = snap.paperColor !== undefined ? (snap.paperColor || null) : prevPaperColor;
  const nextPatternColor = snap.patternColor !== undefined ? (snap.patternColor || null) : prevPatternColor;
  const nextShowMargins = snap.showMargins !== undefined ? snap.showMargins !== false : prevShowMargins;
  state.paperColor = nextPaperColor;
  state.patternColor = nextPatternColor;
  state.showMargins = nextShowMargins;
  const paperAppearanceChanged =
    patternChanged ||
    nextPaperColor !== prevPaperColor ||
    nextPatternColor !== prevPatternColor ||
    nextShowMargins !== prevShowMargins;

  emit('history:restore', { ...snap, patternChanged, paperAppearanceChanged });

  if (
    (state.selectedStrokes && state.selectedStrokes.length > 0) ||
    (state.selectedTextBoxes && state.selectedTextBoxes.length > 0) ||
    (state.lassoPath && state.lassoPath.length > 0) ||
    state.isDraggingSelection ||
    state.isResizingSelection
  ) {
    state.selectedStrokes = [];
    state.selectedTextBoxes = [];
    state.initialStrokesSnapshot = null;
    state.initialTextBoxesSnapshot = null;
    state.lassoPath = [];
    state.isDraggingSelection = false;
    state.isResizingSelection = false;
    state.dragStartPoint = null;
    state.selectionMoved = false;
    document.getElementById('selectionMenu')?.classList.add('hidden');
  }

  historyState.isRestoring = false;
  _lastSnapshotTime = performance.now();
  updateUndoRedoUI();
  scheduleSave();
}

export function updateUndoRedoUI() {
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  if (undoBtn) undoBtn.disabled = historyState.index <= 0;
  if (redoBtn) redoBtn.disabled = historyState.index >= historyState.stack.length - 1;
}

export function handleHistoryKeyboard(e) {
  const target = e.target;
  if (target && target.matches && target.matches('input, textarea, select, [contenteditable="true"]')) return;
  if (!e.key) return;
  const lib = document.getElementById('libraryView');
  if (lib && !lib.classList.contains('hidden')) return;
  if (isAnyModalOpen()) return;

  const isCtrl = e.ctrlKey || e.metaKey;
  if (!isCtrl) return;
  const key = e.key.toLowerCase();
  if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
}