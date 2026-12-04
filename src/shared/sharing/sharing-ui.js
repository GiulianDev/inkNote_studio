/**
 * @module features/sharing/sharing-ui
 *
 * Orchestrazione sessione real-time & modale Condivisione P2P:
 *   - Sottoscrizione amici e trasferimenti in arrivo (initSharingSession)
 *   - Invio quaderni e gestione errori Auth/Firestore
 *   - Stato e binding eventi della modale #sharingModal
 */

import { emit } from '../core/events.js';
import { showToast } from '../ui-components/toast.js';
import { showConfirmDialog } from '../ui-components/confirm-dialog.js';
import { authState } from '../core/state.js';
import { loadAllNotebooksFromDB } from '../persistence/db.js';
import {
  isFirestoreReady,
  isGoogleLinkedUser,
  signInWithGoogle,
  consumePendingContactsAccessToken,
  getActiveFirebaseProjectId,
  getActiveFirebaseDatabaseId
} from '../auth/firebase.js';
import { ensureUserProfile, updateUserHandle } from '../auth/user-profile.js';
import {
  findUserByEmailOrHandle,
  findFriendsFromGoogleContacts,
  addFriend,
  removeFriend,
  subscribeFriends,
  sendNotebookToFriend,
  subscribeIncomingTransfers,
  listAndCleanupOutgoingTransfers,
  importIncomingTransfer,
  declineIncomingTransfer,
  deleteTransferWithChunks
} from './sharing-cloud.js';
import {
  parseInviteHandleFromUrl,
  MAX_OUTGOING_TRANSFERS,
  checkOutgoingTransferQuota
} from './sharing-helpers.js';
import {
  formatAuthErrorMessage,
  formatFirestoreErrorMessage
} from '../auth/firebase-config-helpers.js';
import { closeAllFloatingMenus } from '../ui-components/floating-menu.js';
import { openModalOverlay } from '../ui-components/modal.js';
import {
  areBrowserNotifsActive,
  toggleBrowserNotifications,
  fireIncomingNotifications,
  syncSharingBadgesUI,
  copyInviteLinkForHandle
} from './sharing-notifications.js';
import {
  renderSignedOutBody,
  renderProfileStrip,
  renderTabsBar,
  renderInboxTab,
  renderSentTab,
  renderFriendsAndSendSection,
  renderNotebookPickerForFriend,
  renderSharingModalShell
} from './sharing-modal-renderers.js';

const PENDING_INVITE_KEY = 'inknote_pending_invite_handle';

let _profile = null;
let _friends = [];
let _incomingTransfers = [];
let _outgoingTransfers = [];
let _unsubFriends = null;
let _unsubInbox = null;
let _sessionUid = null;
let _sessionSyncError = '';
let _activeModalState = null;

function _formatSharingError(err, fallback = 'Operazione non riuscita') {
  const authFormatted = formatAuthErrorMessage(err);
  if (authFormatted) return authFormatted;
  return formatFirestoreErrorMessage(err, {
    projectId: getActiveFirebaseProjectId(),
    databaseId: getActiveFirebaseDatabaseId(),
    fallback
  });
}

function _syncBadges() {
  syncSharingBadgesUI({
    count: _incomingTransfers.length,
    handle: _profile?.handle || ''
  });
}

function _refreshActiveModal() {
  if (_activeModalState && typeof _activeModalState.render === 'function') {
    _activeModalState.render();
  }
}

export function getUnreadTransfersCount() {
  return _incomingTransfers.length;
}

export function getCurrentSharingProfile() {
  return _profile;
}

export async function copyMyInviteLink() {
  return copyInviteLinkForHandle(_profile?.handle || '');
}

