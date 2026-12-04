/**
 * @module features/sharing/sharing-notifications
 *
 * Gestione notifiche browser (`Notification`), preferenza locale,
 * aggiornamento badge unread in libreria/editor e copia link invito.
 */

import { showToast } from '../ui-components/toast.js';
import { syncUserMenuSharing } from '../ui-components/user-menu.js';
import { getPublicAppBaseUrl } from '../auth/firebase.js';

const NOTIF_PREF_KEY = 'inknote_browser_notifications';

export function isBrowserNotifSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function areBrowserNotifsActive() {
  if (!isBrowserNotifSupported()) return false;
  return Notification.permission === 'granted' && localStorage.getItem(NOTIF_PREF_KEY) === '1';
}

export async function toggleBrowserNotifications({ onChanged } = {}) {
  if (!isBrowserNotifSupported()) {
    showToast('Notifiche browser non supportate su questo dispositivo', 'ℹ️');
    return false;
  }

  if (Notification.permission === 'denied') {
    showToast('Notifiche bloccate nelle impostazioni del browser', '⚠️');
    return false;
  }

  if (areBrowserNotifsActive()) {
    localStorage.setItem(NOTIF_PREF_KEY, '0');
    showToast('Notifiche browser disattivate', '🔕');
    onChanged?.();
    return false;
  }

  const perm = Notification.permission === 'granted'
    ? 'granted'
    : await Notification.requestPermission();

  if (perm === 'granted') {
    localStorage.setItem(NOTIF_PREF_KEY, '1');
    showToast('Notifiche browser attive!', '🔔');
  } else {
    localStorage.setItem(NOTIF_PREF_KEY, '0');
    showToast('Permesso notifiche non concesso', 'ℹ️');
  }
  onChanged?.();
  return perm === 'granted';
}

export function fireIncomingNotifications(newTransfers, { onOpenInbox } = {}) {
  if (!Array.isArray(newTransfers) || newTransfers.length === 0) return;

  const first = newTransfers[0];
  const msg = newTransfers.length === 1
    ? `${first.senderName} ti ha inviato "${first.notebookTitle}"`
    : `${newTransfers.length} nuovi quaderni ricevuti`;

  showToast(msg, '📥');

  if (areBrowserNotifsActive()) {
    try {
      const notif = new Notification('Nuovo quaderno ricevuto — InkNote', {
        body: msg,
        tag: `inknote-transfer-${first.id}`
      });
      notif.onclick = () => {
        try { window.focus(); } catch {}
        onOpenInbox?.();
        notif.close();
      };
    } catch (err) {
      console.warn('[sharing] browser notification failed:', err);
    }
  }
}

export function syncSharingBadgesUI({ count = 0, handle = '' } = {}) {
  const targets = [
    { badgeId: 'authInboxBadge', btnId: 'authBtn' },
    { badgeId: 'editorAuthInboxBadge', btnId: 'editorAuthBtn' }
  ];

  for (const t of targets) {
    const badge = document.getElementById(t.badgeId);
    const btn = document.getElementById(t.btnId);

    if (badge) {
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.classList.toggle('hidden', count === 0);
      badge.classList.toggle('flex', count > 0);
    }
    if (btn) {
      btn.classList.toggle('is-has-unread', count > 0);
      if (count > 0) {
        btn.title = `Profilo (${count} quadern${count === 1 ? 'o' : 'i'} in attesa)`;
      } else if (btn.title.includes('in attesa')) {
        btn.title = 'Profilo';
      }
    }
  }

  syncUserMenuSharing({
    unreadCount: count,
    handle
  });
}

export async function copyInviteLinkForHandle(handle) {
  if (!handle) {
    showToast('Accedi prima per generare il tuo link invito', 'ℹ️');
    return;
  }
  const baseUrl = getPublicAppBaseUrl() || `${window.location.origin}${window.location.pathname}`;
  const url = `${baseUrl.replace(/\/+$/, '')}/?addFriend=${encodeURIComponent(handle)}`;
  try {
    await navigator.clipboard.writeText(url);
    showToast('Link invito copiato negli appunti!', '🔗');
  } catch {
    showToast(`Codice amico: @${handle}`, '🔗');
  }
}
