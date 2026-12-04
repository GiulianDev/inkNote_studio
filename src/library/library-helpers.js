// ============================================================
// LIBRERIA — HELPER PURI (Gerarchia cartelle, filtri, ordinamento, nomi)
// Nessuna dipendenza dal DOM per consentire test unitari rapidi.
// ============================================================

import {
  getFolderPath,
  getDescendantFolderIds,
  buildFolderAncestorPath,
  collectFoldersForExport
} from '../shared/core/folder-tree.js';

export {
  getFolderPath,
  getDescendantFolderIds,
  buildFolderAncestorPath,
  collectFoldersForExport
};

/**
 * Calcola per ogni cartella il numero di sottocartelle e quaderni diretti.
 */
export function computeFolderCounts(folders, notebooks, folderMap) {
  const counts = new Map();
  for (const f of folders) {
    counts.set(f.id, { subfolders: 0, notebooks: 0 });
  }
  for (const f of folders) {
    if (f.parentId && folderMap.has(f.parentId)) {
      counts.get(f.parentId).subfolders++;
    }
  }
  for (const nb of notebooks) {
    if (nb.folderId && folderMap.has(nb.folderId)) {
      counts.get(nb.folderId).notebooks++;
    }
  }
  return counts;
}

/**
 * Costruisce una mappa degli elementi (quaderni e sottoraccolte) contenuti in ogni cartella
 * per la generazione dell'anteprima visiva sulle cover.
 */
export function buildFolderPreviewMap(folders, notebooks, folderMap) {
  const map = new Map();
  for (const f of folders) {
    map.set(f.id, { notebooks: [], subfolders: [] });
  }
  for (const nb of notebooks) {
    if (nb.folderId && folderMap.has(nb.folderId)) {
      map.get(nb.folderId).notebooks.push(nb);
    }
  }
  for (const f of folders) {
    if (f.parentId && folderMap.has(f.parentId)) {
      map.get(f.parentId).subfolders.push(f);
    }
  }
  return map;
}

/**
 * Formatta il contatore sintetico di una raccolta (es. "1 raccolta · 2 quaderni" o "Vuota").
 */
export function formatFolderCountLabel(stat) {
  const { subfolders = 0, notebooks = 0 } = stat || {};
  const parts = [];
  if (subfolders > 0) parts.push(`${subfolders} raccolt${subfolders === 1 ? 'a' : 'e'}`);
  if (notebooks > 0) parts.push(`${notebooks} quadern${notebooks === 1 ? 'o' : 'i'}`);
  return parts.length > 0 ? parts.join(' · ') : 'Vuota';
}

/**
 * Formatta la riga di metadati compatta per un quaderno (es. "3 pag. · 28 nov 26").
 */
export function formatNotebookCardMeta({ pageCount = 1, formattedDate = '' } = {}) {
  const safeCount = Math.max(1, Number.isFinite(Number(pageCount)) ? Math.floor(Number(pageCount)) : 1);
  const countLabel = `${safeCount} pag.`;
  const datePart = String(formattedDate || '').trim();
  return datePart && datePart !== '—' ? `${countLabel} · ${datePart}` : countLabel;
}

/**
 * Normalizza e confronta i metadati modificabili di un quaderno (titolo e colore copertina).
 */
export function normalizeNotebookMetadataUpdate(input = {}, current = {}) {
  const currentTitle = String(current?.title || 'Quaderno').trim() || 'Quaderno';
  const rawColor = String(current?.coverColor || '#4f46e5').trim();
  const currentColor = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toLowerCase() : '#4f46e5';

  const trimmedTitle = String(input?.title ?? '').trim().slice(0, 160);
  const nextTitle = trimmedTitle || currentTitle;

  const candidateColor = String(input?.coverColor ?? '').trim();
  const nextColor = /^#[0-9a-fA-F]{6}$/.test(candidateColor)
    ? candidateColor.toLowerCase()
    : currentColor;

  return {
    title: nextTitle,
    coverColor: nextColor,
    changed: nextTitle !== currentTitle || nextColor !== currentColor
  };
}

