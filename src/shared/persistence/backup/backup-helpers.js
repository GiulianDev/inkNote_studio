/**
 * @module shared/persistence/backup/backup-helpers
 *
 * Helper puri per backup `.inknote` (dimensioni, nomi file, validazione input).
 */

export const BACKUP_FILE_EXTENSION = '.inknote';

export function formatFileBytes(bytes) {
  const safeBytes = Number(bytes);
  if (!Number.isFinite(safeBytes) || safeBytes <= 0) return '0 B';
  if (safeBytes < 1024) return `${Math.round(safeBytes)} B`;
  if (safeBytes < 1024 * 1024) return `${(safeBytes / 1024).toFixed(1)} KB`;
  if (safeBytes < 1024 * 1024 * 1024) return `${(safeBytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(safeBytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function buildBackupFilename(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `inknote_backup_${year}-${month}-${day}${BACKUP_FILE_EXTENSION}`;
}

export function hasBackupExtension(filename) {
  return String(filename ?? '').trim().toLowerCase().endsWith(BACKUP_FILE_EXTENSION);
}

export function validateBackupFile(file) {
  if (!file || typeof file !== 'object') {
    return { valid: false, reason: 'Nessun file selezionato' };
  }
  if (typeof file.size === 'number' && file.size <= 0) {
    return { valid: false, reason: 'Il file selezionato è vuoto' };
  }
  if (typeof file.name === 'string' && file.name.trim() && !hasBackupExtension(file.name)) {
    return {
      valid: false,
      reason: `Formato non valido: seleziona un file ${BACKUP_FILE_EXTENSION}`
    };
  }
  return { valid: true, reason: null };
}

export function hasImportableBackupResult(result) {
  if (!result) return false;
  if (Array.isArray(result)) return result.length > 0;
  return Boolean(
    (Array.isArray(result.notebooks) && result.notebooks.length > 0) ||
    Number(result.createdFoldersCount) > 0 ||
    Number(result.length) > 0
  );
}