export async function handleGoogleAuthError(err) {
  const code = err?.code || '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return;
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    const projectId = getActiveFirebaseProjectId() || 'Firebase';
    console.warn(`[auth] Dominio non autorizzato su ${projectId}:`, host);
    const shouldCopy = await showConfirmDialog({
      title: 'Dominio non autorizzato in Firebase Auth',
      message: `Aggiungi "${host}" nella Firebase Console di "${projectId}" (Authentication → Settings → Authorized domains) per abilitare l'accesso da questo URL.`,
      confirmText: 'Copia dominio',
      cancelText: 'Chiudi'
    });
    if (shouldCopy && host) {
      try {
        await navigator.clipboard.writeText(host);
        showToast('Dominio copiato negli appunti!', '📋');
      } catch {
        showToast(host, 'ℹ️', 4500);
      }
    }
    return;
  }
  if (code === 'auth/popup-blocked') {
    console.warn('[auth] popup blocked by browser');
    showToast('Popup di accesso bloccato dal browser: consenti i popup e riprova', '⚠️', 4000);
    return;
  }
  console.warn('[auth] Google sign-in error:', code || err);
  const formatted = formatAuthErrorMessage(err);
  showToast(formatted || 'Accesso Google non riuscito', '❌', formatted ? 5000 : 3500);
}

function _teardownSharingListeners() {
  if (_unsubFriends) { try { _unsubFriends(); } catch {} _unsubFriends = null; }
  if (_unsubInbox) { try { _unsubInbox(); } catch {} _unsubInbox = null; }
}

async function _consumeInviteHandleIfAny() {
  const fromUrl = parseInviteHandleFromUrl(window.location.search);
  if (fromUrl) {
    sessionStorage.setItem(PENDING_INVITE_KEY, fromUrl);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('addFriend');
      url.searchParams.delete('friend');
      window.history.replaceState(window.history.state, '', url.toString());
    } catch {}
  }

  const pendingHandle = sessionStorage.getItem(PENDING_INVITE_KEY) || '';
  if (!pendingHandle || !authState.user || !isFirestoreReady()) return;

  sessionStorage.removeItem(PENDING_INVITE_KEY);
  if (_profile?.handle && pendingHandle === _profile.handle) return;

  try {
    const found = await findUserByEmailOrHandle(`@${pendingHandle}`);
    if (!found) {
      showToast(`Utente @${pendingHandle} non trovato`, 'ℹ️');
      return;
    }
    const already = _friends.some(f => f.uid === found.uid);
    if (already) {
      showToast(`${found.displayName} è già nei tuoi amici`, '👋');
      return;
    }
    const ok = await showConfirmDialog({
      title: `Aggiungere ${found.displayName} agli amici?`,
      message: `Codice amico: @${found.handle}. Potrete inviarvi quaderni direttamente dentro InkNote Studio.`,
      confirmText: 'Aggiungi amico',
      cancelText: 'Ignora'
    });
    if (ok) {
      await addFriend(found, 'manual');
      showToast(`${found.displayName} aggiunto agli amici!`, '🤝');
    }
  } catch (err) {
    console.warn('[sharing] invite consume failed:', err);
  }
}

