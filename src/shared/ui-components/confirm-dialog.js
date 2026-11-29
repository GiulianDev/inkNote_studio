/**
 * @module shared/ui-components/confirm-dialog
 *
 * Dialog di conferma modale condiviso con supporto checkbox opzionale.
 */

import { openModalOverlay } from './modal.js';
import { escapeHtml } from '../core/helpers.js';

export function showConfirmDialog({
  title = 'Conferma',
  message = '',
  confirmText = 'Conferma',
  cancelText = 'Annulla',
  danger = false,
  checkbox = null
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    const confirmClasses = danger
      ? 'bg-rose-600 hover:bg-rose-700 text-white'
      : 'bg-indigo-600 hover:bg-indigo-700 text-white';

    const hasCheckbox = !!(checkbox && typeof checkbox === 'object' && checkbox.label);
    const initialChecked = hasCheckbox ? !!checkbox.checked : false;
    const initialMessage = (hasCheckbox && initialChecked && checkbox.checkedMessage)
      ? checkbox.checkedMessage
      : message;
    const initialConfirmText = (hasCheckbox && initialChecked && checkbox.checkedConfirmText)
      ? checkbox.checkedConfirmText
      : confirmText;

    overlay.innerHTML = `
      <div class="bg-white dark:bg-slate-900 rounded-2xl max-w-sm w-full shadow-2xl border border-slate-200 dark:border-slate-800 p-5">
        <h3 class="text-sm font-bold text-slate-900 dark:text-white">${escapeHtml(title)}</h3>
        ${initialMessage ? `<p data-confirm-message class="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">${escapeHtml(initialMessage)}</p>` : ''}
        ${hasCheckbox ? `
          <label style="touch-action: manipulation;"
            class="mt-3.5 flex items-start gap-2.5 p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 cursor-pointer select-none">
            <input type="checkbox" data-confirm-checkbox ${initialChecked ? 'checked' : ''}
              style="touch-action: manipulation;"
              class="mt-0.5 w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500 cursor-pointer shrink-0">
            <span class="text-xs font-medium text-slate-700 dark:text-slate-200 leading-snug">${escapeHtml(checkbox.label)}</span>
          </label>
        ` : ''}
        <div class="flex items-center justify-end gap-2 mt-5">
          <button type="button" data-confirm-cancel style="touch-action: manipulation;"
            class="px-3.5 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-xs transition cursor-pointer">
            ${escapeHtml(cancelText)}
          </button>
          <button type="button" data-confirm-ok style="touch-action: manipulation;"
            class="px-3.5 py-2 rounded-xl font-semibold text-xs shadow-sm transition cursor-pointer ${confirmClasses}">
            ${escapeHtml(initialConfirmText)}
          </button>
        </div>
      </div>
    `;

    const msgEl = overlay.querySelector('[data-confirm-message]');
    const okBtn = overlay.querySelector('[data-confirm-ok]');
    const checkboxEl = overlay.querySelector('[data-confirm-checkbox]');

    if (hasCheckbox && checkboxEl) {
      checkboxEl.addEventListener('change', () => {
        const isChecked = !!checkboxEl.checked;
        if (msgEl) {
          msgEl.textContent = (isChecked && checkbox.checkedMessage) ? checkbox.checkedMessage : message;
        }
        if (okBtn) {
          okBtn.textContent = (isChecked && checkbox.checkedConfirmText) ? checkbox.checkedConfirmText : confirmText;
        }
      });
    }

    let settled = false;
    const finish = (confirmed) => {
      if (settled) return;
      settled = true;
      const checked = !!(checkboxEl && checkboxEl.checked);
      resolve(hasCheckbox ? { confirmed, checked } : confirmed);
    };

    const modalCtrl = openModalOverlay(overlay, {
      id: 'confirmDialog',
      ariaLabel: title,
      onClose: () => finish(false)
    });

    const close = (confirmed) => {
      finish(confirmed);
      modalCtrl.close(confirmed ? 'confirm' : 'cancel');
    };

    overlay.querySelector('[data-confirm-cancel]')?.addEventListener('click', () => close(false));
    okBtn?.addEventListener('click', () => close(true));
  });
}
