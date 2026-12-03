/**
 * @module shared/ui-components/toast
 *
 * Notifiche toast temporanee e badge di stato editor.
 */

import { resolveToastIconHtml, resolveToastTone } from './ui-icons.js';

export function showToast(msg, icon = 'info', durationMs = 2800) {
  const toast = document.getElementById('toastNotification');
  if (!toast) return;
  const msgEl = document.getElementById('toastMessage');
  const iconEl = document.getElementById('toastIcon');
  toast.dataset.toastTone = resolveToastTone(icon);
  if (msgEl) msgEl.innerText = msg;
  if (iconEl) iconEl.innerHTML = resolveToastIconHtml(icon);
  toast.classList.remove('translate-y-2', 'opacity-0');
  toast.classList.add('translate-y-0', 'opacity-100');
  clearTimeout(toast._hideTimer);
  toast._hideTimer = setTimeout(() => {
    toast.classList.remove('translate-y-0', 'opacity-100');
    toast.classList.add('translate-y-2', 'opacity-0');
  }, durationMs);
}

export function showStatusBadge(txt) {
  const el = document.getElementById('statusBadge');
  if (el) el.innerText = txt;
}