export async function initSharingSession(user) {
  const accountUser = user && !user.isAnonymous ? user : null;
  const nextUid = accountUser?.uid || null;
  if (_sessionUid === nextUid && (nextUid === null || _unsubInbox)) {
    return;
  }

  const prevSessionUid = _sessionUid;
  _teardownSharingListeners();
  _sessionUid = nextUid;
  _sessionSyncError = '';
  _profile = null;
  _friends = [];
  _incomingTransfers = [];
  _outgoingTransfers = [];
  _syncBadges();

  if (prevSessionUid !== nextUid && _activeModalState?.close) {
    _activeModalState.close();
  }

  if (!accountUser || !isFirestoreReady()) {
    const fromUrl = parseInviteHandleFromUrl(window.location.search);
    if (fromUrl) {
      sessionStorage.setItem(PENDING_INVITE_KEY, fromUrl);
    }
    _refreshActiveModal();
    return;
  }

  try {
    _profile = await ensureUserProfile(user);
    _syncBadges();
  } catch (err) {
    console.error('[sharing] ensureUserProfile failed:', err);
    _sessionSyncError = _formatSharingError(err, 'Connessione a Firestore non riuscita');
  }

  _unsubFriends = subscribeFriends(user.uid, (friendsList) => {
    _friends = friendsList;
    _refreshActiveModal();
  });

  _unsubInbox = subscribeIncomingTransfers(user.uid, {
    onUpdate: (items) => {
      _incomingTransfers = items;
      _syncBadges();
      _refreshActiveModal();
    },
    onNewIncoming: (newItems) => {
      fireIncomingNotifications(newItems, {
        onOpenInbox: () => openSharingModal({ initialTab: 'inbox' })
      });
    }
  });

  try {
    _outgoingTransfers = await listAndCleanupOutgoingTransfers(user.uid);
  } catch (err) {
    console.warn('[sharing] cleanup outgoing failed:', err);
  }

  await _consumeInviteHandleIfAny();

  const redirectContactsToken = consumePendingContactsAccessToken();
  if (redirectContactsToken) {
    openSharingModal({ initialTab: 'friends', autoScanContacts: true });
  }

  _refreshActiveModal();
}