export function compareNotebooks(a, b, sortBy, sortDir) {
  const dir = sortDir === 'asc' ? 1 : -1;
  let cmp = 0;

  if (sortBy === 'title') {
    cmp = (a.title || '').localeCompare(b.title || '', 'it', { sensitivity: 'base' });
  } else if (sortBy === 'createdAt') {
    cmp = new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
  } else if (sortBy === 'pageCount') {
    cmp = (a.pageCount || 1) - (b.pageCount || 1);
  } else {
    cmp = new Date(a.lastEditAt || a.updatedAt || 0).getTime() -
          new Date(b.lastEditAt || b.updatedAt || 0).getTime();
  }

  if (cmp !== 0) return cmp * dir;
  return (a.title || '').localeCompare(b.title || '', 'it', { sensitivity: 'base' });
}

export function compareFolders(a, b, sortBy, sortDir, folderCounts) {
  const dir = sortDir === 'asc' ? 1 : -1;
  let cmp = 0;

  if (sortBy === 'createdAt') {
    cmp = new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
  } else if (sortBy === 'updatedAt') {
    cmp = new Date(a.updatedAt || a.createdAt || 0).getTime() -
          new Date(b.updatedAt || b.createdAt || 0).getTime();
  } else if (sortBy === 'pageCount') {
    const ca = folderCounts.get(a.id) || { subfolders: 0, notebooks: 0 };
    const cb = folderCounts.get(b.id) || { subfolders: 0, notebooks: 0 };
    cmp = (ca.notebooks + ca.subfolders) - (cb.notebooks + cb.subfolders);
  } else {
    cmp = (a.name || '').localeCompare(b.name || '', 'it', { sensitivity: 'base' });
  }

  if (cmp !== 0) return cmp * dir;
  return (a.name || '').localeCompare(b.name || '', 'it', { sensitivity: 'base' });
}

/**
 * Filtra cartelle e quaderni visibili nella vista corrente (ricerca, preferiti o cartella).
 */
export function filterLibraryItems({
  folders,
  notebooks,
  folderMap,
  currentFolderId = null,
  query = '',
  onlyFavorites = false
}) {
  const queryLower = query.trim().toLowerCase();
  const isSearching = queryLower.length > 0;

  if (isSearching) {
    return {
      visibleFolders: folders.filter(f =>
        !onlyFavorites && (f.name || '').toLowerCase().includes(queryLower)
      ),
      visibleNotebooks: notebooks.filter(nb => {
        if (onlyFavorites && !nb.isFavorite) return false;
        return (nb.title || '').toLowerCase().includes(queryLower);
      })
    };
  }

  if (onlyFavorites && currentFolderId === null) {
    return {
      visibleFolders: [],
      visibleNotebooks: notebooks.filter(nb => !!nb.isFavorite)
    };
  }

  return {
    visibleFolders: folders.filter(f => {
      const pid = (f.parentId && folderMap.has(f.parentId)) ? f.parentId : null;
      return pid === currentFolderId;
    }),
    visibleNotebooks: notebooks.filter(nb => {
      if (onlyFavorites && !nb.isFavorite) return false;
      const fid = (nb.folderId && folderMap.has(nb.folderId)) ? nb.folderId : null;
      return fid === currentFolderId;
    })
  };
}

export function deepClone(val) {
  if (typeof structuredClone === 'function') {
    return structuredClone(val);
  }
  if (val === null || typeof val !== 'object') return val;
  if (ArrayBuffer.isView(val)) {
    return new val.constructor(val);
  }
  if (Array.isArray(val)) {
    return val.map(deepClone);
  }
  const copy = {};
  for (const k of Object.keys(val)) {
    copy[k] = deepClone(val[k]);
  }
  return copy;
}

/**
 * Genera un titolo univoco incrementale (es. "Note (2)", "Note (3)") per i duplicati.
 */
