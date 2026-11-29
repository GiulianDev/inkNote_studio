/**
 * @module library/library-selection-actions
 *
 * Azioni batch sulla selezione multipla in libreria (duplica, invia, esporta, elimina)
 * e importazione backup.
 */

import { showToast, showConfirmDialog, generatePageId } from '../shared/core/utils.js';
import {
  loadAllNotebooksFromDB,
  saveNotebookToDB,
  loadNotebookWithPages,
  loadAllFoldersFromDB,
  saveFolderToDB,
  deleteLibraryItemsFromDB
} from '../shared/services/db.js';
import { waitForPendingSaves } from '../shared/persistence/session.js';
import { broadcastTabEvent } from '../shared/core/tab-sync.js';
import { exportNotebooks } from '../shared/backup/backup-export.js';
import { importNotebooks } from '../shared/backup/backup-import.js';
import { showProgressDialog } from '../shared/backup/backup-progress.js';
import { openSharingModal } from '../shared/sharing/sharing-ui.js';
import {
  getFolderPath,
  deepClone,
  generateDuplicateTitle,
  collectNotebookIdsInSelection,
  collectSubtreeSummary
} from './library-helpers.js';

export function formatSubtreeContentsLabel(subCount, nbCount) {
  const parts = [];
  if (subCount > 0) parts.push(`${subCount} sottoraccolt${subCount === 1 ? 'a' : 'e'}`);
  if (nbCount > 0) parts.push(`${nbCount} quadern${nbCount === 1 ? 'o' : 'i'}`);
  return parts.join(' e ');
}

