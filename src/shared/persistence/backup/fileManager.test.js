import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFileBytes,
  buildBackupFilename,
  hasBackupExtension,
  validateBackupFile,
  hasImportableBackupResult
} from './backup-helpers.js';
import {
  sanitizeDownloadFilename,
  triggerFileDownload
} from '../../core/helpers.js';

describe('backup fileManager & download helpers', () => {
  it('formats byte sizes across units and handles invalid inputs safely', () => {
    assert.equal(formatFileBytes(0), '0 B');
    assert.equal(formatFileBytes(-10), '0 B');
    assert.equal(formatFileBytes(Number.NaN), '0 B');
    assert.equal(formatFileBytes(512), '512 B');
    assert.equal(formatFileBytes(2048), '2.0 KB');
    assert.equal(formatFileBytes(1024 * 1024 * 1.5), '1.50 MB');
    assert.equal(formatFileBytes(1024 * 1024 * 1024 * 2), '2.00 GB');
  });

  it('builds deterministic .inknote backup filenames from Date', () => {
    const d = new Date(2026, 10, 5); // 2026-11-05
    assert.equal(buildBackupFilename(d), 'inknote_backup_2026-11-05.inknote');
    assert.match(buildBackupFilename(new Date('invalid')), /^inknote_backup_\d{4}-\d{2}-\d{2}\.inknote$/);
  });

  it('sanitizes download filenames cleanly', () => {
    assert.equal(sanitizeDownloadFilename('  Appunti: Analisi / 1*  '), 'Appunti_ Analisi _ 1_');
    assert.equal(sanitizeDownloadFilename('   ', 'quaderno'), 'quaderno');
    assert.equal(sanitizeDownloadFilename('a'.repeat(120)).length, 80);
  });

  it('validates backup files and extensions accurately', () => {
    assert.equal(hasBackupExtension('archivio.inknote'), true);
    assert.equal(hasBackupExtension('ARCHIVIO.INKNOTE'), true);
    assert.equal(hasBackupExtension('appunti.pdf'), false);

    assert.equal(validateBackupFile(null).valid, false);
    assert.equal(validateBackupFile({ name: 'empty.inknote', size: 0 }).valid, false);
    assert.equal(validateBackupFile({ name: 'wrong.txt', size: 120 }).valid, false);
    assert.equal(validateBackupFile({ name: 'backup.inknote', size: 120 }).valid, true);
    assert.equal(validateBackupFile({ name: '', size: 120 }).valid, true);
  });

  it('detects non-empty import results across formats', () => {
    assert.equal(hasImportableBackupResult(null), false);
    assert.equal(hasImportableBackupResult({ notebooks: [], createdFoldersCount: 0 }), false);
    assert.equal(hasImportableBackupResult({ notebooks: [{ id: 'n1' }], createdFoldersCount: 0 }), true);
    assert.equal(hasImportableBackupResult({ notebooks: [], createdFoldersCount: 2 }), true);
    assert.equal(hasImportableBackupResult([{ id: 'n1' }]), true);
    assert.equal(hasImportableBackupResult([]), false);
  });

  it('triggers Blob anchor download and cleans up object URL', async () => {
    const prevDocument = globalThis.document;
    const prevCreateObjectURL = URL.createObjectURL;
    const prevRevokeObjectURL = URL.revokeObjectURL;

    const clicks = [];
    const removed = [];
    const revoked = [];
    const appended = [];

    const fakeAnchor = {
      href: '',
      download: '',
      style: {},
      click() { clicks.push({ href: this.href, download: this.download }); },
      remove() { removed.push(this.href); }
    };

    globalThis.document = {
      createElement(tag) {
        assert.equal(tag, 'a');
        return fakeAnchor;
      },
      body: {
        appendChild(el) { appended.push(el); }
      }
    };
    URL.createObjectURL = () => 'blob:mock-url';
    URL.revokeObjectURL = (url) => { revoked.push(url); };

    try {
      const blob = triggerFileDownload(new Uint8Array([1, 2, 3]), 'test.pdf', {
        mimeType: 'application/pdf',
        revokeDelayMs: 10
      });
      assert.equal(blob.type, 'application/pdf');
      assert.equal(appended.length, 1);
      assert.deepEqual(clicks, [{ href: 'blob:mock-url', download: 'test.pdf' }]);

      await new Promise((r) => setTimeout(r, 25));
      assert.deepEqual(removed, ['blob:mock-url']);
      assert.deepEqual(revoked, ['blob:mock-url']);
    } finally {
      globalThis.document = prevDocument;
      URL.createObjectURL = prevCreateObjectURL;
      URL.revokeObjectURL = prevRevokeObjectURL;
    }
  });
});