export function generateDuplicateTitle(rawTitle, existingTitles) {
  const trimmed = (rawTitle || 'Senza titolo').trim() || 'Senza titolo';
  const match = trimmed.match(/^(.*?)\s*\(([2-9]\d*)\)$/);

  let baseTitle = trimmed;
  let nextNum = 2;
  if (match && match[1].trim()) {
    baseTitle = match[1].trim();
    nextNum = parseInt(match[2], 10) + 1;
  }

  let candidate = `${baseTitle} (${nextNum})`;
  while (existingTitles.has(candidate.toLowerCase())) {
    nextNum++;
    candidate = `${baseTitle} (${nextNum})`;
  }
  return candidate;
}

/**
 * Formatta il percorso di una cartella come "Padre / Figlia" o "Libreria".
 */
export function formatFolderPathLabel(folderId, folderMap) {
  if (!folderId || !folderMap.has(folderId)) return 'Libreria';
  const path = getFolderPath(folderId, folderMap);
  return path.map(f => f.name).join(' / ') || 'Libreria';
}

/**
 * Raccoglie gli ID di tutti i quaderni selezionati direttamente o contenuti
 * ricorsivamente nelle raccolte selezionate (senza duplicati).
 */
export function collectNotebookIdsInSelection({
  selectedNotebookIds,
  selectedFolderIds,
  folders = [],
  notebooks = []
}) {
  const nbSet = new Set(selectedNotebookIds || []);
  const folderSet = new Set();

  for (const fid of (selectedFolderIds || [])) {
    for (const descId of getDescendantFolderIds(fid, folders)) {
      folderSet.add(descId);
    }
  }

  const out = [];
  const seen = new Set();

  for (const nb of notebooks) {
    if (!nb || !nb.id || seen.has(nb.id)) continue;
    if (nbSet.has(nb.id) || (nb.folderId && folderSet.has(nb.folderId))) {
      seen.add(nb.id);
      out.push(nb.id);
    }
  }

  for (const id of nbSet) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }

  return out;
}

/**
 * Calcola tutte le sottoraccolte e tutti i quaderni contenuti ricorsivamente in `folderIds`.
 */
export function collectSubtreeSummary({ folderIds = [], folders = [], notebooks = [] }) {
  const rootSet = new Set((folderIds || []).filter(Boolean));
  const allFolderIds = new Set();

  for (const fid of rootSet) {
    for (const descId of getDescendantFolderIds(fid, folders)) {
      allFolderIds.add(descId);
    }
  }

  const nestedFolderIds = [];
  for (const fid of allFolderIds) {
    if (!rootSet.has(fid)) nestedFolderIds.push(fid);
  }

  const nestedNotebooks = (notebooks || []).filter(
    nb => nb && nb.folderId && allFolderIds.has(nb.folderId)
  );

  return {
    allFolderIds,
    nestedFolderIds,
    subfolderCount: nestedFolderIds.length,
    nestedNotebooks
  };
}



/**
 * Calcola la visibilità della barra controlli/ricerca della libreria allo scroll.
 * Gestisce soglie direzionali, isteresi, protezione da feedback-loop durante
 * il cambio altezza e blocco visibile in ricerca/focus/D&D o con poco overflow.
 */