export function createLibrarySelectionActionsController({
  getSelectedNotebookIds,
  getSelectedFolderIds,
  getCachedFolders,
  getCachedNotebooks,
  getIsDuplicating,
  setIsDuplicating,
  closeNotebookIfOpen,
  exitSelectionMode,
  updateSelectionBar,
  renderLibraryView
}) {
  const duplicateSelection = async () => {
    const selectedNotebookIds = getSelectedNotebookIds();
    const selectedFolderIds = getSelectedFolderIds();
    if (getIsDuplicating() || (selectedNotebookIds.size === 0 && selectedFolderIds.size === 0)) return;

    setIsDuplicating(true);
    updateSelectionBar();

    const directNbIds = Array.from(selectedNotebookIds);
    const directFldIds = Array.from(selectedFolderIds);
    const progress = showProgressDialog('Duplicazione in corso...');
    try {
      progress.update({ done: 0, total: 0, label: 'Lettura elementi selezionati...' });
      const [allNotebooks, allFolders] = await Promise.all([
        loadAllNotebooksFromDB(),
        loadAllFoldersFromDB()
      ]);

      const existingTitles = new Set(
        allNotebooks.map(n => (n.title || '').trim().toLowerCase())
      );
      const originalFolders = allFolders.slice();
      const folderMap = new Map(originalFolders.filter(f => f && f.id).map(f => [f.id, f]));
      const selectedFolderSet = new Set(directFldIds);

      const rootSelectedFolderIds = directFldIds.filter((fid) => {
        const f = folderMap.get(fid);
        if (!f || !f.parentId) return true;
        return !getFolderPath(f.parentId, folderMap).some(anc => selectedFolderSet.has(anc.id));
      });

      const oldToNewFolderId = new Map();
      const baseTs = Date.now();
      let seq = 0;

      const cloneFolderRecursive = async (srcFolder, newParentId, isRootClone) => {
        let nextName = srcFolder.name || 'Raccolta';
        if (isRootClone) {
          const siblingNames = new Set(
            allFolders
              .filter(f => (f.parentId || null) === (newParentId || null))
              .map(f => (f.name || '').trim().toLowerCase())
          );
          nextName = generateDuplicateTitle(nextName, siblingNames);
        }
        const newFolder = {
          id: `fld_${baseTs}_${seq++}_${Math.random().toString(36).slice(2, 6)}`,
          name: nextName,
          parentId: newParentId || null,
          color: srcFolder.color || '#6366f1'
        };
        const saved = await saveFolderToDB(newFolder);
        if (saved) allFolders.push(saved);
        oldToNewFolderId.set(srcFolder.id, newFolder.id);

        const children = originalFolders.filter(
          f => (f.parentId || null) === srcFolder.id && !oldToNewFolderId.has(f.id)
        );
        for (const child of children) {
          await cloneFolderRecursive(child, newFolder.id, false);
        }
      };

      for (const rootFid of rootSelectedFolderIds) {
        const srcFolder = folderMap.get(rootFid);
        if (srcFolder) {
          await cloneFolderRecursive(srcFolder, srcFolder.parentId || null, true);
        }
      }

      const cloneNotebookIntoFolder = async (nbId, targetFolderId) => {
        const src = await loadNotebookWithPages(nbId);
        if (!src) return false;

        const newTitle = generateDuplicateTitle(src.title, existingTitles);
        existingTitles.add(newTitle.toLowerCase());

        const now = new Date().toISOString();
        const newPages = (src.pages || []).map((p) => {
          const cloned = deepClone(p || {});
          delete cloned.pageIndex;
          delete cloned.notebookId;
          cloned.pageId = generatePageId();
          if (!Array.isArray(cloned.strokes)) cloned.strokes = [];
          if (!Array.isArray(cloned.textBoxes)) cloned.textBoxes = [];
          return cloned;
        });
        if (newPages.length === 0) {
          newPages.push({ pageId: generatePageId(), strokes: [], textBoxes: [] });
        }
        const newPageIds = newPages.map(p => p.pageId);

        const { pages: _ignoredPages, pageOrder: _ignoredOrder, ...restSrc } = src;
        const dupNb = {
          ...deepClone(restSrc),
          id: `nb_${baseTs}_${seq++}_${Math.random().toString(36).slice(2, 6)}`,
          title: newTitle,
          coverColor: src.coverColor || '#4f46e5',
          pattern: src.pattern || 'ruled',
          folderId: targetFolderId || null,
          isFavorite: false,
          createdAt: now,
          updatedAt: now,
          lastEditAt: now,
          toolbarSettings: src.toolbarSettings ? deepClone(src.toolbarSettings) : null,
          pageOrder: newPageIds.slice(),
          pages: newPages,
          lastPageIndex: typeof src.lastPageIndex === 'number'
            ? Math.min(Math.max(0, src.lastPageIndex), newPages.length - 1)
            : 0
        };

        await saveNotebookToDB(dupNb, newPageIds, { saveOrder: true });
        return true;
      };

      let duplicatedNbs = 0;
      const clonedSrcNbIds = new Set();

      for (const nb of allNotebooks) {
        if (nb.folderId && oldToNewFolderId.has(nb.folderId)) {
          if (await cloneNotebookIntoFolder(nb.id, oldToNewFolderId.get(nb.folderId))) {
            duplicatedNbs++;
            clonedSrcNbIds.add(nb.id);
          }
        }
      }

      for (const nbId of directNbIds) {
        if (clonedSrcNbIds.has(nbId)) continue;
        const srcMeta = allNotebooks.find(n => n.id === nbId);
        const targetFld = (srcMeta && oldToNewFolderId.has(srcMeta.folderId))
          ? oldToNewFolderId.get(srcMeta.folderId)
          : (srcMeta?.folderId || null);
        if (await cloneNotebookIntoFolder(nbId, targetFld)) {
          duplicatedNbs++;
        }
      }

      const duplicatedFolders = oldToNewFolderId.size;
      exitSelectionMode();
      broadcastTabEvent('library:mutated', { source: 'duplicate-selection' });
      renderLibraryView();

      if (duplicatedFolders > 0 && duplicatedNbs > 0) {
        showToast(
          `Duplicat${duplicatedFolders === 1 ? 'a' : 'e'} ${duplicatedFolders} raccolt${duplicatedFolders === 1 ? 'a' : 'e'} e ${duplicatedNbs} quadern${duplicatedNbs === 1 ? 'o' : 'i'}`,
          '📄'
        );
      } else if (duplicatedFolders > 0) {
        showToast(
          duplicatedFolders === 1 ? 'Raccolta duplicata' : `${duplicatedFolders} raccolte duplicate`,
          '🗂️'
        );
      } else if (duplicatedNbs > 0) {
        showToast(
          duplicatedNbs === 1 ? 'Quaderno duplicato' : `${duplicatedNbs} quaderni duplicati`,
          '📄'
        );
      }
    } catch (err) {
      console.error('[duplicate-selection] failed:', err);
      showToast('Duplicazione fallita', '❌');
    } finally {
      progress.close();
      setIsDuplicating(false);
      updateSelectionBar();
    }
  };

  const sendSelection = async () => {
    const cachedNotebooks = getCachedNotebooks();
    const ids = collectNotebookIdsInSelection({
      selectedNotebookIds: getSelectedNotebookIds(),
      selectedFolderIds: getSelectedFolderIds(),
      folders: getCachedFolders(),
      notebooks: cachedNotebooks
    });
    if (ids.length === 0) {
      showToast('Seleziona almeno un quaderno da inviare', '⚠️');
      return;
    }
    const nbMap = new Map(cachedNotebooks.map(n => [n.id, n]));
    const sendNotebooks = ids.map(id => nbMap.get(id)).filter(Boolean);
    if (sendNotebooks.length === 0) return;
    openSharingModal({ sendNotebooks });
  };

  const exportSelection = async () => {
    const selectedNotebookIds = getSelectedNotebookIds();
    const selectedFolderIds = getSelectedFolderIds();
    if (selectedNotebookIds.size === 0 && selectedFolderIds.size === 0) return;

    const cachedFolders = getCachedFolders();
    const ids = collectNotebookIdsInSelection({
      selectedNotebookIds,
      selectedFolderIds,
      folders: cachedFolders,
      notebooks: getCachedNotebooks()
    });

    const progress = showProgressDialog('Esportazione in corso...');
    try {
      await exportNotebooks(
        ids,
        ({ done, total, notebookTitle }) => {
          progress.update({ done, total, label: notebookTitle });
        },
        {
          folders: cachedFolders,
          selectedFolderIds: new Set(selectedFolderIds)
        }
      );
      progress.close();
      exitSelectionMode();
      renderLibraryView();
    } catch (err) {
      console.error('[export] failed:', err);
      progress.close();
      showToast('Esportazione fallita', '❌');
    }
  };

  const deleteSelection = async () => {
    const nbIds = Array.from(getSelectedNotebookIds());
    const fldIds = Array.from(getSelectedFolderIds());
    if (nbIds.length === 0 && fldIds.length === 0) return;

    const subtree = fldIds.length > 0
      ? collectSubtreeSummary({ folderIds: fldIds, folders: getCachedFolders(), notebooks: getCachedNotebooks() })
      : { subfolderCount: 0, nestedNotebooks: [] };

    const subCount = subtree.subfolderCount;
    const nestedNbCount = subtree.nestedNotebooks.length;
    const hasFolderContents = fldIds.length > 0 && (subCount > 0 || nestedNbCount > 0);

    let title;
    if (nbIds.length > 0 && fldIds.length === 0) {
      title = `Eliminare ${nbIds.length} quadern${nbIds.length === 1 ? 'o' : 'i'}?`;
    } else if (fldIds.length > 0 && nbIds.length === 0) {
      title = `Eliminare ${fldIds.length} raccolt${fldIds.length === 1 ? 'a' : 'e'}?`;
    } else {
      title = `Eliminare ${nbIds.length} quadern${nbIds.length === 1 ? 'o' : 'i'} e ${fldIds.length} raccolt${fldIds.length === 1 ? 'a' : 'e'}?`;
    }

    let confirmed = false;
    let deleteContents = true;

    if (!hasFolderContents) {
      const message = fldIds.length === 0
        ? 'Verranno eliminate definitivamente anche tutte le relative pagine.'
        : (nbIds.length > 0
            ? 'Le raccolte sono vuote; i quaderni selezionati e le loro pagine verranno eliminati definitivamente.'
            : 'Le raccolte selezionate sono vuote.');
      confirmed = await showConfirmDialog({
        title,
        message,
        confirmText: 'Elimina',
        danger: true
      });
    } else {
      const contentLabel = formatSubtreeContentsLabel(subCount, nestedNbCount);
      const res = await showConfirmDialog({
        title,
        message: `Le raccolte contengono ${contentLabel}. Verranno eliminati definitivamente tutto il contenuto e le relative pagine.`,
        confirmText: 'Elimina tutto',
        danger: true,
        checkbox: {
          label: 'Mantieni i contenuti delle raccolte (sposta quaderni e sottoraccolte nella raccolta superiore)',
          checked: false,
          checkedMessage: 'Verranno eliminate solo le raccolte selezionate (e gli eventuali quaderni selezionati direttamente), spostando gli altri contenuti nella raccolta superiore.',
          checkedConfirmText: 'Elimina raccolte'
        }
      });
      confirmed = !!res?.confirmed;
      deleteContents = !res?.checked;
    }

    if (!confirmed) return;

    const progress = showProgressDialog('Eliminazione in corso...');
    try {
      progress.update({ done: 0, total: 0, label: 'Chiusura salvataggi e rimozione dati...' });
      for (const nbId of nbIds) {
        closeNotebookIfOpen(nbId);
      }
      if (deleteContents && subtree.nestedNotebooks.length > 0) {
        for (const nb of subtree.nestedNotebooks) {
          if (nb?.id) closeNotebookIfOpen(nb.id);
        }
      }
      await waitForPendingSaves();

      const { deletedFolderIds, deletedNotebookIds } = await deleteLibraryItemsFromDB({
        folderIds: fldIds,
        notebookIds: nbIds,
        deleteFolderContents: deleteContents
      });
      const deletedCount = deletedFolderIds.length + deletedNotebookIds.length;
      exitSelectionMode();
      broadcastTabEvent('notebook:deleted', {
        notebookIds: deletedNotebookIds,
        folderIds: deletedFolderIds
      });
      renderLibraryView();
      showToast(
        deletedCount === 1 ? 'Elemento eliminato' : `${deletedCount} elementi eliminati`,
        '🗑️'
      );
    } catch (err) {
      console.error('[delete-selection] failed:', err);
      showToast('Eliminazione fallita', '❌');
    } finally {
      progress.close();
    }
  };

  const importFile = async (file) => {
    if (!file) return;

    const progress = showProgressDialog('Importazione in corso...');
    try {
      const result = await importNotebooks(file, ({ done, total, notebookTitle }) => {
        progress.update({ done, total, label: notebookTitle });
      });
      progress.close();
      if (result && (result.notebooks?.length > 0 || result.createdFoldersCount > 0 || result.length > 0)) {
        renderLibraryView();
      }
    } catch (err) {
      console.error('[import] failed:', err);
      progress.close();
      showToast(`Importazione fallita: ${err.message || 'file non valido'}`, '❌');
    }
  };

  return {
    duplicateSelection,
    sendSelection,
    exportSelection,
    deleteSelection,
    importFile
  };
}
