/**
 * @module shared/auth/user-profile
 *
 * Gestione profilo Firestore dell'utente autenticato (`users/{uid}`) e
 * indici privacy-safe nella directory (`directory_handles`, `directory_emails`).
 * Condiviso da Cloud Sync e Condivisione P2P senza accoppiamenti tra i due.
 */

import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp
} from 'firebase/firestore';
import {
  auth,
  db,
  OperationType,
  handleFirestoreError,
  isFirestoreReady
} from './firebase.js';
import {
  normalizeHandle,
  isValidHandle,
  suggestHandleFromUser,
  sanitizePhotoUrl,
  hashNormalizedEmail,
  buildSafeDisplayName
} from './user-profile-helpers.js';

function _requireReady() {
  if (!isFirestoreReady() || !auth?.currentUser || auth.currentUser.isAnonymous) {
    throw new Error('Accedi con un account verificato per aggiornare il profilo');
  }
  return auth.currentUser;
}

export async function getMyProfile(uid = auth?.currentUser?.uid) {
  if (!isFirestoreReady() || !uid) return null;
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    return snap.exists() ? snap.data() : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

async function _claimUniqueHandle(uid, baseCandidate) {
  let candidate = normalizeHandle(baseCandidate);
  if (!isValidHandle(candidate)) candidate = suggestHandleFromUser({ uid });

  for (let attempt = 0; attempt < 6; attempt++) {
    const checkHandle = attempt === 0
      ? candidate
      : `${candidate.slice(0, 19)}_${Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, '0')}`;
    const path = `directory_handles/${checkHandle}`;
    try {
      const snap = await getDoc(doc(db, 'directory_handles', checkHandle));
      if (!snap.exists() || snap.data()?.uid === uid) {
        return checkHandle;
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
  }
  return `u_${uid.slice(0, 10).toLowerCase().replace(/[^a-z0-9]/g, 'x')}_${Date.now().toString(36).slice(-4)}`;
}

async function _syncDirectoryEntries({ uid, handle, displayName, photoURL, email }) {
  const handlePath = `directory_handles/${handle}`;
  try {
    await setDoc(doc(db, 'directory_handles', handle), {
      uid,
      handle,
      displayName,
      photoURL,
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, handlePath);
  }

  const emailHash = email ? await hashNormalizedEmail(email) : '';
  if (emailHash) {
    const emailPath = `directory_emails/${emailHash}`;
    try {
      await setDoc(doc(db, 'directory_emails', emailHash), {
        uid,
        handle,
        displayName,
        photoURL,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, emailPath);
    }
  }
}

export async function ensureUserProfile(user = auth?.currentUser) {
  if (!isFirestoreReady() || !user?.uid) return null;
  if (!user.emailVerified) return null;

  const userPath = `users/${user.uid}`;
  const displayName = buildSafeDisplayName(user);
  const photoURL = sanitizePhotoUrl(user.photoURL || '');

  let existing = null;
  try {
    const snap = await getDoc(doc(db, 'users', user.uid));
    existing = snap.exists() ? snap.data() : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  const handle = existing?.handle && isValidHandle(existing.handle)
    ? existing.handle
    : await _claimUniqueHandle(user.uid, suggestHandleFromUser(user));

  if (!existing) {
    try {
      await setDoc(doc(db, 'users', user.uid), {
        uid: user.uid,
        displayName,
        photoURL,
        handle,
        discoverable: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, userPath);
    }
  } else if (existing.displayName !== displayName || existing.photoURL !== photoURL) {
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        displayName,
        photoURL,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, userPath);
    }
  }

  await _syncDirectoryEntries({
    uid: user.uid,
    handle,
    displayName,
    photoURL,
    email: user.email || ''
  });

  return {
    uid: user.uid,
    displayName,
    photoURL,
    handle,
    discoverable: existing ? !!existing.discoverable : true
  };
}

export async function updateUserHandle(rawHandle) {
  const user = _requireReady();
  const nextHandle = normalizeHandle(rawHandle);
  if (!isValidHandle(nextHandle)) {
    throw new Error('Lo username deve avere 3-24 caratteri (lettere minuscole, numeri o _)');
  }

  const profile = await ensureUserProfile(user);
  const prevHandle = profile?.handle || '';
  if (prevHandle === nextHandle) return profile;

  const newHandlePath = `directory_handles/${nextHandle}`;
  let existingHandleDoc = null;
  try {
    const snap = await getDoc(doc(db, 'directory_handles', nextHandle));
    existingHandleDoc = snap.exists() ? snap.data() : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, newHandlePath);
  }

  if (existingHandleDoc && existingHandleDoc.uid !== user.uid) {
    throw new Error(`@${nextHandle} è già occupato da un altro utente`);
  }

  const displayName = buildSafeDisplayName(user);
  const photoURL = sanitizePhotoUrl(user.photoURL || '');

  try {
    await setDoc(doc(db, 'directory_handles', nextHandle), {
      uid: user.uid,
      handle: nextHandle,
      displayName,
      photoURL,
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, newHandlePath);
  }

  const userPath = `users/${user.uid}`;
  try {
    await updateDoc(doc(db, 'users', user.uid), {
      handle: nextHandle,
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, userPath);
  }

  const emailHash = user.email ? await hashNormalizedEmail(user.email) : '';
  if (emailHash) {
    const emailPath = `directory_emails/${emailHash}`;
    try {
      await setDoc(doc(db, 'directory_emails', emailHash), {
        uid: user.uid,
        handle: nextHandle,
        displayName,
        photoURL,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, emailPath);
    }
  }

  if (prevHandle && prevHandle !== nextHandle) {
    try {
      await deleteDoc(doc(db, 'directory_handles', prevHandle));
    } catch (err) {
      console.warn('[auth] cleanup old handle failed:', err);
    }
  }

  return {
    ...profile,
    handle: nextHandle,
    displayName,
    photoURL
  };
}