export async function openSharingModal({
  initialTab = 'inbox',
  sendNotebooks = null,
  autoScanContacts = false
} = {}) {
  closeAllFloatingMenus();
  if (_activeModalState?.close) {
    _activeModalState.close();
  }

  const isSendMode = Array.isArray(sendNotebooks) && sendNotebooks.length > 0;
  let activeTab = isSendMode ? 'send' : initialTab;
  let searchLoading = false;
  let searchResult = null;
  let searchError = '';
  let contactsLoading = false;
  let contactsMatches = null;
  let contactsScannedTotal = 0;
  let contactsError = '';
  let transferBusyId = null;
  let importStatusText = '';
  let lastImportedInfo = null;
  let sendingToUid = null;
  let sendStatusText = '';
  let editingHandle = false;
  let localNotebooksCache = null;
  let sendModeManageSent = false;
  let pickedFriendForSend = null;

  if (authState.user && isFirestoreReady()) {
    listAndCleanupOutgoingTransfers(authState.user.uid)
      .then((list) => {
        _outgoingTransfers = list;
        _refreshActiveModal();
      })
      .catch(() => {});
  }

  const overlay = document.createElement('div');
  overlay.id = 'sharingModal';
  overlay.className = 'fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4 library-modal';

  let modalCtrl = null;
  const cleanup = () => {
    if (_activeModalState?.overlay !== overlay) return;
    _activeModalState = null;
    modalCtrl?.close('programmatic');
  };

  const sendNotebooksToRecipient = async (notebooksList, recipient) => {
    if (!recipient || !Array.isArray(notebooksList) || notebooksList.length === 0) return;
    sendingToUid = recipient.uid;
    sendStatusText = 'Verifica slot di invio...';
    render();
    try {
      _outgoingTransfers = await listAndCleanupOutgoingTransfers(authState.user.uid);
      const quota = checkOutgoingTransferQuota(_outgoingTransfers, notebooksList.length, MAX_OUTGOING_TRANSFERS);
      if (!quota.allowed) {
        throw new Error(
          quota.remaining === 0
            ? `Limite raggiunto: hai già ${quota.currentCount}/${quota.limit} quaderni in attesa. Annulla un invio in "Inviati" o attendi che vengano scaricati.`
            : `Puoi inviare ancora solo ${quota.remaining} quadern${quota.remaining === 1 ? 'o' : 'i'} (${quota.currentCount}/${quota.limit} slot attivi).`
        );
      }

      for (let i = 0; i < notebooksList.length; i++) {
        const nb = notebooksList[i];
        await sendNotebookToFriend({
          notebookId: nb.id,
          friend: recipient,
          senderProfile: _profile,
          onProgress: ({ label }) => {
            sendStatusText = label || `Invio ${i + 1}/${notebooksList.length}...`;
            render();
          }
        });
      }
      _outgoingTransfers = await listAndCleanupOutgoingTransfers(authState.user.uid);
      showToast(
        notebooksList.length === 1
          ? `Quaderno inviato a ${recipient.displayName}!`
          : `${notebooksList.length} quaderni inviati a ${recipient.displayName}!`,
        '📤'
      );
      cleanup();
    } catch (err) {
      console.error('[sharing] send failed:', err);
      showToast(_formatSharingError(err, 'Invio fallito'), '❌', 3800);
      sendingToUid = null;
      sendStatusText = '';
      render();
    }
  };

  const render = () => {
    const signedIn = Boolean(authState.user && isFirestoreReady());
    let bodyHtml = '';
    if (!signedIn) {
      bodyHtml = renderSignedOutBody();
    } else if (pickedFriendForSend) {
      bodyHtml = renderNotebookPickerForFriend({
        friend: pickedFriendForSend,
        notebooks: localNotebooksCache,
        outgoingTransfers: _outgoingTransfers,
        sendStatusText,
        sendingToUid
      });
    } else if (sendModeManageSent || (!isSendMode && activeTab === 'sent')) {
      bodyHtml = renderSentTab({
        outgoingTransfers: _outgoingTransfers,
        isSendMode,
        transferBusyId
      });
    } else if (isSendMode || activeTab === 'friends') {
      bodyHtml = renderFriendsAndSendSection({
        isGoogle: isGoogleLinkedUser(authState.user),
        friends: _friends,
        outgoingTransfers: _outgoingTransfers,
        isSendMode,
        sendNotebooks,
        sendStatusText,
        searchLoading,
        searchError,
        searchResult,
        contactsLoading,
        contactsError,
        contactsMatches,
        contactsScannedTotal,
        sendingToUid
      });
    } else {
      bodyHtml = renderInboxTab({
        incomingTransfers: _incomingTransfers,
        friends: _friends,
        lastImportedInfo,
        importStatusText,
        transferBusyId
      });
    }

    const profileStripHtml = signedIn
      ? renderProfileStrip({
          user: authState.user,
          handle: _profile?.handle || '',
          editingHandle,
          notifsActive: areBrowserNotifsActive()
        })
      : '';

    const tabsBarHtml = signedIn
      ? renderTabsBar({
          isSendMode,
          activeTab,
          inboxCount: _incomingTransfers.length,
          friendsCount: _friends.length,
          outgoingCount: _outgoingTransfers.length
        })
      : '';

    overlay.innerHTML = renderSharingModalShell({
      signedIn,
      isSendMode,
      sessionSyncError: _sessionSyncError,
      profileStripHtml,
      tabsBarHtml,
      bodyHtml
    });

    bindEvents();
  };

  const bindEvents = () => {
    overlay.querySelector('[data-modal-cancel]')?.addEventListener('click', cleanup);

    overlay.querySelector('[data-action="login-google"]')?.addEventListener('click', async () => {
      try {
        await signInWithGoogle();
      } catch (err) {
        await handleGoogleAuthError(err);
      }
    });

    overlay.querySelectorAll('[data-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        pickedFriendForSend = null;
        render();
      });
    });

    overlay.querySelector('[data-action="copy-invite"]')?.addEventListener('click', () => {
      void copyMyInviteLink();
    });

    overlay.querySelector('[data-action="toggle-browser-notifs"]')?.addEventListener('click', () => {
      void toggleBrowserNotifications({ onChanged: _refreshActiveModal });
    });

    overlay.querySelector('[data-action="start-edit-handle"]')?.addEventListener('click', () => {
      editingHandle = true;
      render();
      overlay.querySelector('#sharingEditHandleInput')?.focus();
    });

    overlay.querySelector('[data-action="cancel-handle"]')?.addEventListener('click', () => {
      editingHandle = false;
      render();
    });

    overlay.querySelector('[data-form="edit-handle"]')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = overlay.querySelector('#sharingEditHandleInput');
      try {
        _profile = await updateUserHandle(input?.value || '');
        editingHandle = false;
        _syncBadges();
        showToast(`Username aggiornato a @${_profile.handle}`, '✅');
        render();
      } catch (err) {
        showToast(_formatSharingError(err, 'Impossibile aggiornare username'), '⚠️');
      }
    });

    overlay.querySelector('[data-form="lookup-friend"]')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = overlay.querySelector('#sharingFriendSearchInput')?.value || '';
      searchLoading = true;
      searchError = '';
      searchResult = null;
      render();
      try {
        const res = await findUserByEmailOrHandle(q);
        if (!res) searchError = 'Nessun utente InkNote trovato con questa email o @username.';
        else searchResult = res;
      } catch (err) {
        searchError = _formatSharingError(err, 'Ricerca fallita');
      } finally {
        searchLoading = false;
        render();
      }
    });

    overlay.querySelector('[data-action="add-searched-friend"]')?.addEventListener('click', async () => {
      if (!searchResult) return;
      try {
        await addFriend(searchResult, 'manual');
        showToast(`${searchResult.displayName} aggiunto agli amici!`, '🤝');
      } catch (err) {
        showToast(_formatSharingError(err, 'Errore aggiunta amico'), '❌');
      }
    });

    overlay.querySelector('[data-action="send-to-searched"]')?.addEventListener('click', async () => {
      if (!searchResult || !isSendMode) return;
      await sendNotebooksToRecipient(sendNotebooks, searchResult);
    });

    overlay.querySelector('[data-action="scan-google-contacts"]')?.addEventListener('click', async () => {
      contactsLoading = true;
      contactsError = '';
      contactsMatches = null;
      render();
      try {
        const res = await findFriendsFromGoogleContacts();
        if (res.redirected) return;
        contactsMatches = res.matches;
        contactsScannedTotal = res.totalContactsWithEmail;
      } catch (err) {
        contactsError = _formatSharingError(err, 'Impossibile leggere i contatti Google');
      } finally {
        contactsLoading = false;
        render();
      }
    });

    overlay.querySelector('[data-action="add-all-contacts"]')?.addEventListener('click', async () => {
      if (!Array.isArray(contactsMatches)) return;
      const existing = new Set(_friends.map(f => f.uid));
      const toAdd = contactsMatches.filter(m => !existing.has(m.uid));
      for (const m of toAdd) {
        await addFriend(m, 'contacts');
      }
      if (toAdd.length > 0) {
        showToast(`Aggiunti ${toAdd.length} amici dai Contatti`, '🤝');
      }
    });

    overlay.querySelectorAll('[data-action="add-contact-friend"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const match = contactsMatches?.find(m => m.uid === btn.dataset.uid);
        if (!match) return;
        await addFriend(match, 'contacts');
        showToast(`${match.displayName} aggiunto!`, '🤝');
      });
    });

    overlay.querySelectorAll('[data-action="remove-friend"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        await removeFriend(btn.dataset.uid);
        showToast('Amico rimosso', 'ℹ️');
      });
    });

    overlay.querySelectorAll('[data-action="send-to-friend"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const friend = _friends.find(f => f.uid === btn.dataset.uid);
        if (friend && isSendMode) {
          await sendNotebooksToRecipient(sendNotebooks, friend);
        }
      });
    });

    overlay.querySelectorAll('[data-action="pick-nb-for-friend"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const friend = _friends.find(f => f.uid === btn.dataset.uid);
        if (!friend) return;
        localNotebooksCache = await loadAllNotebooksFromDB();
        pickedFriendForSend = friend;
        render();
      });
    });

    overlay.querySelector('[data-action="back-to-friends"]')?.addEventListener('click', () => {
      pickedFriendForSend = null;
      sendStatusText = '';
      render();
    });

    overlay.querySelector('[data-action="open-sent-tab"]')?.addEventListener('click', () => {
      sendModeManageSent = true;
      render();
    });

    overlay.querySelector('[data-action="back-to-send"]')?.addEventListener('click', () => {
      sendModeManageSent = false;
      render();
    });

    overlay.querySelectorAll('[data-action="send-picked-nb"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const nb = localNotebooksCache?.find(n => n.id === btn.dataset.nbId);
        const friend = _friends.find(f => f.uid === btn.dataset.uid);
        if (nb && friend) {
          await sendNotebooksToRecipient([nb], friend);
        }
      });
    });

    overlay.querySelector('[data-action="dismiss-import-banner"]')?.addEventListener('click', () => {
      lastImportedInfo = null;
      render();
    });

    overlay.querySelector('[data-action="open-imported-nb"]')?.addEventListener('click', (e) => {
      const nbId = e.currentTarget.dataset.nbId;
      cleanup();
      if (nbId) emit('library:open-notebook', nbId);
    });

    overlay.querySelectorAll('[data-action="import-transfer"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const t = _incomingTransfers.find(item => item.id === btn.dataset.transferId);
        if (!t) return;
        transferBusyId = t.id;
        importStatusText = `Importazione di "${t.notebookTitle}" in corso...`;
        lastImportedInfo = null;
        render();
        try {
          const importedList = await importIncomingTransfer(t, ({ label }) => {
            if (label) {
              importStatusText = label;
              render();
            }
          });
          const importedNb = importedList?.[0] || null;
          const importedTitle = importedNb?.title || t.notebookTitle || 'Quaderno';
          lastImportedInfo = {
            id: importedNb?.id || null,
            title: importedTitle,
            senderName: t.senderName || ''
          };
          emit('library:refresh');
          showToast(`"${importedTitle}" importato con successo!`, '✅', 3800);
        } catch (err) {
          console.error('[sharing] import failed:', err);
          showToast(_formatSharingError(err, 'Importazione fallita'), '❌', 3500);
        } finally {
          transferBusyId = null;
          importStatusText = '';
          render();
        }
      });
    });

    overlay.querySelectorAll('[data-action="decline-transfer"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.transferId;
        if (!id) return;
        transferBusyId = id;
        render();
        try {
          await declineIncomingTransfer(id);
          showToast('Quaderno rifiutato ed eliminato', '🗑️');
        } catch {
          showToast('Errore eliminazione', '❌');
        } finally {
          transferBusyId = null;
          render();
        }
      });
    });

    overlay.querySelectorAll('[data-action="add-sender-friend"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const t = _incomingTransfers.find(item => item.id === btn.dataset.transferId);
        if (!t) return;
        await addFriend({
          uid: t.senderUid,
          displayName: t.senderName,
          handle: t.senderHandle || '',
          photoURL: t.senderPhoto || ''
        }, 'received');
        showToast(`${t.senderName} aggiunto agli amici!`, '🤝');
      });
    });

    overlay.querySelectorAll('[data-action="cancel-outgoing"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.transferId;
        if (!id) return;
        transferBusyId = id;
        render();
        try {
          await deleteTransferWithChunks(id);
          _outgoingTransfers = _outgoingTransfers.filter(t => t.id !== id);
          showToast('Invio annullato', '🗑️');
        } catch {
          showToast('Errore annullamento', '❌');
        } finally {
          transferBusyId = null;
          render();
        }
      });
    });
  };

  _activeModalState = { overlay, render, close: cleanup };
  render();
  modalCtrl = openModalOverlay(overlay, {
    id: 'sharingModal',
    ariaLabel: isSendMode ? 'Invia quaderno' : 'Ricevuti e Amici',
    onClose: () => {
      if (_activeModalState?.overlay === overlay) {
        _activeModalState = null;
      }
    }
  });
  if (autoScanContacts && authState.user && isFirestoreReady() && isGoogleLinkedUser(authState.user)) {
    overlay.querySelector('[data-action="scan-google-contacts"]')?.click();
  }
}
