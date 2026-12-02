/**
 * @module library/library-new-modal
 *
 * Controller della modale "Nuovo Quaderno" (`#newNotebookModal`).
 */

import { generatePageId } from '../shared/core/helpers.js';
import { showToast } from '../shared/ui-components/toast.js';
import { saveNotebookToDB, loadAllFoldersFromDB } from '../shared/persistence/db.js';
import { broadcastTabEvent } from '../shared/core/tab-sync.js';
import { registerModal } from '../shared/ui-components/modal.js';
import { buildFolderTreeList } from './library-modals.js';

const COVER_COLOR_ACTIVE_CLASSES = ['ring-2', 'ring-indigo-600', 'dark:ring-indigo-400', 'ring-offset-2', 'dark:ring-offset-slate-900'];
const DEFAULT_COVER_COLOR = '#2563eb';

export function createNewNotebookModalController({
  closeAllAuthDropdowns,
  getCachedFolders,
  setCachedFolders,
  getCurrentFolderId,
  setCurrentFolderId,
  getInitialToolbarSettings,
  openNotebook
}) {
  let _selectedCoverColor = DEFAULT_COVER_COLOR;
  let _isCreatingNotebook = false;
  let _modalCtrl = null;

  const focusAndSelectTitle = () => {
    const titleInput = document.getElementById('modalNbTitle');
    if (!titleInput) return;
    try {
      titleInput.focus();
      titleInput.select();
    } catch {}
  };

  const ensureModalCtrl = () => {
    if (_modalCtrl) return _modalCtrl;
    const modal = document.getElementById('newNotebookModal');
    if (!modal) return null;
    const form = modal.querySelector('#newNotebookForm');
    if (form && !form.dataset.submitBound) {
      form.dataset.submitBound = '1';
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        confirmCreate();
      });
    }
    const titleInput = modal.querySelector('#modalNbTitle');
    if (titleInput && !titleInput.dataset.enterBound) {
      titleInput.dataset.enterBound = '1';
      titleInput.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.code === 'NumpadEnter') && !e.isComposing) {
          e.preventDefault();
          confirmCreate();
        }
      });
    }
    _modalCtrl = registerModal(modal, {
      id: 'newNotebookModal',
      initialFocus: '#modalNbTitle',
      onOpen: () => {
        focusAndSelectTitle();
        setTimeout(focusAndSelectTitle, 20);
      }
    });
    return _modalCtrl;
  };

  const setActiveCoverColorBtn = (activeBtn) => {
    document.querySelectorAll('#coverColorOptions button').forEach((b) => {
      b.classList.remove(...COVER_COLOR_ACTIVE_CLASSES);
    });
    activeBtn?.classList.add(...COVER_COLOR_ACTIVE_CLASSES);
  };

  const populateModalFolderSelect = (folders, targetFolderId) => {
    const sel = document.getElementById('modalNbFolder');
    if (!sel) return;
    const tree = buildFolderTreeList(folders);
    sel.innerHTML = `<option value="">Libreria (principale)</option>`;
    for (const f of tree) {
      const opt = document.createElement('option');
      opt.value = f.id;
      const prefix = f.depth > 0 ? `${'— '.repeat(Math.min(f.depth, 5))}` : '';
      opt.textContent = `${prefix}${f.name}`;
      sel.appendChild(opt);
    }
    sel.value = (targetFolderId && tree.some(f => f.id === targetFolderId)) ? targetFolderId : '';
  };

  const open = async () => {
    closeAllAuthDropdowns?.();
    const ctrl = ensureModalCtrl();
    const modal = document.getElementById('newNotebookModal');
    if (!modal || !ctrl) return;

    const titleInput = document.getElementById('modalNbTitle');
    if (titleInput) {
      titleInput.value = 'Nuovo Quaderno';
    }

    _selectedCoverColor = DEFAULT_COVER_COLOR;
    setActiveCoverColorBtn(document.querySelector('#coverColorOptions button'));
    const currentFolderId = getCurrentFolderId();
    populateModalFolderSelect(getCachedFolders(), currentFolderId);

    ctrl.open();
    focusAndSelectTitle();
    const body = modal.querySelector('.overflow-y-auto');
    if (body) body.scrollTop = 0;

    try {
      const latestFolders = await loadAllFoldersFromDB();
      const normalized = latestFolders || [];
      setCachedFolders(normalized);
      populateModalFolderSelect(normalized, getCurrentFolderId());
    } catch {}
  };

  const close = () => {
    const ctrl = ensureModalCtrl();
    ctrl?.close('programmatic');
  };

  const selectCoverColor = (btn) => {
    if (!btn) return;
    setActiveCoverColorBtn(btn);
    _selectedCoverColor = btn.dataset.color || DEFAULT_COVER_COLOR;
  };

  const confirmCreate = async () => {
    if (_isCreatingNotebook) return;
    _isCreatingNotebook = true;
    const confirmBtn = document.getElementById('confirmCreateNbBtn');
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.innerHTML = '<span class="inline-flex items-center gap-1.5"><span class="w-3.5 h-3.5 rounded-full border-2 border-white border-t-transparent animate-spin" aria-hidden="true"></span><span>Creazione...</span></span>';
    }

    try {
      const title = document.getElementById('modalNbTitle')?.value.trim() || 'Nuovo Quaderno';
      const pattern = document.getElementById('modalNbPattern')?.value || 'ruled';
      const folderId = document.getElementById('modalNbFolder')?.value || null;
      const firstPageId = generatePageId();
      const rand = Math.random().toString(36).slice(2, 7);
      const now = new Date().toISOString();
      const newNb = {
        id: `nb_${Date.now()}_${rand}`,
        title,
        coverColor: _selectedCoverColor,
        pattern,
        folderId,
        isFavorite: false,
        createdAt: now,
        updatedAt: now,
        lastEditAt: now,
        toolbarSettings: getInitialToolbarSettings?.() || null,
        pageOrder: [firstPageId],
        pages: [{ pageId: firstPageId, strokes: [], textBoxes: [] }],
        lastPageIndex: 0
      };
      await saveNotebookToDB(newNb, [firstPageId], { saveOrder: true });
      if (folderId !== getCurrentFolderId()) {
        setCurrentFolderId(folderId);
      }
      broadcastTabEvent('library:mutated', { source: 'create-notebook', notebookId: newNb.id });
      close();
      openNotebook(newNb.id);
    } catch (err) {
      console.error('[library] create notebook failed:', err);
      showToast('Creazione quaderno fallita: verifica lo spazio disponibile', '❌', 5000);
    } finally {
      _isCreatingNotebook = false;
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Crea Quaderno';
      }
    }
  };

  return {
    ensureModalCtrl,
    open,
    close,
    selectCoverColor,
    confirmCreate
  };
}
