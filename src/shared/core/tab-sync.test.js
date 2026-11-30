import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTabOwnerUid,
  shouldAcceptTabEventForOwner,
  createTabSyncController
} from './tab-sync.js';

test('normalizeTabOwnerUid trims strings and converts empty/non-strings to null', () => {
  assert.equal(normalizeTabOwnerUid(' user_1 '), 'user_1');
  assert.equal(normalizeTabOwnerUid('   '), null);
  assert.equal(normalizeTabOwnerUid(null), null);
  assert.equal(normalizeTabOwnerUid(undefined), null);
});

test('shouldAcceptTabEventForOwner filters events strictly by ownerUid or affectedOwnerUids', () => {
  // Same logged-in owner
  assert.equal(shouldAcceptTabEventForOwner({ ownerUid: 'u1' }, 'u1'), true);
  // Different owner
  assert.equal(shouldAcceptTabEventForOwner({ ownerUid: 'u2' }, 'u1'), false);
  // Guest vs logged-in
  assert.equal(shouldAcceptTabEventForOwner({ ownerUid: null }, 'u1'), false);
  assert.equal(shouldAcceptTabEventForOwner({ ownerUid: 'u1' }, null), false);
  // Both guest
  assert.equal(shouldAcceptTabEventForOwner({ ownerUid: null }, null), true);
  // Claim-guest affects both null (guest) and new owner uid
  assert.equal(
    shouldAcceptTabEventForOwner({ source: 'claim-guest', affectedOwnerUids: [null, 'u1'] }, null),
    true
  );
  assert.equal(
    shouldAcceptTabEventForOwner({ source: 'claim-guest', affectedOwnerUids: [null, 'u1'] }, 'u1'),
    true
  );
  assert.equal(
    shouldAcceptTabEventForOwner({ source: 'claim-guest', affectedOwnerUids: [null, 'u1'] }, 'u2'),
    false
  );
  // Legacy / missing ownerUid is rejected
  assert.equal(shouldAcceptTabEventForOwner({ source: 'unknown' }, 'u1'), false);
  assert.equal(shouldAcceptTabEventForOwner(null, 'u1'), false);
});

test('createTabSyncController stamps ownerUid from getOwnerUid and delivers to other tabs', () => {
  const bus = [];
  const createChannel = () => {
    const ch = {
      onmessage: null,
      postMessage(data) {
        for (const peer of bus) {
          if (peer !== ch && typeof peer.onmessage === 'function') {
            peer.onmessage({ data });
          }
        }
      },
      close() {}
    };
    bus.push(ch);
    return ch;
  };

  let tabAOwner = 'user_A';
  const receivedB = [];
  const ctrlA = createTabSyncController({
    channelFactory: createChannel,
    tabId: 'tab-a',
    getOwnerUid: () => tabAOwner
  });
  const ctrlB = createTabSyncController({
    channelFactory: createChannel,
    tabId: 'tab-b',
    getOwnerUid: () => 'user_B'
  });

  ctrlB.onTabEvent('library:mutated', (payload) => receivedB.push(payload));
  ctrlA.broadcast('library:mutated', { source: 'create-notebook', notebookId: 'nb_1' });

  assert.equal(receivedB.length, 1);
  assert.equal(receivedB[0].ownerUid, 'user_A');
  assert.equal(shouldAcceptTabEventForOwner(receivedB[0], 'user_B'), false);
  assert.equal(shouldAcceptTabEventForOwner(receivedB[0], 'user_A'), true);

  tabAOwner = null;
  ctrlA.broadcast('notebook:deleted', { notebookIds: ['nb_2'], affectedOwnerUids: [null, 'user_B'] });
  ctrlA.destroy();
  ctrlB.destroy();
});
