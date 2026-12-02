/**
 * Dialog di progresso modale (Ultra-Flat Tecnico).
 * Riusato per export, import, sync e apertura/aggiornamento quaderni.
 */

import { openModalOverlay } from './modal.js';

export function showProgressDialog(title = 'Elaborazione...') {
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 bg-slate-950/35 dark:bg-slate-950/60 z-[100] flex items-center justify-center p-4 cursor-wait';
  overlay.innerHTML = `
    <div class="bg-[var(--ink-bg-surface)] text-[var(--ink-text-primary)] rounded-xl max-w-sm w-full shadow-[var(--ink-elevation-float)] border border-[var(--ink-border)] p-5">
      <div class="flex items-center gap-2.5 mb-3">
        <svg class="w-4 h-4 shrink-0 text-[var(--ink-accent)] animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.22" stroke-width="2.5"></circle>
          <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"></path>
        </svg>
        <h3 class="text-sm font-semibold text-[var(--ink-text-primary)] truncate" id="progressTitle"></h3>
      </div>
      <div class="relative w-full h-1.5 bg-[var(--ink-bg-subtle)] rounded-full overflow-hidden">
        <div class="h-full bg-[var(--ink-accent)] rounded-full transition-[width] duration-150 ease-out ink-progress-indeterminate" style="width: 35%" id="progressBar"></div>
      </div>
      <p class="text-xs text-[var(--ink-text-secondary)] mt-2.5 tabular-nums truncate" id="progressLabel">Preparazione...</p>
    </div>
  `;

  const titleEl = overlay.querySelector('#progressTitle');
  const bar = overlay.querySelector('#progressBar');
  const label = overlay.querySelector('#progressLabel');
  titleEl.textContent = title;

  const modalCtrl = openModalOverlay(overlay, {
    id: 'progressDialog',
    closeOnEscape: false,
    closeOnBackdrop: false,
    closeOnBack: false,
    ariaBusy: true,
    ariaLabel: title
  });

  return {
    setTitle(newTitle) {
      titleEl.textContent = newTitle;
      overlay.setAttribute('aria-label', newTitle);
    },
    update({ done = 0, total = 0, label: text } = {}) {
      if (total > 0) {
        bar.classList.remove('ink-progress-indeterminate');
        const pct = Math.max(0, Math.min(100, Math.round((done / total) * 100)));
        bar.style.width = `${pct}%`;
        label.innerText = text ? `${text} (${done}/${total})` : `${done}/${total}`;
      } else {
        bar.classList.add('ink-progress-indeterminate');
        bar.style.width = '35%';
        label.innerText = text || 'Preparazione...';
      }
    },
    close() {
      modalCtrl.close('programmatic');
    }
  };
}