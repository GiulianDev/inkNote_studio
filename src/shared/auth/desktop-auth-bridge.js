/**
 * @module shared/auth/desktop-auth-bridge
 *
 * Pagina bridge eseguita nel browser di sistema (?desktop_auth=1) per autenticare
 * l'app desktop Tauri con Firebase Auth Google senza esporre client_secret né usare
 * domini non autorizzati nella WebView.
 *
 * Sicurezza:
 *  - Accetta esclusivamente porte loopback locali (1024..65535) su 127.0.0.1 / localhost
 *  - Valida rigorosamente `state` e `mode`
 *  - Invia idToken / accessToken solo nel body POST (mai nella query string)
 */

import {
  parseDesktopAuthBridgeParams,
  buildLoopbackCallbackUrls,
  buildDesktopAuthPayload
} from '../platform/desktop-bridge.js';
import {
  isFirebaseReady,
  signInWithGooglePopupRaw,
  requestContactsPopupRaw
} from './firebase.js';
import { formatAuthErrorMessage } from './firebase-config-helpers.js';

function _applyThemeFromStorage() {
  let theme = 'auto';
  try {
    const raw = localStorage.getItem('inknote_settings');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.theme === 'dark' || parsed?.theme === 'light') {
        theme = parsed.theme;
      }
    }
  } catch {
    // ignore storage errors
  }
  const prefersDark = typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
  const isDark = theme === 'dark' || (theme === 'auto' && prefersDark);
  document.documentElement.classList.toggle('dark', Boolean(isDark));
}

async function _postCallbackJson(port, payload, fetchFn = fetch) {
  const urls = buildLoopbackCallbackUrls(port);
  for (const url of urls) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller?.signal
      });
      if (res.ok) return { ok: true, url };
    } catch {
      // try next loopback host / fallback form
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return { ok: false, url: urls[0] || '' };
}

function _submitPostForm(actionUrl, payload) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = actionUrl;
  form.style.display = 'none';

  for (const [key, value] of Object.entries(payload)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = key;
    input.value = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value ?? '');
    form.appendChild(input);
  }

  document.body.appendChild(form);
  form.submit();
}

