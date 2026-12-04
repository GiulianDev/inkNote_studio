import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasOAuthScope,
  formatAuthErrorMessage,
  sanitizeFirebaseConfigValue,
  sanitizeFirebaseConfigObject,
  selectActiveFirebaseConfig,
  resolveEffectiveFirestoreDatabaseId,
  formatFirestoreErrorMessage
} from './firebase-config-helpers.js';

test('formatAuthErrorMessage converts Firebase Auth popup/account codes cleanly', () => {
  assert.match(formatAuthErrorMessage({ code: 'auth/popup-closed-by-user' }), /annullata/);
  assert.match(formatAuthErrorMessage({ code: 'auth/user-mismatch' }), /account Google diverso/);
  assert.match(formatAuthErrorMessage({ code: 'auth/popup-blocked' }), /Popup bloccato/);
  assert.equal(formatAuthErrorMessage(new Error('Generic error')), '');
  assert.match(formatAuthErrorMessage({ code: 'auth/api-key-not-valid' }), /API Key non valida/);
  assert.match(formatAuthErrorMessage(new Error('API_KEY_INVALID')), /API Key non valida/);
  assert.match(formatAuthErrorMessage({ code: 'auth/desktop-oauth-timeout' }), /Tempo scaduto/);
  assert.match(formatAuthErrorMessage({ code: 'auth/desktop-bridge-unconfigured' }), /URL web pubblico/);
});

test('sanitizeFirebaseConfigValue strips accidental quotes, semicolons, and whitespace', () => {
  assert.equal(sanitizeFirebaseConfigValue('  "AIzaSyD50_Vg5TP4NeUOtBhn7pKNB8UyD0iSLjQ"; '), 'AIzaSyD50_Vg5TP4NeUOtBhn7pKNB8UyD0iSLjQ');
  assert.equal(sanitizeFirebaseConfigValue("'inknote-studio.firebaseapp.com';"), 'inknote-studio.firebaseapp.com');
  assert.equal(sanitizeFirebaseConfigValue(null), '');
});

test('selectActiveFirebaseConfig prioritizes sanitized envConfig across all environments and falls back to appletConfig', () => {
  const envConfig = {
    apiKey: '"AIzaSyEnvKey";',
    authDomain: 'inknote-studio.firebaseapp.com',
    projectId: 'inknote-studio',
    appId: '1:111:web:222'
  };
  const appletConfig = {
    apiKey: 'AIzaSyAppletKey',
    authDomain: 'gen-lang-client-123.firebaseapp.com',
    projectId: 'gen-lang-client-123',
    appId: '1:333:web:444',
    firestoreDatabaseId: 'ai-studio-db-uuid'
  };

  const envChoice = selectActiveFirebaseConfig({ envConfig, appletConfig });
  assert.equal(envChoice.source, 'env');
  assert.equal(envChoice.config.projectId, 'inknote-studio');
  assert.equal(envChoice.config.apiKey, 'AIzaSyEnvKey');

  const sanitizedObj = sanitizeFirebaseConfigObject(envConfig);
  assert.equal(sanitizedObj.apiKey, 'AIzaSyEnvKey');

  const fallbackChoice = selectActiveFirebaseConfig({ envConfig: {}, appletConfig });
  assert.equal(fallbackChoice.source, 'applet');
  assert.equal(fallbackChoice.config.projectId, 'gen-lang-client-123');
  assert.equal(fallbackChoice.config.apiKey, 'AIzaSyAppletKey');

  const remixedFallback = selectActiveFirebaseConfig({
    envConfig: {},
    appletConfig: { ...appletConfig, projectId: 'remixed-project-id' }
  });
  assert.equal(remixedFallback.source, 'none');
  assert.equal(remixedFallback.config, null);
});

test('hasOAuthScope matches exact space-delimited OAuth scopes', () => {
  const scope = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/contacts.readonly';
  assert.equal(hasOAuthScope(scope, 'https://www.googleapis.com/auth/contacts.readonly'), true);
  assert.equal(hasOAuthScope('openid email profile', 'https://www.googleapis.com/auth/contacts.readonly'), false);
  assert.equal(hasOAuthScope('https://www.googleapis.com/auth/contacts.other.readonly', 'https://www.googleapis.com/auth/contacts.readonly'), false);
});

test('resolveEffectiveFirestoreDatabaseId ignores stale AI Studio database IDs on external Firebase projects', () => {
  assert.deepEqual(
    resolveEffectiveFirestoreDatabaseId({
      projectId: 'inknote-studio',
      firestoreDatabaseId: 'ai-studio-inknotestudio-b9100514-7e7b-4f5a-85a2-cdcee0ecdf9d',
      fromEnv: true
    }),
    {
      databaseId: '',
      fallbackReason: 'ai_studio_db_on_external_project',
      ignoredDatabaseId: 'ai-studio-inknotestudio-b9100514-7e7b-4f5a-85a2-cdcee0ecdf9d'
    }
  );

  assert.deepEqual(
    resolveEffectiveFirestoreDatabaseId({
      projectId: 'gen-lang-client-0718684743',
      firestoreDatabaseId: 'ai-studio-inknotestudio-83f34a4f-65ab-497b-8e16-0549a5f4cf3b',
      fromEnv: false
    }),
    {
      databaseId: 'ai-studio-inknotestudio-83f34a4f-65ab-497b-8e16-0549a5f4cf3b',
      fallbackReason: '',
      ignoredDatabaseId: ''
    }
  );

  assert.deepEqual(
    resolveEffectiveFirestoreDatabaseId({
      projectId: 'inknote-studio',
      firestoreDatabaseId: 'custom-prod-db',
      fromEnv: true
    }),
    {
      databaseId: 'custom-prod-db',
      fallbackReason: '',
      ignoredDatabaseId: ''
    }
  );

  assert.deepEqual(
    resolveEffectiveFirestoreDatabaseId({
      projectId: 'inknote-studio',
      firestoreDatabaseId: '(default)',
      fromEnv: true
    }),
    {
      databaseId: '',
      fallbackReason: '',
      ignoredDatabaseId: ''
    }
  );
});

test('formatFirestoreErrorMessage parses JSON FirestoreErrorInfo and explains offline/permission/not-found errors', () => {
  const offlineJsonErr = new Error(JSON.stringify({
    error: 'Failed to get document because the client is offline.',
    operationType: 'get',
    path: 'users/u1'
  }));
  const offlineMsg = formatFirestoreErrorMessage(offlineJsonErr, {
    projectId: 'inknote-studio',
    databaseId: '(default)'
  });
  assert.match(offlineMsg, /Impossibile raggiungere Firestore.*inknote-studio.*\(default\)/);
  assert.match(offlineMsg, /VITE_FIREBASE_DATABASE_ID/);

  const permErr = new Error('Missing or insufficient permissions.');
  assert.match(
    formatFirestoreErrorMessage(permErr, { projectId: 'inknote-studio', databaseId: '(default)' }),
    /Permessi Firestore mancanti.*inknote-studio/
  );

  const notFoundErr = new Error('Database not_found on project');
  assert.match(
    formatFirestoreErrorMessage(notFoundErr, { projectId: 'inknote-studio', databaseId: 'bad-db' }),
    /Database Firestore non trovato.*bad-db/
  );
});
