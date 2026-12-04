/**
 * @module shared/persistence/backup/fileManager
 *
 * Gestione centralizzata di importazione ed esportazione backup `.inknote`:
 * - Esportazione quaderni e raccolte in formato `.inknote`
 * - Flussi UI di import/export con dialog di progresso per libreria ed editor
 * - Binding dell'input file backup
 */

import { loadNotebookWithPages, loadAllFoldersFromDB } from '../db.js';
import { serializeBackup } from '../backup-format.js';
import { importNotebooks } from './backup-import.js';
import { showProgressDialog } from '../../ui-components/progress-dialog.js';
import { buildFolderAncestorPath, collectFoldersForExport } from '../../core/folder-tree.js';
import { saveExportFile } from '../../platform/desktop-bridge.js';
import { showToast } from '../../ui-components/toast.js';
import {
  BACKUP_FILE_EXTENSION,
  formatFileBytes,
  buildBackupFilename,
  hasBackupExtension,
  validateBackupFile,
  hasImportableBackupResult
} from './backup-helpers.js';

export {
  BACKUP_FILE_EXTENSION,
  formatFileBytes,
  buildBackupFilename,
  hasBackupExtension,
  validateBackupFile,
  hasImportableBackupResult
};

export async function exportNotebooks(notebookIds, onProgress, options = {}) {
  const safeNbIds = Array.isArray(notebookIds) ? notebookIds : [];
  const selectedFolderIds = options.selectedFolderIds instanceof Set
    ? options.selectedFolderIds
    : (Array.isArray(options.selectedFolderIds) ? new Set(options.selectedFolderIds) : new Set());

  if (safeNbIds.length === 0 && selectedFolderIds.size === 0) {
    showToast('Nessun elemento selezionato', '⚠️');
    return false;
  }

  const folders = Array.isArray(options.folders)
    ? options.folders
    : await loadAllFoldersFromDB();
  const folderMap = new Map(folders.filter(f => f && f.id).map(f => [f.id, f]));

  const notebooks = [];
  for (const id of safeNbIds) {
    const nb = await loadNotebookWithPages(id);
    if (!nb) continue;
    if (nb.folderId && folderMap.has(nb.folderId)) {
      nb.folderPath = buildFolderAncestorPath(nb.folderId, folderMap, selectedFolderIds);
    }
    notebooks.push(nb);
  }

  const exportFolders = collectFoldersForExport({
    selectedFolderIds,
    notebooks,
    folders
  });

  if (notebooks.length === 0 && exportFolders.length === 0) {
    showToast('Nessun elemento da esportare', '⚠️');
    return false;
  }

  const blob = await serializeBackup(notebooks, onProgress, { folders: exportFolders });
  const filename = buildBackupFilename();
  const saveResult = await saveExportFile(blob, filename, {
    filterName: 'Backup InkNote Studio',
    extensions: ['inknote'],
    revokeDelayMs: 1000
  });
  if (saveResult.cancelled) {
    return false;
  }

  showToast(`Backup creato: ${filename} (${formatFileBytes(blob.size)})`, '💾');
  return true;
}

export async function exportBackupWithProgress({
  notebookIds,
  selectedFolderIds,
  folders,
  progressTitle = 'Esportazione in corso...'
} = {}) {
  const progress = showProgressDialog(progressTitle);
  try {
    return await exportNotebooks(
      notebookIds,
      ({ done, total, notebookTitle }) => {
        progress.update({ done, total, label: notebookTitle });
      },
      { folders, selectedFolderIds }
    );
  } catch (err) {
    console.error('[export] failed:', err);
    showToast('Esportazione fallita', '❌');
    return false;
  } finally {
    progress.close();
  }
}

export async function exportCurrentNotebookFlow({ closeMenus, flushNotebook } = {}) {
  closeMenus?.();

  let nb;
  try {
    nb = await flushNotebook?.();
  } catch (err) {
    console.error('[editor-export] save before export failed:', err);
    showToast('Salvataggio non riuscito prima dell\'esportazione', '❌');
    return false;
  }

  if (!nb) {
    showToast('Nessun quaderno aperto', '⚠️');
    return false;
  }

  return exportBackupWithProgress({
    notebookIds: [nb.id],
    progressTitle: 'Esportazione quaderno...'
  });
}

export async function importBackupFileFlow(file, { onImported } = {}) {
  if (!file) return null;

  const check = validateBackupFile(file);
  if (!check.valid) {
    showToast(check.reason || 'File non valido', '⚠️');
    return null;
  }

  const progress = showProgressDialog('Importazione in corso...');
  try {
    const result = await importNotebooks(file, ({ done, total, notebookTitle }) => {
      progress.update({ done, total, label: notebookTitle });
    });
    progress.close();
    if (hasImportableBackupResult(result)) {
      await onImported?.(result);
    }
    return result;
  } catch (err) {
    console.error('[import] failed:', err);
    progress.close();
    showToast(`Importazione fallita: ${err.message || 'file non valido'}`, '❌');
    return null;
  }
}

export function bindBackupFileInput({ importButton, fileInput, onImported } = {}) {
  if (!fileInput) {
    return {
      openPicker: () => {}
    };
  }

  const openPicker = () => {
    fileInput.click();
  };

  if (importButton) {
    importButton.addEventListener('click', openPicker);
  }

  fileInput.addEventListener('change', (e) => {
    const file = e.target?.files?.[0];
    if (file) {
      void importBackupFileFlow(file, { onImported });
    }
    fileInput.value = '';
  });

  return { openPicker };
}
