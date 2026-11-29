import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeEmail,
  isValidEmailFormat,
  normalizeHandle,
  isValidHandle,
  buildSafeDisplayName,
  suggestHandleFromUser,
  sanitizePhotoUrl,
  hashNormalizedEmail
} from './user-profile-helpers.js';

test('user-profile-helpers validate handles, displayNames, emails, and photo URLs', async () => {
  assert.equal(normalizeEmail('  Test@Example.COM '), 'test@example.com');
  assert.equal(isValidEmailFormat('test@example.com'), true);
  assert.equal(isValidEmailFormat('bad-email'), false);

  assert.equal(normalizeHandle(' @Nome_Utente! '), 'nome_utente');
  assert.equal(isValidHandle('nome_utente_1'), true);
  assert.equal(isValidHandle('ab'), false);

  assert.equal(buildSafeDisplayName({ displayName: '  Mario Rossi  ' }), 'Mario Rossi');
  assert.equal(buildSafeDisplayName({ email: 'anna@example.com' }), 'anna');
  assert.equal(buildSafeDisplayName({}), 'Utente InkNote');

  const suggested = suggestHandleFromUser({
    uid: 'user_xyz123',
    email: 'Elena.Bianchi@example.com'
  });
  assert.equal(isValidHandle(suggested), true);

  assert.equal(sanitizePhotoUrl('https://cdn.example.com/p.png'), 'https://cdn.example.com/p.png');
  assert.equal(sanitizePhotoUrl('http://cdn.example.com/p.png'), '');

  const hash1 = await hashNormalizedEmail('MARIO@example.com');
  const hash2 = await hashNormalizedEmail(' mario@example.com ');
  assert.equal(hash1.length, 64);
  assert.equal(hash1, hash2);
  assert.equal(await hashNormalizedEmail('invalid'), '');
});
