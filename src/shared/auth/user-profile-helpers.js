/**
 * @module shared/auth/user-profile-helpers
 *
 * Logica pura di normalizzazione, validazione e hashing privacy-safe
 * per profilo utente, @username ed email nella directory Firestore.
 */

const HANDLE_REGEX = /^[a-z0-9_]{3,24}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function isValidEmailFormat(raw) {
  const email = normalizeEmail(raw);
  return email.length > 3 && email.length <= 254 && EMAIL_REGEX.test(email);
}

export function normalizeHandle(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim().toLowerCase();
  if (s.startsWith('@')) s = s.slice(1);
  s = s.replace(/[^a-z0-9_]/g, '');
  return s.slice(0, 24);
}

export function isValidHandle(handle) {
  return typeof handle === 'string' && HANDLE_REGEX.test(handle);
}

export function buildSafeDisplayName(user) {
  const raw = String(user?.displayName || user?.email?.split('@')[0] || 'Utente InkNote').trim();
  return (raw || 'Utente InkNote').slice(0, 80);
}

export function suggestHandleFromUser(user) {
  const emailPart = normalizeEmail(user?.email || '').split('@')[0] || '';
  const namePart = String(user?.displayName || '').toLowerCase();
  let base = (emailPart || namePart || 'user')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (base.length < 3) base = 'inknote';
  const suffixSeed = String(user?.uid || Math.random().toString(36).slice(2))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const suffix = (suffixSeed.slice(-4) || '01').padStart(2, '0');
  const trimmedBase = base.slice(0, Math.max(3, 24 - 1 - suffix.length));
  const candidate = `${trimmedBase}_${suffix}`.slice(0, 24);
  return isValidHandle(candidate) ? candidate : `user_${suffix}`.slice(0, 24);
}

export function sanitizePhotoUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 500) return '';
  if (!trimmed.startsWith('https://')) return '';
  return trimmed;
}

export async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API non disponibile');
  }
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function hashNormalizedEmail(email) {
  const normalized = normalizeEmail(email);
  if (!isValidEmailFormat(normalized)) return '';
  return sha256Hex(normalized);
}