export function computeLibraryControlsVisibility({
  scrollTop = 0,
  prevScrollTop = 0,
  scrollHeight = 0,
  clientHeight = 0,
  controlsHeight = 0,
  currentlyHidden = false,
  forceVisible = false,
  accumulatedDelta = 0,
  nowMs = 0,
  ignoreScrollUntilMs = 0,
  hideScrollTop = 32,
  hideDelta = 24,
  showScrollTop = 10,
  showDelta = 18,
  minOverflowToHide = 48,
  transitionLockMs = 80
} = {}) {
  const safeScrollTop = Math.max(0, Number(scrollTop) || 0);
  const safePrevScrollTop = Math.max(0, Number(prevScrollTop) || 0);
  const safeScrollHeight = Math.max(0, Number(scrollHeight) || 0);
  const safeClientHeight = Math.max(0, Number(clientHeight) || 0);
  const safeControlsHeight = Math.max(0, Number(controlsHeight) || 0);
  const overflow = safeScrollHeight - safeClientHeight;

  if (forceVisible) {
    return {
      hidden: false,
      changed: currentlyHidden,
      accumulatedDelta: 0,
      prevScrollTop: safeScrollTop,
      ignoreScrollUntilMs: currentlyHidden ? nowMs + transitionLockMs : ignoreScrollUntilMs
    };
  }

  // Se non c'è contenuto scrollabile a sufficienza, mantieni/ripristina la barra visibile
  if (!currentlyHidden) {
    if (safeControlsHeight <= 0 || overflow < Math.max(minOverflowToHide, hideScrollTop + 12)) {
      return {
        hidden: false,
        changed: false,
        accumulatedDelta: 0,
        prevScrollTop: safeScrollTop,
        ignoreScrollUntilMs
      };
    }
  } else if (overflow <= 4) {
    return {
      hidden: false,
      changed: true,
      accumulatedDelta: 0,
      prevScrollTop: safeScrollTop,
      ignoreScrollUntilMs: nowMs + transitionLockMs
    };
  }

  // Assorbe eventuali clamp automatici di scrollTop durante la transizione CSS
  if (nowMs < ignoreScrollUntilMs) {
    return {
      hidden: currentlyHidden,
      changed: false,
      accumulatedDelta: 0,
      prevScrollTop: safeScrollTop,
      ignoreScrollUntilMs
    };
  }

  const delta = safeScrollTop - safePrevScrollTop;

  if (safeScrollTop <= showScrollTop) {
    if (currentlyHidden) {
      return {
        hidden: false,
        changed: true,
        accumulatedDelta: 0,
        prevScrollTop: safeScrollTop,
        ignoreScrollUntilMs: nowMs + transitionLockMs
      };
    }
    return {
      hidden: false,
      changed: false,
      accumulatedDelta: 0,
      prevScrollTop: safeScrollTop,
      ignoreScrollUntilMs
    };
  }

  if (!currentlyHidden) {
    const nextDelta = delta > 0
      ? (accumulatedDelta > 0 ? accumulatedDelta + delta : delta)
      : (delta < 0 ? 0 : accumulatedDelta);

    if (safeScrollTop >= hideScrollTop && nextDelta >= hideDelta) {
      return {
        hidden: true,
        changed: true,
        accumulatedDelta: 0,
        prevScrollTop: safeScrollTop,
        ignoreScrollUntilMs: nowMs + transitionLockMs
      };
    }

    return {
      hidden: false,
      changed: false,
      accumulatedDelta: nextDelta,
      prevScrollTop: safeScrollTop,
      ignoreScrollUntilMs
    };
  }

  // Attualmente nascosta: riappare scrollando verso l'alto oltre soglia
  const nextDelta = delta < 0
    ? (accumulatedDelta < 0 ? accumulatedDelta + delta : delta)
    : (delta > 0 ? 0 : accumulatedDelta);

  if (nextDelta <= -showDelta) {
    return {
      hidden: false,
      changed: true,
      accumulatedDelta: 0,
      prevScrollTop: safeScrollTop,
      ignoreScrollUntilMs: nowMs + transitionLockMs
    };
  }

  return {
    hidden: true,
    changed: false,
    accumulatedDelta: nextDelta,
    prevScrollTop: safeScrollTop,
    ignoreScrollUntilMs
  };
}

const VALID_PATTERNS = new Set(['ruled', 'grid', 'dots', 'blank']);

/**
 * Risolve i parametri visivi della miniatura pagina 1 di un quaderno
 * combinando pattern, toolbarSettings e tema attivo.
 */
