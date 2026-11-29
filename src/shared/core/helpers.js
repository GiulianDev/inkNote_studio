// ============================================================
// HELPER PURI & UTILITY FILE GENERICHE
// ============================================================

const DEFAULT_MAX_FILENAME_LENGTH = 80;

export function generatePageId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return 'pg_' + crypto.randomUUID();
  }
  return 'pg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

export function setNonEnumerable(obj, key, value) {
  if (!obj || typeof obj !== 'object') return;
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (desc && desc.configurable === false) {
    if (desc.writable) obj[key] = value;
    return;
  }
  if (desc && desc.enumerable === false && desc.writable) {
    obj[key] = value;
    return;
  }
  Object.defineProperty(obj, key, {
    value,
    enumerable: false,
    configurable: true,
    writable: true
  });
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fastHypot(dx, dy) {
  return Math.sqrt(dx * dx + dy * dy);
}

export function sanitizeDownloadFilename(
  rawName,
  fallback = 'quaderno',
  maxLength = DEFAULT_MAX_FILENAME_LENGTH
) {
  const cleaned = String(rawName ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleaned || fallback;
  const limit = Math.max(1, Number(maxLength) || DEFAULT_MAX_FILENAME_LENGTH);
  return base.slice(0, limit);
}

export function triggerFileDownload(
  data,
  filename,
  { mimeType = 'application/octet-stream', revokeDelayMs = 1500 } = {}
) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename || 'download';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(url);
  }, revokeDelayMs);
  return blob;
}
