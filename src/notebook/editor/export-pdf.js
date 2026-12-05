// ============================================================
// EXPORT PDF (Vettoriale nativo A4 via pdf-lib + fallback raster HD)
// Esecuzione off-thread in Web Worker dedicato (`pdf-export.worker.js`)
// con streaming progresso e fallback automatico su main thread.
// ============================================================

import { state } from '../../shared/core/state.js';
import { getSettings } from '../../shared/core/app-settings.js';
import { getCurrentNotebook } from '../../shared/persistence/session.js';
import { getPenCapabilities } from '../platform/profiles/index.js';
import { finalizePendingShape } from '../tools/shapes/shapes.js';
import { commitActiveTextBox } from '../tools/text.js';
import { closeAllEditorMenus } from '../toolbar/toolbar.js';
import { isPaperDark } from '../render/canvas-helpers.js';
import {
  escapeHtml,
  sanitizeDownloadFilename
} from '../../shared/core/helpers.js';
import { saveExportFile } from '../../shared/platform/desktop-bridge.js';
import { showToast } from '../../shared/ui-components/toast.js';
import { openModalOverlay } from '../../shared/ui-components/modal.js';

function _buildPdfExportFilename(rawTitle, { scope = 'all', pageNumber = 1 } = {}) {
  const safeTitle = sanitizeDownloadFilename(rawTitle, 'quaderno');
  if (scope === 'current') {
    const safePage = Math.max(1, Math.floor(Number(pageNumber) || 1));
    return `${safeTitle} - Pagina ${safePage}.pdf`;
  }
  return `${safeTitle}.pdf`;
}