export function resolveNotebookThumbnailAppearance(nb, isDarkMode = false) {
  const ts = (nb && nb.toolbarSettings && typeof nb.toolbarSettings === 'object')
    ? nb.toolbarSettings
    : {};
  const pattern = VALID_PATTERNS.has(nb?.pattern) ? nb.pattern : 'ruled';
  const paperColor = (typeof ts.paperColor === 'string' && /^#[0-9a-fA-F]{3,6}$/.test(ts.paperColor.trim()))
    ? ts.paperColor.trim().toLowerCase()
    : null;
  const patternColor = (typeof ts.patternColor === 'string' && /^#[0-9a-fA-F]{3,6}$/.test(ts.patternColor.trim()))
    ? ts.patternColor.trim().toLowerCase()
    : null;
  const showMargins = ts.showMargins !== false;

  return {
    pattern,
    paperColor,
    patternColor,
    showMargins,
    isDarkMode: !!isDarkMode
  };
}

/**
 * Chiave cache deterministica per invalidare la miniatura solo quando cambia
 * contenuto, pagina/pattern o tema.
 */
export function buildNotebookThumbnailCacheKey(nb, isDarkMode = false) {
  const app = resolveNotebookThumbnailAppearance(nb, isDarkMode);
  const id = String(nb?.id || '');
  const stamp = String(nb?.lastEditAt || nb?.updatedAt || '');
  return [
    id,
    stamp,
    app.isDarkMode ? '1' : '0',
    app.pattern,
    app.paperColor || '',
    app.patternColor || '',
    app.showMargins ? '1' : '0'
  ].join('|');
}

/**
 * Risolve visibilità e stati attivi dei controlli compatti della libreria su mobile (<640px).
 */
export function resolveLibraryMobileControlsState({
  drawerMode = null,
  hasSearchQuery = false,
  onlyFavorites = false
} = {}) {
  const queryActive = !!hasSearchQuery;
  const mode = (drawerMode === 'search' || drawerMode === 'filters') ? drawerMode : null;
  const showSearchRow = mode === 'search' || queryActive;
  const showFilterRow = mode === 'filters';
  return {
    drawerMode: mode,
    showDrawer: showSearchRow || showFilterRow,
    showSearchRow,
    showFilterRow,
    searchActive: mode === 'search' || queryActive,
    filtersActive: mode === 'filters',
    favActive: !!onlyFavorites
  };
}

export const LIBRARY_CARD_SIZES = Object.freeze(['small', 'medium', 'large']);

const LIBRARY_CARD_SIZE_SPECS = Object.freeze({
  small: {
    size: 'small',
    label: 'Piccolo',
    shortLabel: 'S',
    gridClasses: 'grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-9 gap-2.5 sm:gap-3',
    listClasses: 'flex-col gap-1'
  },
  medium: {
    size: 'medium',
    label: 'Medio',
    shortLabel: 'M',
    gridClasses: 'grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-4',
    listClasses: 'flex-col gap-1.5'
  },
  large: {
    size: 'large',
    label: 'Grande',
    shortLabel: 'L',
    gridClasses: 'grid-cols-1 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4 gap-5',
    listClasses: 'flex-col gap-2'
  }
});

/**
 * Restituisce configurazione classi CSS e metadati per la dimensione card in griglia o lista.
 */
export function resolveLibraryCardSizeConfig(rawSize = 'medium', viewMode = 'grid') {
  const size = (rawSize === 'small' || rawSize === 'large') ? rawSize : 'medium';
  const spec = LIBRARY_CARD_SIZE_SPECS[size];
  const isList = viewMode === 'list';
  const index = LIBRARY_CARD_SIZES.indexOf(size);
  return {
    size: spec.size,
    label: spec.label,
    shortLabel: spec.shortLabel,
    canDecrease: index > 0,
    canIncrease: index < LIBRARY_CARD_SIZES.length - 1,
    isDefault: spec.size === 'medium',
    containerLayoutClasses: isList ? spec.listClasses : spec.gridClasses,
    displayModeClass: isList ? 'flex' : 'grid'
  };
}

/**
 * Calcola il livello successivo/precedente di dimensione card nella libreria.
 */
export function stepLibraryCardSize(currentSize = 'medium', delta = 0) {
  const normalized = (currentSize === 'small' || currentSize === 'large') ? currentSize : 'medium';
  const idx = LIBRARY_CARD_SIZES.indexOf(normalized);
  if (!Number.isFinite(delta) || delta === 0) return normalized;
  const step = delta > 0 ? 1 : -1;
  const nextIdx = Math.max(0, Math.min(LIBRARY_CARD_SIZES.length - 1, idx + step));
  return LIBRARY_CARD_SIZES[nextIdx];
}


