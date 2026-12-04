/**
 * @module shared/platform/desktop-bridge
 *
 * Bridge cross-platform tra Web e Desktop (Tauri v2) per:
 *  - Rilevamento runtime Tauri senza dipendenze npm obbligatorie nel bundle Web
 *  - Salvataggio nativo file (PDF / backup `.inknote`) con dialog "Salva con nome"
 *  - Flusso OAuth Google su browser di sistema con callback loopback sicuro su 127.0.0.1
 *  - Risoluzione URL pubblico dell'app per auth bridge e link invito
 */

import { triggerFileDownload } from '../core/helpers.js';

const OAUTH_STATE_REGEX = /^[A-Za-z0-9_-]{16,128}$/;
const MIN_LOOPBACK_PORT = 1024;
const MAX_LOOPBACK_PORT = 65535;
const DEFAULT_OAUTH_TIMEOUT_MS = 180000;

export function isTauriRuntime(win = typeof window !== 'undefined' ? window : null) {
  if (!win || typeof win !== 'object') return false;
  return Boolean(win.__TAURI_INTERNALS__ || win.__TAURI__);
}

export function getTauriInvoke(win = typeof window !== 'undefined' ? window : null) {
  if (!win || typeof win !== 'object') return null;
  if (typeof win.__TAURI_INTERNALS__?.invoke === 'function') {
    return (cmd, args, options) => win.__TAURI_INTERNALS__.invoke(cmd, args, options);
  }
  if (typeof win.__TAURI__?.core?.invoke === 'function') {
    return (cmd, args, options) => win.__TAURI__.core.invoke(cmd, args, options);
  }
  return null;
}

export async function tauriInvoke(cmd, args = undefined, options = undefined, win = undefined) {
  const invoke = getTauriInvoke(win);
  if (!invoke) {
    throw new Error('Bridge desktop Tauri non disponibile');
  }
  return invoke(cmd, args, options);
}

export async function normalizeExportBytes(data) {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer());
  }
  if (data && typeof data.arrayBuffer === 'function') {
    return new Uint8Array(await data.arrayBuffer());
  }
  if (typeof data === 'string') {
    return new TextEncoder().encode(data);
  }
  throw new TypeError('Formato dati export non supportato');
}

export function resolveExportDialogFilters(filename, { extensions = null, filterName = '' } = {}) {
  let cleanExts = Array.isArray(extensions)
    ? extensions.map((ext) => String(ext || '').trim().replace(/^\./, '').toLowerCase()).filter(Boolean)
    : [];

  if (cleanExts.length === 0 && typeof filename === 'string') {
    const match = filename.trim().match(/\.([A-Za-z0-9]{1,12})$/);
    if (match) {
      cleanExts = [match[1].toLowerCase()];
    }
  }

  let resolvedName = typeof filterName === 'string' ? filterName.trim() : '';
  if (!resolvedName) {
    if (cleanExts.includes('pdf')) {
      resolvedName = 'Documento PDF';
    } else if (cleanExts.includes('inknote')) {
      resolvedName = 'Backup InkNote Studio';
    } else {
      resolvedName = 'File';
    }
  }

  return {
    filterName: resolvedName,
    extensions: cleanExts
  };
}

/**
 * Salva un file esportato usando la dialog nativa in Tauri oppure il download browser standard.
 * @returns {Promise<{ saved: boolean, cancelled: boolean, path: string | null, via: 'tauri' | 'browser' }>}
 */
export async function saveExportFile(
  data,
  filename,
  {
    mimeType = 'application/octet-stream',
    filterName = '',
    extensions = null,
    revokeDelayMs = 1500,
    runtimeWin = typeof window !== 'undefined' ? window : null,
    tauriInvokeFn = null,
    fallbackDownloadFn = triggerFileDownload
  } = {}
) {
  const safeFilename = String(filename || '').trim() || 'export';
  const invoke = typeof tauriInvokeFn === 'function' ? tauriInvokeFn : getTauriInvoke(runtimeWin);

  if (isTauriRuntime(runtimeWin) || typeof tauriInvokeFn === 'function') {
    if (!invoke) {
      throw new Error('Bridge di salvataggio desktop non disponibile');
    }
    const filterSpec = resolveExportDialogFilters(safeFilename, { extensions, filterName });
    const selectedPath = await invoke('desktop_pick_save_path', {
      defaultPath: safeFilename,
      filterName: filterSpec.filterName,
      extensions: filterSpec.extensions
    });

    if (!selectedPath) {
      return { saved: false, cancelled: true, path: null, via: 'tauri' };
    }

    const bytes = await normalizeExportBytes(data);
    await invoke('desktop_write_file', bytes, {
      headers: {
        'x-file-path': encodeURIComponent(String(selectedPath))
      }
    });

    return {
      saved: true,
      cancelled: false,
      path: String(selectedPath),
      via: 'tauri'
    };
  }

  fallbackDownloadFn(data, safeFilename, { mimeType, revokeDelayMs });
  return {
    saved: true,
    cancelled: false,
    path: null,
    via: 'browser'
  };
}