export function exportToPDF() {
  closeAllEditorMenus();
  if (state.pendingShape) finalizePendingShape();
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }
  if (!state.pages || state.pages.length === 0) {
    showToast('Nessuna pagina da esportare', '⚠️');
    return;
  }
  if (document.getElementById('exportPdfModal')) return;

  const settings = getSettings();
  const totalPages = state.pages.length;
  const currentIdx = Math.max(0, Math.min(totalPages - 1, state.activePageIndex || 0));
  const defaultTheme = settings.printTheme === 'dark' ? 'dark' : 'light';
  const hasPattern = state.bgPattern && state.bgPattern !== 'blank';
  const defaultShowMargins = state.showMargins !== false;

  const patternLabels = {
    ruled: 'righe',
    grid: 'quadretti',
    dots: 'punti',
    blank: 'foglio bianco'
  };
  const patternLabel = patternLabels[state.bgPattern] || 'pattern';

  const overlay = document.createElement('div');
  overlay.id = 'exportPdfModal';
  overlay.className = 'fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  overlay.innerHTML = `
    <div class="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
      <div class="px-5 pt-5 pb-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
        <div>
          <h3 class="text-base font-bold text-slate-900 dark:text-white">Esporta PDF</h3>
          <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Testo e tratti vettoriali A4</p>
        </div>
        <button type="button" id="exportPdfCloseBtn" style="touch-action: manipulation;"
          class="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          aria-label="Chiudi">
          <svg class="w-4 h-4 pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>

      <div class="p-5 space-y-4 text-xs">
        <div>
          <span class="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Pagine</span>
          <div class="grid grid-cols-2 gap-2">
            <label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50/70 dark:has-[:checked]:bg-indigo-950/40">
              <input type="radio" name="exportPdfScope" value="all" checked class="accent-indigo-600">
              <span class="font-medium text-slate-800 dark:text-slate-200">Tutte (${totalPages})</span>
            </label>
            <label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50/70 dark:has-[:checked]:bg-indigo-950/40">
              <input type="radio" name="exportPdfScope" value="current" class="accent-indigo-600">
              <span class="font-medium text-slate-800 dark:text-slate-200">Corrente (${currentIdx + 1}/${totalPages})</span>
            </label>
          </div>
        </div>

        <div>
          <span class="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Tema</span>
          <div class="grid grid-cols-2 gap-2">
            <label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50/70 dark:has-[:checked]:bg-indigo-950/40">
              <input type="radio" name="exportPdfTheme" value="light" ${defaultTheme === 'light' ? 'checked' : ''} class="accent-indigo-600">
              <span class="font-medium text-slate-800 dark:text-slate-200">Chiaro (stampa)</span>
            </label>
            <label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50/70 dark:has-[:checked]:bg-indigo-950/40">
              <input type="radio" name="exportPdfTheme" value="dark" ${defaultTheme === 'dark' ? 'checked' : ''} class="accent-indigo-600">
              <span class="font-medium text-slate-800 dark:text-slate-200">Scuro (schermo)</span>
            </label>
          </div>
        </div>

        <div class="space-y-2 pt-1">
          <label class="flex items-start justify-between gap-3 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
            <div>
              <div class="font-semibold text-slate-800 dark:text-slate-200">Includi colore sfondo</div>
              <div class="text-[11px] text-slate-500 dark:text-slate-400">Disattiva per ottenere foglio bianco e risparmiare inchiostro</div>
            </div>
            <input type="checkbox" id="exportPdfIncludeBg" checked class="mt-0.5 w-4 h-4 accent-indigo-600 rounded cursor-pointer shrink-0">
          </label>

          <label class="flex items-start justify-between gap-3 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 ${hasPattern ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'}">
            <div>
              <div class="font-semibold text-slate-800 dark:text-slate-200">Includi ${escapeHtml(patternLabel)}</div>
              <div class="text-[11px] text-slate-500 dark:text-slate-400">${hasPattern ? 'Disattiva per esportare senza griglia o righe' : 'Il quaderno usa già sfondo bianco pulito'}</div>
            </div>
            <input type="checkbox" id="exportPdfIncludePattern" ${hasPattern ? 'checked' : 'disabled'} class="mt-0.5 w-4 h-4 accent-indigo-600 rounded shrink-0 ${hasPattern ? 'cursor-pointer' : ''}">
          </label>

          <label class="flex items-start justify-between gap-3 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
            <div>
              <div class="font-semibold text-slate-800 dark:text-slate-200">Includi margini</div>
              <div class="text-[11px] text-slate-500 dark:text-slate-400">Mostra o nascondi i margini interni del foglio</div>
            </div>
            <input type="checkbox" id="exportPdfIncludeMargins" ${defaultShowMargins ? 'checked' : ''} class="mt-0.5 w-4 h-4 accent-indigo-600 rounded cursor-pointer shrink-0">
          </label>
        </div>

        <p id="exportPdfHint" class="hidden text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl px-3 py-2 leading-relaxed"></p>

        <div id="exportPdfProgressBox" class="hidden space-y-1.5 pt-1">
          <div class="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            <span id="exportPdfProgressText">Preparazione PDF...</span>
            <span id="exportPdfProgressPct" class="tabular-nums">0%</span>
          </div>
          <div class="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div id="exportPdfProgressBar" class="h-full bg-indigo-600 transition-all duration-150" style="width: 0%"></div>
          </div>
        </div>
      </div>

      <div class="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60">
        <button type="button" id="exportPdfCancelBtn" style="touch-action: manipulation;"
          class="px-3.5 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 font-semibold text-xs transition cursor-pointer">
          Annulla
        </button>
        <button type="button" id="exportPdfConfirmBtn" style="touch-action: manipulation;"
          class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
          Scarica PDF
        </button>
      </div>
    </div>
  `;

  let isExporting = false;

  const includeBgInput = overlay.querySelector('#exportPdfIncludeBg');
  const includePatternInput = overlay.querySelector('#exportPdfIncludePattern');
  const includeMarginsInput = overlay.querySelector('#exportPdfIncludeMargins');
  const hintEl = overlay.querySelector('#exportPdfHint');
  const progressBox = overlay.querySelector('#exportPdfProgressBox');
  const progressText = overlay.querySelector('#exportPdfProgressText');
  const progressPct = overlay.querySelector('#exportPdfProgressPct');
  const progressBar = overlay.querySelector('#exportPdfProgressBar');
  const confirmBtn = overlay.querySelector('#exportPdfConfirmBtn');
  const cancelBtn = overlay.querySelector('#exportPdfCancelBtn');
  const closeBtn = overlay.querySelector('#exportPdfCloseBtn');

  const updateHint = () => {
    const themeVal = overlay.querySelector('input[name="exportPdfTheme"]:checked')?.value || 'light';
    const includeBg = !!includeBgInput?.checked;
    const themeDark = themeVal === 'dark';
    const paperIsDark = isPaperDark(themeDark, state.paperColor);

    if (!includeBg && paperIsDark) {
      hintEl.textContent = 'Senza sfondo, il PDF userà carta bianca e adatterà automaticamente inchiostro e testo in scuro per mantenerli leggibili.';
      hintEl.classList.remove('hidden');
    } else if (includeBg && state.paperColor && isPaperDark(themeDark, state.paperColor)) {
      hintEl.textContent = 'Il foglio ha uno sfondo scuro: per stampare risparmiando inchiostro puoi disattivare "Includi colore sfondo".';
      hintEl.classList.remove('hidden');
    } else {
      hintEl.classList.add('hidden');
    }
  };

  overlay.querySelectorAll('input[name="exportPdfTheme"], #exportPdfIncludeBg').forEach(el => {
    el.addEventListener('change', updateHint);
  });
  updateHint();

  const modalCtrl = openModalOverlay(overlay, {
    id: 'exportPdfModal',
    ariaLabel: 'Esporta PDF',
    canClose: () => !isExporting
  });

  const close = () => {
    modalCtrl.close('cancel');
  };

  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);

  confirmBtn.addEventListener('click', async () => {
    if (isExporting) return;
    isExporting = true;

    const scope = overlay.querySelector('input[name="exportPdfScope"]:checked')?.value === 'current'
      ? 'current'
      : 'all';
    const themeMode = overlay.querySelector('input[name="exportPdfTheme"]:checked')?.value === 'dark'
      ? 'dark'
      : 'light';
    const includeBackground = !!includeBgInput?.checked;
    const includePattern = hasPattern && !!includePatternInput?.checked;
    const includeMargins = !!includeMarginsInput?.checked;

    const pagesToExport = scope === 'current'
      ? [state.pages[currentIdx]].filter(Boolean)
      : state.pages;

    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    closeBtn.disabled = true;
    overlay.querySelectorAll('input').forEach(i => { i.disabled = true; });
    progressBox.classList.remove('hidden');

    try {
      const [{ serializePagesForPdfExport }, { generatePdfBytesOffThread }] = await Promise.all([
        import('./pdf-export-core.js'),
        import('./pdf-export-client.js')
      ]);
      const nb = getCurrentNotebook();
      const payload = {
        pages: serializePagesForPdfExport(pagesToExport),
        notebookTitle: nb?.title || '',
        paperConfig: {
          bgPattern: state.bgPattern || 'ruled',
          paperColor: state.paperColor || null,
          patternColor: state.patternColor || null
        },
        platformFamily: state.platform?.family || 'desktop',
        defaultSmoothing: state.smoothing,
        caps: getPenCapabilities(),
        options: {
          includeBackground,
          includePattern,
          includeMargins,
          themeDark: themeMode === 'dark'
        }
      };

      const pdfBytes = await generatePdfBytesOffThread(payload, (done, total) => {
        const pct = Math.round((done / Math.max(1, total)) * 100);
        progressText.textContent = `Esportazione pagina ${done} di ${total}...`;
        progressPct.textContent = `${pct}%`;
        progressBar.style.width = `${pct}%`;
      });

      const filename = _buildPdfExportFilename(nb?.title, {
        scope,
        pageNumber: currentIdx + 1
      });

      const saveResult = await saveExportFile(pdfBytes, filename, {
        mimeType: 'application/pdf',
        filterName: 'Documento PDF',
        extensions: ['pdf']
      });
      if (saveResult.cancelled) {
        isExporting = false;
        confirmBtn.disabled = false;
        cancelBtn.disabled = false;
        closeBtn.disabled = false;
        overlay.querySelectorAll('input').forEach(i => {
          if (i.id === 'exportPdfIncludePattern' && !hasPattern) return;
          i.disabled = false;
        });
        progressBox.classList.add('hidden');
        return;
      }
      showToast('PDF esportato con successo', '📄');
      isExporting = false;
      close();
    } catch (err) {
      console.error('Errore esportazione PDF:', err);
      showToast('Errore durante la creazione del PDF', '⚠️');
      isExporting = false;
      confirmBtn.disabled = false;
      cancelBtn.disabled = false;
      closeBtn.disabled = false;
      overlay.querySelectorAll('input').forEach(i => {
        if (i.id === 'exportPdfIncludePattern' && !hasPattern) return;
        i.disabled = false;
      });
      progressBox.classList.add('hidden');
    }
  });
}