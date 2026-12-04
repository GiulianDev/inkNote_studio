/**
 * @module shared/auth/firebase-config-helpers
 *
 * Helper puri (zero DOM/SDK) per configurazione Firebase (env vs applet config),
 * risoluzione sicura del database Firestore, verifica scope OAuth e formattazione
 * leggibile degli errori Firebase Auth e Firestore.
 */

export function hasOAuthScope(scopeString, requiredScope) {
  if (typeof scopeString !== 'string' || typeof requiredScope !== 'string') return false;
  const required = requiredScope.trim();
  if (!required) return false;
  const granted = scopeString.trim().split(/\s+/).filter(Boolean);
  return granted.includes(required);
}

export function formatAuthErrorMessage(err) {
  const code = typeof err?.code === 'string' ? err.code : '';
  const msg = typeof err?.message === 'string' ? err.message : '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Autorizzazione Google annullata.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Popup bloccato dal browser: consenti i popup per questo sito e riprova.';
  }
  if (code === 'auth/user-mismatch') {
    return 'Hai selezionato un account Google diverso da quello attivo. Usa lo stesso account e riprova.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'Dominio non autorizzato in Firebase Authentication.';
  }
  if (code === 'auth/api-key-not-valid' || code === 'auth/invalid-api-key' || msg.includes('API_KEY_INVALID')) {
    return 'Configurazione Firebase API Key non valida: verifica le variabili Firebase o firebase-applet-config.json.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Errore di rete durante l’accesso Google: verifica la connessione e riprova.';
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return 'Accesso Google non supportato in questo contesto browser.';
  }
  if (code === 'auth/desktop-bridge-unconfigured') {
    return 'URL web pubblico non configurato per completare l’accesso Google dall’app desktop.';
  }
  if (code === 'auth/desktop-oauth-timeout') {
    return 'Tempo scaduto per l’accesso Google nel browser. Riprova e conferma entro qualche minuto.';
  }
  if (code === 'auth/desktop-oauth-failed') {
    return 'Impossibile completare l’accesso Google dal browser di sistema.';
  }
  return '';
}

export function sanitizeFirebaseConfigValue(raw) {
  if (typeof raw !== 'string') return '';
  let val = raw.trim();
  // Rimuove eventuali punto e virgola finali e virgolette esterne copiate da snippet JS
  for (let i = 0; i < 3; i++) {
    const prev = val;
    val = val.replace(/;+$/g, '').trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1).trim();
    }
    if (val === prev) break;
  }
  return val;
}

export function sanitizeFirebaseConfigObject(rawConfig) {
  const src = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  return {
    apiKey: sanitizeFirebaseConfigValue(src.apiKey),
    authDomain: sanitizeFirebaseConfigValue(src.authDomain),
    projectId: sanitizeFirebaseConfigValue(src.projectId),
    storageBucket: sanitizeFirebaseConfigValue(src.storageBucket),
    messagingSenderId: sanitizeFirebaseConfigValue(src.messagingSenderId),
    appId: sanitizeFirebaseConfigValue(src.appId),
    firestoreDatabaseId: sanitizeFirebaseConfigValue(src.firestoreDatabaseId)
  };
}

export function selectActiveFirebaseConfig({
  envConfig = null,
  appletConfig = null
} = {}) {
  const cleanEnv = sanitizeFirebaseConfigObject(envConfig);
  const cleanApplet = sanitizeFirebaseConfigObject(appletConfig);

  const hasEnvConfig = Boolean(cleanEnv.apiKey && cleanEnv.projectId && cleanEnv.appId);
  const hasAppletConfig = Boolean(
    cleanApplet.apiKey &&
    cleanApplet.projectId &&
    cleanApplet.appId &&
    cleanApplet.projectId !== 'remixed-project-id'
  );

  // Usa sempre VITE_FIREBASE_* (sanitizzate) se configurate in tutti gli ambienti
  // (preview AI Studio, localhost/.env.local, build/deploy esterni), con fallback su firebase-applet-config.json.
  if (hasEnvConfig) {
    return { config: cleanEnv, source: 'env' };
  }
  if (hasAppletConfig) {
    return { config: cleanApplet, source: 'applet' };
  }
  return { config: null, source: 'none' };
}

const AI_STUDIO_NAMED_DB_REGEX = /^ai-studio-.*-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolveEffectiveFirestoreDatabaseId({
  projectId = '',
  firestoreDatabaseId = '',
  fromEnv = false
} = {}) {
  const rawProjectId = typeof projectId === 'string' ? projectId.trim() : '';
  const rawDbId = typeof firestoreDatabaseId === 'string' ? firestoreDatabaseId.trim() : '';

  if (!rawDbId || rawDbId === '(default)') {
    return { databaseId: '', fallbackReason: '', ignoredDatabaseId: '' };
  }

  if (
    fromEnv &&
    rawProjectId &&
    !rawProjectId.startsWith('gen-lang-client-') &&
    AI_STUDIO_NAMED_DB_REGEX.test(rawDbId)
  ) {
    return {
      databaseId: '',
      fallbackReason: 'ai_studio_db_on_external_project',
      ignoredDatabaseId: rawDbId
    };
  }

  return { databaseId: rawDbId, fallbackReason: '', ignoredDatabaseId: '' };
}

export function formatFirestoreErrorMessage(
  err,
  { projectId = '', databaseId = '', fallback = 'Operazione non riuscita' } = {}
) {
  const raw = typeof err?.message === 'string' ? err.message.trim() : '';
  let text = raw;
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.error === 'string') text = parsed.error.trim();
    } catch {
      // ignore malformed JSON
    }
  }

  const lower = text.toLowerCase();
  const dbLabel = databaseId || '(default)';
  const ctxSuffix = projectId ? ` (${projectId} · db: ${dbLabel})` : '';

  if (
    lower.includes('missing or insufficient permissions') ||
    lower.includes('permission_denied') ||
    lower.includes('permission denied')
  ) {
    return `Permessi Firestore mancanti${ctxSuffix}: pubblica firestore.rules su questo progetto Firebase.`;
  }

  if (lower.includes('client is offline') || lower.includes('unavailable')) {
    return `Impossibile raggiungere Firestore${ctxSuffix}: verifica la connessione internet oppure controlla che il database esista su Firebase (es. VITE_FIREBASE_DATABASE_ID).`;
  }

  if (lower.includes('not_found') || (lower.includes('database') && lower.includes('not found'))) {
    return `Database Firestore non trovato${ctxSuffix}: verifica che Firestore sia stato creato sul progetto.`;
  }

  return text || fallback;
}
