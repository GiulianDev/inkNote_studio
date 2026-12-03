// ============================================================
// SHORTCUTS TASTIERA
// ============================================================

import { state } from '../../shared/core/state.js';
import { showToast, showStatusBadge } from '../../shared/ui-components/toast.js';
import {
  setTool,
  isAnyEditorPopoverOpen,
  closeAllEditorMenus
} from '../toolbar/toolbar.js';
import { forceSave } from '../../shared/persistence/autosave.js';
import { flushHistory, handleHistoryKeyboard } from '../history/history.js';
import { createManualSaveRunner } from './manual-save.js';
import { toggleAppFullscreen } from '../../shared/core/fullscreen.js';
import { resetZoom, zoomByFactor } from '../editor/pages.js';
import { isAnyModalOpen, getTopModalId } from '../../shared/ui-components/modal.js';
import { shouldToggleShortcutsModalKey } from './shortcuts-catalog.js';
import {
  isShortcutsModalOpen,
  openShortcutsModal,
  closeShortcutsModal
} from './shortcuts-modal.js';
import {
  clearSelection, hasLassoSelection, hasLassoClipboard, isPinnedPasteMode,
  deleteSelection, copySelection, cutSelection, pasteSelection, duplicateSelection,
  isSelectionStylePopoverOpen, hideSelectionStylePopover,
  isPasteContextMenuOpen, hidePasteContextMenu
} from '../tools/selection/lazo.js';
import {
  commitActiveTextBox, clearTextBoxSelection, deleteSelectedTextBox
} from '../tools/text.js';

function _isEditorInteractive() {
  const lib = document.getElementById('libraryView');
  if (lib && !lib.classList.contains('hidden')) return false;
  if (isAnyModalOpen()) return false;
  return true;
}

export function setupKeyboardShortcuts() {
  document.addEventListener('keydown', handleHistoryKeyboard);

  const runManualSave = createManualSaveRunner({
    flushHistory,
    forceSave,
    showToast,
    showStatusBadge
  });

  document.addEventListener('keydown', (e) => {
    const target = e.target;
    if (target && (target.isContentEditable || (target.matches && target.matches('input, textarea, select, [contenteditable="true"]')))) return;
    if (!e.key) return;

    if (shouldToggleShortcutsModalKey(e)) {
      if (isShortcutsModalOpen()) {
        e.preventDefault();
        closeShortcutsModal();
        return;
      }
      const topModalId = getTopModalId();
      if (!isAnyModalOpen() || topModalId === 'settingsModal') {
        e.preventDefault();
        openShortcutsModal({ tab: topModalId === 'settingsModal' ? 'guide' : 'shortcuts' });
        return;
      }
    }

    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (key === 'escape') {
      if (_isEditorInteractive()) {
        if (isPasteContextMenuOpen()) { hidePasteContextMenu(); return; }
        if (isSelectionStylePopoverOpen()) { hideSelectionStylePopover(); return; }
        if (isAnyEditorPopoverOpen()) { closeAllEditorMenus(); return; }
        if (state.editingTextBoxId) { commitActiveTextBox(); return; }
        if (state.selectedTextBoxId) { clearTextBoxSelection(); return; }
        if (hasLassoSelection() || isPinnedPasteMode()) {
          clearSelection({ dismissPinnedPaste: true });
          return;
        }
      }
      return;
    }

    if (!_isEditorInteractive()) return;

    if (ctrl && key === 's') {
      e.preventDefault();
      void runManualSave();
      return;
    }
    if (ctrl && !e.altKey && !e.shiftKey) {
      if (key === 'c') {
        if (hasLassoSelection()) { e.preventDefault(); copySelection(); }
        return;
      }
      if (key === 'x') {
        if (hasLassoSelection()) { e.preventDefault(); cutSelection(); }
        return;
      }
      if (key === 'v') {
        if (hasLassoClipboard()) { e.preventDefault(); pasteSelection(); }
        return;
      }
      if (key === 'd') {
        if (hasLassoSelection()) { e.preventDefault(); duplicateSelection(); }
        return;
      }
    }
    if (ctrl || e.altKey || e.metaKey) return;

    if (key === 'delete' || key === 'backspace') {
      if (state.selectedTextBoxId && !state.editingTextBoxId) {
        e.preventDefault();
        deleteSelectedTextBox();
        return;
      }
      if (hasLassoSelection()) {
        e.preventDefault();
        deleteSelection();
        return;
      }
    }

    if (key === 'p') { setTool('pen'); return; }
    if (key === 'm') { setTool('marker'); return; }
    if (key === 'h') { setTool('highlighter'); return; }
    if (key === 't') { setTool('text'); return; }
    if (key === 'l') { setTool('lasso'); return; }
    if (key === 'e') { setTool('eraser'); return; }
    if (key === 'x') { setTool('pencil'); return; }

    if (key === 'f') { e.preventDefault(); toggleAppFullscreen(); return; }
    if (key === '+' || key === '=') {
      e.preventDefault();
      zoomByFactor(1.2);
      return;
    }
    if (key === '-') {
      e.preventDefault();
      zoomByFactor(1 / 1.2);
      return;
    }
    if (key === '0') {
      e.preventDefault();
      resetZoom(); return;
    }
  });
}