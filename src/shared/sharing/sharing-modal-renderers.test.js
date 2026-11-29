import test from 'node:test';
import assert from 'node:assert/strict';
import {
  safeHexColor,
  renderMiniAvatar,
  renderQuotaPill,
  renderSignedOutBody,
  renderProfileStrip,
  renderTabsBar,
  renderInboxTab,
  renderSentTab,
  renderFriendsAndSendSection,
  renderNotebookPickerForFriend,
  renderSharingModalShell
} from './sharing-modal-renderers.js';

test('safeHexColor validates 6-digit hex colors and falls back safely', () => {
  assert.equal(safeHexColor('#10b981'), '#10b981');
  assert.equal(safeHexColor('  #AABBCC '), '#AABBCC');
  assert.equal(safeHexColor('red; background:url(javascript:1)'), '#4f46e5');
  assert.equal(safeHexColor(null), '#4f46e5');
});

test('renderMiniAvatar accepts only https photoURL and falls back to escaped initials', () => {
  const withPhoto = renderMiniAvatar({ photoURL: 'https://example.com/a.png', displayName: 'Luca' }, 32);
  assert.match(withPhoto, /<img src="https:\/\/example\.com\/a\.png"/);

  const unsafePhoto = renderMiniAvatar({ photoURL: 'javascript:alert(1)', displayName: '<Bob>' }, 32);
  assert.doesNotMatch(unsafePhoto, /<img/);
  assert.match(unsafePhoto, /&lt;B/);
});

test('renderTabsBar hides in send mode and renders unread badges in normal mode', () => {
  assert.equal(renderTabsBar({ isSendMode: true, activeTab: 'send', inboxCount: 2, friendsCount: 1, outgoingCount: 0 }), '');

  const html = renderTabsBar({
    isSendMode: false,
    activeTab: 'inbox',
    inboxCount: 3,
    friendsCount: 2,
    outgoingCount: 0
  });
  assert.match(html, /data-tab="inbox"/);
  assert.match(html, />3<\/span>/);
  assert.match(html, /data-tab="friends"/);
  assert.match(html, /data-tab="sent"/);
});

test('renderInboxTab renders empty state, imported banner, and escaped transfer rows', () => {
  const emptyHtml = renderInboxTab({
    incomingTransfers: [],
    friends: [],
    lastImportedInfo: { id: 'nb_1', title: 'Appunti <Fisica>', senderName: 'Sara' },
    importStatusText: '',
    transferBusyId: null
  });
  assert.match(emptyHtml, /data-import-success-banner/);
  assert.match(emptyHtml, /Appunti &lt;Fisica&gt;/);
  assert.match(emptyHtml, /Nessun quaderno in arrivo/);

  const listHtml = renderInboxTab({
    incomingTransfers: [{
      id: 'tr_1',
      notebookTitle: 'Analisi 1',
      senderUid: 'u_2',
      senderName: 'Marco',
      senderHandle: 'marco99',
      coverColor: '#2563eb',
      pageCount: 4,
      byteSize: 2048,
      expiresAt: Date.now() + 3600_000
    }],
    friends: [],
    lastImportedInfo: null,
    importStatusText: '',
    transferBusyId: null
  });
  assert.match(listHtml, /data-action="add-sender-friend"/);
  assert.match(listHtml, /data-action="import-transfer"/);
  assert.match(listHtml, /Analisi 1/);
});

test('renderFriendsAndSendSection blocks send actions when outgoing quota is full', () => {
  const fullOutgoing = Array.from({ length: 10 }, (_, idx) => ({ id: `out_${idx}` }));
  const html = renderFriendsAndSendSection({
    isGoogle: true,
    friends: [{ uid: 'f1', displayName: 'Elena', handle: 'elena' }],
    outgoingTransfers: fullOutgoing,
    isSendMode: true,
    sendNotebooks: [{ id: 'nb1', title: 'Chimica' }],
    sendStatusText: '',
    searchLoading: false,
    searchError: '',
    searchResult: null,
    contactsLoading: false,
    contactsError: '',
    contactsMatches: null,
    contactsScannedTotal: 0,
    sendingToUid: null
  });
  assert.match(html, /10\/10 attivi/);
  assert.match(html, /data-action="open-sent-tab"/);
  assert.match(html, /data-action="send-to-friend" data-uid="f1" disabled/);
});

test('renderSignedOutBody, renderProfileStrip, renderSentTab, renderNotebookPickerForFriend and shell render cleanly', () => {
  assert.match(renderSignedOutBody(), /data-action="login-google"/);
  assert.match(renderQuotaPill(2), /2\/10 attivi/);
  assert.match(renderProfileStrip({ user: { displayName: 'Giulia' }, handle: 'giulia', editingHandle: false, notifsActive: true }), /Notifiche attive/);
  assert.match(renderSentTab({ outgoingTransfers: [], isSendMode: false, transferBusyId: null }), /Nessun invio in sospeso/);
  assert.match(renderNotebookPickerForFriend({
    friend: { uid: 'f1', displayName: 'Giulia' },
    notebooks: [{ id: 'nb_1', title: 'Storia', coverColor: '#059669', pageCount: 3 }],
    outgoingTransfers: [],
    sendStatusText: '',
    sendingToUid: null
  }), /data-action="send-picked-nb"/);
  assert.match(renderSharingModalShell({
    signedIn: true,
    isSendMode: false,
    sessionSyncError: 'Errore <rete>',
    profileStripHtml: '<div>strip</div>',
    tabsBarHtml: '<div>tabs</div>',
    bodyHtml: '<div>body</div>'
  }), /Errore &lt;rete&gt;/);
});