export function mountDesktopAuthBridge() {
  _applyThemeFromStorage();
  const parsed = parseDesktopAuthBridgeParams(window.location.search);

  document.body.className = 'min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-4 font-sans antialiased';
  document.body.innerHTML = `
    <main class="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl p-6 space-y-5">
      <div class="flex items-center gap-3">
        <div class="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
          <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z"/>
          </svg>
        </div>
        <div class="min-w-0">
          <h1 id="desktopBridgeTitle" class="text-base font-bold text-slate-900 dark:text-white leading-snug"></h1>
          <p class="text-xs text-slate-500 dark:text-slate-400">InkNote Studio Desktop</p>
        </div>
      </div>

      <p id="desktopBridgeSubtitle" class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed"></p>

      <div id="desktopBridgeHintBox" class="hidden rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-600 dark:text-slate-300"></div>

      <div id="desktopBridgeStatusBox" class="hidden rounded-xl px-3.5 py-2.5 text-xs font-medium leading-relaxed border"></div>

      <div id="desktopBridgeActions" class="flex flex-col gap-2.5 pt-1">
        <button id="desktopBridgeContinueBtn" type="button"
          class="w-full px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 disabled:cursor-default text-white text-sm font-semibold shadow-sm transition cursor-pointer flex items-center justify-center gap-2">
          <span>Continua con Google</span>
        </button>
        <button id="desktopBridgeFallbackFormBtn" type="button"
          class="hidden w-full px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-sm transition cursor-pointer">
          Completa e torna a InkNote Studio
        </button>
        <button id="desktopBridgeCancelBtn" type="button"
          class="w-full px-4 py-2 rounded-xl text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold transition cursor-pointer">
          Annulla
        </button>
      </div>
    </main>
  `;

  const titleEl = document.getElementById('desktopBridgeTitle');
  const subtitleEl = document.getElementById('desktopBridgeSubtitle');
  const hintBox = document.getElementById('desktopBridgeHintBox');
  const statusBox = document.getElementById('desktopBridgeStatusBox');
  const continueBtn = document.getElementById('desktopBridgeContinueBtn');
  const fallbackFormBtn = document.getElementById('desktopBridgeFallbackFormBtn');
  const cancelBtn = document.getElementById('desktopBridgeCancelBtn');

  const setStatus = (tone, text) => {
    if (!statusBox) return;
    if (!text) {
      statusBox.className = 'hidden';
      statusBox.textContent = '';
      return;
    }
    const toneClasses = tone === 'success'
      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
      : (tone === 'error'
        ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
        : 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-200');
    statusBox.className = `rounded-xl px-3.5 py-2.5 text-xs font-medium leading-relaxed border ${toneClasses}`;
    statusBox.textContent = text;
  };

  if (!parsed.valid) {
    titleEl.textContent = 'Richiesta di accesso non valida';
    subtitleEl.textContent = parsed.error || 'Chiudi questa scheda e avvia nuovamente l’accesso dall’app desktop.';
    continueBtn.classList.add('hidden');
    cancelBtn.textContent = 'Chiudi scheda';
    cancelBtn.addEventListener('click', () => {
      try { window.close(); } catch { /* ignore */ }
    });
    return;
  }

  const isContacts = parsed.mode === 'contacts';
  titleEl.textContent = isContacts ? 'Autorizza Contatti Google' : 'Accedi con Google';
  subtitleEl.textContent = isContacts
    ? 'Conferma l’autorizzazione ai contatti nel browser per trovare i tuoi amici su InkNote Studio Desktop.'
    : 'Completa l’accesso con Google nel browser per sbloccare la sincronizzazione cloud e la condivisione su InkNote Studio Desktop.';

  if (parsed.loginHint) {
    hintBox.classList.remove('hidden');
    hintBox.textContent = `Account richiesto: ${parsed.loginHint}`;
  }

  if (!isFirebaseReady()) {
    continueBtn.disabled = true;
    setStatus('error', 'Configurazione Firebase mancante su questa pagina. Verifica le variabili ambiente del deploy web.');
    return;
  }

  let busy = false;
  let lastPayload = null;
  const fallbackUrl = buildLoopbackCallbackUrls(parsed.port)[0];

  fallbackFormBtn.addEventListener('click', () => {
    if (!lastPayload || !fallbackUrl) return;
    _submitPostForm(fallbackUrl, lastPayload);
  });

  cancelBtn.addEventListener('click', async () => {
    if (busy) return;
    const cancelPayload = buildDesktopAuthPayload({
      state: parsed.state,
      mode: parsed.mode,
      cancelled: true
    });
    await _postCallbackJson(parsed.port, cancelPayload);
    setStatus('info', 'Operazione annullata. Puoi chiudere questa scheda.');
    continueBtn.disabled = true;
    try { window.close(); } catch { /* ignore */ }
  });

  continueBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    continueBtn.disabled = true;
    setStatus('info', 'Apertura finestra di accesso Google...');

    try {
      const authResult = isContacts
        ? await requestContactsPopupRaw({ loginHint: parsed.loginHint })
        : await signInWithGooglePopupRaw({ loginHint: parsed.loginHint });

      const payload = buildDesktopAuthPayload({
        state: parsed.state,
        mode: parsed.mode,
        idToken: authResult.idToken,
        accessToken: authResult.accessToken,
        email: authResult.email
      });
      lastPayload = payload;

      setStatus('info', 'Invio credenziali all’app desktop in corso...');
      const delivery = await _postCallbackJson(parsed.port, payload);
      if (delivery.ok) {
        setStatus('success', 'Accesso completato! Puoi chiudere questa scheda e tornare a InkNote Studio.');
        continueBtn.classList.add('hidden');
        cancelBtn.textContent = 'Chiudi scheda';
        setTimeout(() => {
          try { window.close(); } catch { /* ignore */ }
        }, 500);
        return;
      }

      // Alcuni browser (es. Safari su HTTPS -> HTTP 127.0.0.1) bloccano fetch ma consentono form POST top-level
      if (fallbackUrl) {
        fallbackFormBtn.classList.remove('hidden');
        setStatus('info', 'Reindirizzamento all’app desktop... Se non avviene automaticamente, premi il pulsante verde qui sotto.');
        _submitPostForm(fallbackUrl, payload);
      } else {
        setStatus('error', 'Impossibile contattare l’app desktop in esecuzione su questo computer.');
      }
    } catch (err) {
      const friendly = formatAuthErrorMessage(err) || err?.message || 'Accesso Google non riuscito.';
      setStatus('error', friendly);
      continueBtn.disabled = false;
    } finally {
      busy = false;
    }
  });
}
