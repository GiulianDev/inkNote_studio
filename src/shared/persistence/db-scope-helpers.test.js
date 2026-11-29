import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeOwnerUid,
  getRecordOwnerUid,
  belongsToOwner,
  filterRecordsByOwner,
  resolveStampedOwnerUid,
  summarizeGuestLibraryRecords,
  computeGuestClaimSignature,
  shouldPromptGuestClaim,
  resolveCollisionSafeId,
  getDismissedGuestClaimSignature,
  setDismissedGuestClaimSignature
} from './db-scope-helpers.js';

test('normalizeOwnerUid, getRecordOwnerUid, belongsToOwner and filterRecordsByOwner isolate owners cleanly', () => {
  assert.equal(normalizeOwnerUid(null), null);
  assert.equal(normalizeOwnerUid(undefined), null);
  assert.equal(normalizeOwnerUid('   '), null);
  assert.equal(normalizeOwnerUid(' uid_a '), 'uid_a');

  const records = [
    { id: 'nb_legacy' },
    { id: 'nb_guest', ownerUid: null },
    { id: 'nb_a1', ownerUid: 'uid_a' },
    { id: 'nb_b1', ownerUid: 'uid_b' }
  ];

  assert.equal(getRecordOwnerUid(records[0]), null);
  assert.equal(belongsToOwner(records[0], null), true);
  assert.equal(belongsToOwner(records[2], 'uid_a'), true);
  assert.equal(belongsToOwner(records[2], null), false);

  assert.deepEqual(
    filterRecordsByOwner(records, null).map(r => r.id),
    ['nb_legacy', 'nb_guest']
  );
  assert.deepEqual(
    filterRecordsByOwner(records, 'uid_a').map(r => r.id),
    ['nb_a1']
  );
  assert.deepEqual(
    filterRecordsByOwner(records, 'uid_b').map(r => r.id),
    ['nb_b1']
  );
  assert.deepEqual(
    filterRecordsByOwner(records, 'uid_c').map(r => r.id),
    []
  );
});

test('resolveStampedOwnerUid preserves existing ownerUid, ignores incomingRecord.ownerUid, and uses explicitOwnerUid or activeOwnerUid on creation', () => {
  assert.equal(
    resolveStampedOwnerUid({
      existingRecord: { id: 'nb_1', ownerUid: 'uid_a' },
      incomingRecord: { id: 'nb_1', ownerUid: 'uid_b' },
      explicitOwnerUid: 'uid_b',
      activeOwnerUid: 'uid_b'
    }),
    'uid_a'
  );

  assert.equal(
    resolveStampedOwnerUid({
      existingRecord: { id: 'nb_legacy' },
      incomingRecord: { id: 'nb_legacy' },
      activeOwnerUid: 'uid_a'
    }),
    null
  );

  assert.equal(
    resolveStampedOwnerUid({
      existingRecord: null,
      incomingRecord: { id: 'nb_new' },
      activeOwnerUid: 'uid_a'
    }),
    'uid_a'
  );

  // Untrusted ownerUid on imported/incoming payloads must never override active/explicit owner
  assert.equal(
    resolveStampedOwnerUid({
      existingRecord: null,
      incomingRecord: { id: 'nb_imported_sender', ownerUid: 'uid_sender' },
      activeOwnerUid: 'uid_recipient'
    }),
    'uid_recipient'
  );

  assert.equal(
    resolveStampedOwnerUid({
      existingRecord: null,
      incomingRecord: { id: 'nb_imported_null', ownerUid: null },
      explicitOwnerUid: 'uid_recipient',
      activeOwnerUid: null
    }),
    'uid_recipient'
  );
});

test('summarizeGuestLibraryRecords, computeGuestClaimSignature and shouldPromptGuestClaim handle login guest prompt flow', () => {
  const notebooks = [
    { id: 'nb_g1', ownerUid: null },
    { id: 'nb_g2' },
    { id: 'nb_a1', ownerUid: 'uid_a' }
  ];
  const folders = [
    { id: 'fl_g1', ownerUid: null },
    { id: 'fl_b1', ownerUid: 'uid_b' }
  ];

  const summary = summarizeGuestLibraryRecords({ notebooks, folders });
  assert.equal(summary.notebooksCount, 2);
  assert.equal(summary.foldersCount, 1);
  assert.equal(summary.hasGuestItems, true);

  const sig1 = computeGuestClaimSignature({ notebooks, folders });
  assert.equal(sig1, 'nb:nb_g1,nb_g2|fld:fl_g1');

  // Reordering does not alter signature
  const sigReordered = computeGuestClaimSignature({
    notebooks: [notebooks[1], notebooks[2], notebooks[0]],
    folders: [folders[1], folders[0]]
  });
  assert.equal(sigReordered, sig1);

  assert.equal(shouldPromptGuestClaim({
    uid: null,
    guestSummary: summary,
    signature: sig1,
    dismissedSignature: ''
  }), false);

  assert.equal(shouldPromptGuestClaim({
    uid: 'uid_a',
    guestSummary: summary,
    signature: sig1,
    dismissedSignature: ''
  }), true);

  assert.equal(shouldPromptGuestClaim({
    uid: 'uid_a',
    guestSummary: summary,
    signature: sig1,
    dismissedSignature: sig1
  }), false);

  // Adding a new guest notebook later changes signature -> re-prompts on login
  const sigNewGuest = computeGuestClaimSignature({
    notebooks: [...notebooks, { id: 'nb_g3', ownerUid: null }],
    folders
  });
  assert.notEqual(sigNewGuest, sig1);
  assert.equal(shouldPromptGuestClaim({
    uid: 'uid_a',
    guestSummary: summary,
    signature: sigNewGuest,
    dismissedSignature: sig1
  }), true);
});

test('resolveCollisionSafeId avoids overwriting IDs owned by another user', () => {
  const used = new Set(['nb_shared', 'fld_1']);
  assert.equal(resolveCollisionSafeId('nb_free', used, 'nb_'), 'nb_free');
  const remapped = resolveCollisionSafeId('nb_shared', used, 'nb_');
  assert.notEqual(remapped, 'nb_shared');
  assert.ok(remapped.startsWith('nb_'));
});

test('getDismissedGuestClaimSignature and setDismissedGuestClaimSignature persist per uid', () => {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };

  assert.equal(getDismissedGuestClaimSignature('uid_a', storage), '');
  setDismissedGuestClaimSignature('uid_a', 'nb:nb_1|fld:', storage);
  assert.equal(getDismissedGuestClaimSignature('uid_a', storage), 'nb:nb_1|fld:');
  assert.equal(getDismissedGuestClaimSignature('uid_b', storage), '');

  setDismissedGuestClaimSignature('uid_a', '', storage);
  assert.equal(getDismissedGuestClaimSignature('uid_a', storage), '');
});