export function sanitizeHttpBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp = parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (!isHttps && !isLocalHttp) return '';
    const cleanPath = parsed.pathname.replace(/\/index\.html$/i, '').replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

export function resolvePublicAppBaseUrl({
  envBridgeUrl = '',
  currentOrigin = '',
  currentPathname = '',
  authDomain = '',
  projectId = ''
} = {}) {
  const explicit = sanitizeHttpBaseUrl(envBridgeUrl);
  if (explicit) return explicit;

  const cleanOrigin = typeof currentOrigin === 'string' ? currentOrigin.trim() : '';
  const cleanPath = typeof currentPathname === 'string' ? currentPathname.trim() : '';
  if (cleanOrigin) {
    const fromCurrent = sanitizeHttpBaseUrl(`${cleanOrigin}${cleanPath && cleanPath !== '/' ? cleanPath : ''}`);
    if (fromCurrent) return fromCurrent;
  }

  const cleanProjectId = typeof projectId === 'string' ? projectId.trim() : '';
  if (cleanProjectId && cleanProjectId !== 'remixed-project-id') {
    const fromProject = sanitizeHttpBaseUrl(`https://${cleanProjectId}.web.app`);
    if (fromProject) return fromProject;
  }

  const cleanAuthDomain = typeof authDomain === 'string' ? authDomain.trim() : '';
  if (cleanAuthDomain) {
    const fromAuthDomain = sanitizeHttpBaseUrl(`https://${cleanAuthDomain}`);
    if (fromAuthDomain) return fromAuthDomain;
  }

  return '';
}

export function isValidLoopbackPort(port) {
  const num = Number(port);
  return Number.isInteger(num) && num >= MIN_LOOPBACK_PORT && num <= MAX_LOOPBACK_PORT;
}

export function isValidOAuthState(stateValue) {
  return typeof stateValue === 'string' && OAUTH_STATE_REGEX.test(stateValue);
}

export function generateOAuthState() {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isDesktopAuthBridgeRequest(search = typeof window !== 'undefined' ? window.location.search : '') {
  if (typeof search !== 'string' || !search) return false;
  return new URLSearchParams(search).get('desktop_auth') === '1';
}

export function parseDesktopAuthBridgeParams(search = typeof window !== 'undefined' ? window.location.search : '') {
  const params = new URLSearchParams(typeof search === 'string' ? search : '');
  if (params.get('desktop_auth') !== '1') {
    return { isBridge: false, valid: false };
  }

  const rawPort = params.get('port');
  const port = rawPort ? Number(rawPort) : NaN;
  if (!isValidLoopbackPort(port)) {
    return {
      isBridge: true,
      valid: false,
      error: 'Porta di ritorno dell’app desktop non valida.'
    };
  }

  const stateValue = (params.get('state') || '').trim();
  if (!isValidOAuthState(stateValue)) {
    return {
      isBridge: true,
      valid: false,
      error: 'Parametro di sicurezza della sessione non valido o scaduto.'
    };
  }

  const rawMode = (params.get('mode') || 'signin').trim().toLowerCase();
  if (rawMode !== 'signin' && rawMode !== 'contacts') {
    return {
      isBridge: true,
      valid: false,
      error: 'Modalità di autenticazione richiesta non supportata.'
    };
  }

  const rawHint = (params.get('login_hint') || '').trim().slice(0, 320);

  return {
    isBridge: true,
    valid: true,
    port,
    state: stateValue,
    mode: rawMode,
    loginHint: rawHint
  };
}

export function buildLoopbackCallbackUrls(port) {
  const safePort = Number(port);
  if (!Number.isInteger(safePort) || safePort < MIN_LOOPBACK_PORT || safePort > MAX_LOOPBACK_PORT) {
    return [];
  }
  return [
    `http://127.0.0.1:${safePort}/callback`,
    `http://localhost:${safePort}/callback`
  ];
}

export function buildDesktopAuthPayload({
  state,
  mode = 'signin',
  idToken = '',
  accessToken = '',
  email = '',
  cancelled = false,
  error = '',
  errorMessage = ''
} = {}) {
  return {
    state: String(state || ''),
    mode: mode === 'contacts' ? 'contacts' : 'signin',
    idToken: typeof idToken === 'string' ? idToken : '',
    accessToken: typeof accessToken === 'string' ? accessToken : '',
    email: typeof email === 'string' ? email : '',
    cancelled: Boolean(cancelled),
    error: typeof error === 'string' ? error : '',
    errorMessage: typeof errorMessage === 'string' ? errorMessage : ''
  };
}

export function buildDesktopAuthBridgeUrl({
  baseUrl,
  port,
  state,
  mode = 'signin',
  loginHint = ''
} = {}) {
  const cleanBase = sanitizeHttpBaseUrl(baseUrl);
  if (!cleanBase) {
    const err = new Error('URL pubblico per l’accesso desktop non configurato.');
    err.code = 'auth/desktop-bridge-unconfigured';
    throw err;
  }
  if (!isValidLoopbackPort(port)) {
    throw new Error('Porta loopback OAuth non valida');
  }
  if (!isValidOAuthState(state)) {
    throw new Error('Parametro state OAuth non valido');
  }
  const safeMode = mode === 'contacts' ? 'contacts' : 'signin';
  const url = new URL(cleanBase);
  url.searchParams.set('desktop_auth', '1');
  url.searchParams.set('mode', safeMode);
  url.searchParams.set('port', String(port));
  url.searchParams.set('state', state);
  if (typeof loginHint === 'string' && loginHint.trim()) {
    url.searchParams.set('login_hint', loginHint.trim().slice(0, 320));
  }
  return url.toString();
}

export async function openExternalUrl(
  url,
  {
    runtimeWin = typeof window !== 'undefined' ? window : null,
    tauriInvokeFn = null
  } = {}
) {
  const safeUrl = String(url || '').trim();
  if (!/^https?:\/\//i.test(safeUrl)) {
    throw new Error('URL esterno non valido');
  }
  const invoke = typeof tauriInvokeFn === 'function' ? tauriInvokeFn : getTauriInvoke(runtimeWin);
  if (invoke) {
    await invoke('desktop_open_external_url', { url: safeUrl });
    return;
  }
  if (runtimeWin?.location?.assign) {
    runtimeWin.location.assign(safeUrl);
  }
}

export async function runDesktopGoogleOAuth({
  bridgeBaseUrl,
  mode = 'signin',
  loginHint = '',
  timeoutMs = DEFAULT_OAUTH_TIMEOUT_MS,
  runtimeWin = typeof window !== 'undefined' ? window : null,
  tauriInvokeFn = null,
  openUrlFn = null
} = {}) {
  const invoke = typeof tauriInvokeFn === 'function' ? tauriInvokeFn : getTauriInvoke(runtimeWin);
  if (!invoke) {
    const err = new Error('Bridge OAuth desktop non disponibile');
    err.code = 'auth/operation-not-supported-in-this-environment';
    throw err;
  }

  const state = generateOAuthState();
  const startResult = await invoke('desktop_oauth_start', { state });
  const port = typeof startResult === 'number' ? startResult : Number(startResult?.port);
  if (!isValidLoopbackPort(port)) {
    throw new Error('Porta loopback desktop non valida');
  }

  let authUrl;
  try {
    authUrl = buildDesktopAuthBridgeUrl({
      baseUrl: bridgeBaseUrl,
      port,
      state,
      mode,
      loginHint
    });
  } catch (err) {
    await invoke('desktop_oauth_cancel', { state }).catch(() => {});
    throw err;
  }

  const openFn = typeof openUrlFn === 'function'
    ? openUrlFn
    : (targetUrl) => openExternalUrl(targetUrl, { runtimeWin, tauriInvokeFn: invoke });

  try {
    await openFn(authUrl);
  } catch (err) {
    await invoke('desktop_oauth_cancel', { state }).catch(() => {});
    throw err;
  }

  const payload = await invoke('desktop_oauth_wait', {
    state,
    timeoutMs: Math.max(15000, Number(timeoutMs) || DEFAULT_OAUTH_TIMEOUT_MS)
  });

  if (!payload || typeof payload !== 'object') {
    const err = new Error('Risposta OAuth desktop non valida');
    err.code = 'auth/desktop-oauth-failed';
    throw err;
  }

  if (payload.cancelled) {
    const err = new Error('Autorizzazione Google annullata.');
    err.code = 'auth/popup-closed-by-user';
    throw err;
  }

  if (payload.error) {
    const err = new Error(payload.errorMessage || 'Autorizzazione Google non riuscita');
    err.code = typeof payload.error === 'string' && payload.error.startsWith('auth/')
      ? payload.error
      : 'auth/desktop-oauth-failed';
    throw err;
  }

  return {
    idToken: typeof payload.idToken === 'string' ? payload.idToken : '',
    accessToken: typeof payload.accessToken === 'string' ? payload.accessToken : '',
    email: typeof payload.email === 'string' ? payload.email : '',
    mode: payload.mode === 'contacts' ? 'contacts' : 'signin'
  };
}
