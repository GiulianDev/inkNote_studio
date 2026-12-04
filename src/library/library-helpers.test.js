import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getFolderPath,
  formatFolderPathLabel,
  getDescendantFolderIds,
  computeFolderCounts,
  buildFolderPreviewMap,
  formatFolderCountLabel,
  compareNotebooks,
  compareFolders,
  filterLibraryItems,
  generateDuplicateTitle,
  deepClone,
  buildFolderAncestorPath,
  collectNotebookIdsInSelection,
  collectSubtreeSummary,
  collectFoldersForExport,
  computeLibraryControlsVisibility,
  formatNotebookCardMeta,
  normalizeNotebookMetadataUpdate,
  resolveNotebookThumbnailAppearance,
  buildNotebookThumbnailCacheKey,
  resolveLibraryMobileControlsState,
  LIBRARY_CARD_SIZES,
  resolveLibraryCardSizeConfig,
  stepLibraryCardSize
} from './library-helpers.js';
import { normalizeLibraryCardSize } from '../shared/core/app-settings.js';

test('getFolderPath & formatFolderPathLabel build hierarchy and guard against cycles', () => {
  const folders = [
    { id: 'f1', name: 'Università', parentId: null },
    { id: 'f2', name: 'Fisica', parentId: 'f1' },
    { id: 'f3', name: 'Appunti', parentId: 'f2' },
    { id: 'cycA', name: 'Ciclo A', parentId: 'cycB' },
    { id: 'cycB', name: 'Ciclo B', parentId: 'cycA' }
  ];
  const map = new Map(folders.map(f => [f.id, f]));

  assert.deepEqual(getFolderPath('f3', map).map(f => f.id), ['f1', 'f2', 'f3']);
  assert.equal(formatFolderPathLabel('f3', map), 'Università / Fisica / Appunti');
  assert.equal(formatFolderPathLabel(null, map), 'Libreria');
  assert.equal(formatFolderPathLabel('missing', map), 'Libreria');

  const cycPath = getFolderPath('cycA', map);
  assert.equal(cycPath.length, 2);
});

test('getDescendantFolderIds collects self + nested children without infinite loop', () => {
  const folders = [
    { id: 'root', parentId: null },
    { id: 'child1', parentId: 'root' },
    { id: 'child2', parentId: 'root' },
    { id: 'grandchild', parentId: 'child1' },
    { id: 'other', parentId: null }
  ];
  const descendants = getDescendantFolderIds('root', folders);
  assert.deepEqual([...descendants].sort(), ['child1', 'child2', 'grandchild', 'root']);
  assert.equal(descendants.has('other'), false);
});

test('computeFolderCounts, buildFolderPreviewMap & formatFolderCountLabel', () => {
  const folders = [
    { id: 'f1', name: 'F1', parentId: null },
    { id: 'f2', name: 'F2', parentId: 'f1' },
    { id: 'f3', name: 'Empty', parentId: null }
  ];
  const notebooks = [
    { id: 'n1', title: 'N1', folderId: 'f1' },
    { id: 'n2', title: 'N2', folderId: 'f1' },
    { id: 'n3', title: 'N3', folderId: 'orphan' }
  ];
  const map = new Map(folders.map(f => [f.id, f]));

  const counts = computeFolderCounts(folders, notebooks, map);
  assert.deepEqual(counts.get('f1'), { subfolders: 1, notebooks: 2 });
  assert.deepEqual(counts.get('f3'), { subfolders: 0, notebooks: 0 });

  assert.equal(formatFolderCountLabel(counts.get('f1')), '1 raccolta · 2 quaderni');
  assert.equal(formatFolderCountLabel(counts.get('f3')), 'Vuota');

  const previews = buildFolderPreviewMap(folders, notebooks, map);
  assert.equal(previews.get('f1').notebooks.length, 2);
  assert.equal(previews.get('f1').subfolders.length, 1);
});

test('compareNotebooks & compareFolders sort correctly', () => {
  const nbs = [
    { id: '1', title: 'Beta', pageCount: 2, updatedAt: '2026-01-01T10:00:00Z' },
    { id: '2', title: 'Alfa', pageCount: 5, updatedAt: '2026-01-03T10:00:00Z' }
  ];
  const byTitleAsc = [...nbs].sort((a, b) => compareNotebooks(a, b, 'title', 'asc'));
  assert.deepEqual(byTitleAsc.map(n => n.id), ['2', '1']);

  const byPagesDesc = [...nbs].sort((a, b) => compareNotebooks(a, b, 'pageCount', 'desc'));
  assert.deepEqual(byPagesDesc.map(n => n.id), ['2', '1']);

  const counts = new Map([['f1', { subfolders: 0, notebooks: 1 }], ['f2', { subfolders: 1, notebooks: 3 }]]);
  const fSorted = [{ id: 'f1', name: 'Z' }, { id: 'f2', name: 'A' }]
    .sort((a, b) => compareFolders(a, b, 'pageCount', 'desc', counts));
  assert.deepEqual(fSorted.map(f => f.id), ['f2', 'f1']);
});

test('filterLibraryItems handles root, folder, favorites, and search modes', () => {
  const folders = [
    { id: 'f1', name: 'Scuola', parentId: null },
    { id: 'f2', name: 'Matematica', parentId: 'f1' }
  ];
  const notebooks = [
    { id: 'n1', title: 'Analisi 1', folderId: 'f1', isFavorite: true },
    { id: 'n2', title: 'Appunti sparsi', folderId: null, isFavorite: false },
    { id: 'n3', title: 'Disegni', folderId: 'missing', isFavorite: true }
  ];
  const map = new Map(folders.map(f => [f.id, f]));

  const rootItems = filterLibraryItems({ folders, notebooks, folderMap: map, currentFolderId: null });
  assert.deepEqual(rootItems.visibleFolders.map(f => f.id), ['f1']);
  assert.deepEqual(rootItems.visibleNotebooks.map(n => n.id), ['n2', 'n3']);

  const favItems = filterLibraryItems({ folders, notebooks, folderMap: map, currentFolderId: null, onlyFavorites: true });
  assert.equal(favItems.visibleFolders.length, 0);
  assert.deepEqual(favItems.visibleNotebooks.map(n => n.id), ['n1', 'n3']);

  const searchItems = filterLibraryItems({ folders, notebooks, folderMap: map, query: 'mate' });
  assert.deepEqual(searchItems.visibleFolders.map(f => f.id), ['f2']);
  assert.equal(searchItems.visibleNotebooks.length, 0);
});

test('generateDuplicateTitle & deepClone work accurately', () => {
  const existing = new Set(['note', 'note (2)']);
  assert.equal(generateDuplicateTitle('Note', existing), 'Note (3)');
  assert.equal(generateDuplicateTitle('Note (2)', existing), 'Note (3)');
  assert.equal(generateDuplicateTitle('', new Set()), 'Senza titolo (2)');

  const src = { a: 1, arr: [1, { b: 2 }], view: new Uint8Array([3, 4]) };
  const cloned = deepClone(src);
  assert.deepEqual(cloned, src);
  assert.notEqual(cloned.arr, src.arr);
  assert.notEqual(cloned.view, src.view);
});

test('collectNotebookIdsInSelection recursively expands selected folders without duplicates', () => {
  const folders = [
    { id: 'f1', name: 'Università', parentId: null, color: '#6366f1' },
    { id: 'f2', name: 'Fisica', parentId: 'f1', color: '#2563eb' },
    { id: 'f3', name: 'Personale', parentId: null, color: '#059669' }
  ];
  const notebooks = [
    { id: 'n1', title: 'Analisi', folderId: 'f1' },
    { id: 'n2', title: 'Meccanica', folderId: 'f2' },
    { id: 'n3', title: 'Diario', folderId: 'f3' },
    { id: 'n4', title: 'Loose', folderId: null }
  ];
  const map = new Map(folders.map(f => [f.id, f]));

  const ids = collectNotebookIdsInSelection({
    selectedNotebookIds: new Set(['n2', 'n4']),
    selectedFolderIds: new Set(['f1']),
    folders,
    notebooks
  });
  assert.deepEqual(ids, ['n1', 'n2', 'n4']);

  const fullPath = buildFolderAncestorPath('f2', map);
  assert.deepEqual(fullPath.map(p => p.name), ['Università', 'Fisica']);

  const scopedPath = buildFolderAncestorPath('f2', map, new Set(['f2']));
  assert.deepEqual(scopedPath.map(p => p.name), ['Fisica']);
});

test('collectSubtreeSummary & collectFoldersForExport include empty subfolders in parent-first order', () => {
  const folders = [
    { id: 'f_empty_sub', name: 'Vuota', parentId: 'f_child' },
    { id: 'f_child', name: 'Fisica', parentId: 'f_root' },
    { id: 'f_root', name: 'Università', parentId: null },
    { id: 'f_other', name: 'Altro', parentId: null }
  ];
  const notebooks = [
    { id: 'n1', title: 'Meccanica', folderId: 'f_child' },
    { id: 'n2', title: 'AltroQuaderno', folderId: 'f_other' }
  ];

  const summary = collectSubtreeSummary({ folderIds: ['f_root'], folders, notebooks });
  assert.equal(summary.subfolderCount, 2);
  assert.deepEqual(summary.nestedNotebooks.map(n => n.id), ['n1']);

  const exported = collectFoldersForExport({
    selectedFolderIds: new Set(['f_root']),
    notebooks: [notebooks[0]],
    folders
  });
  assert.deepEqual(exported.map(f => f.id), ['f_root', 'f_child', 'f_empty_sub']);
});

test('computeLibraryControlsVisibility hides on scroll down, reveals on scroll up, and prevents clamping bounce', () => {
  const base = {
    scrollHeight: 720,
    clientHeight: 500,
    controlsHeight: 108,
    nowMs: 1000,
    ignoreScrollUntilMs: 0
  };

  // Insufficient overflow stays visible so user is never trapped
  const shallow = computeLibraryControlsVisibility({
    ...base,
    scrollHeight: 530,
    scrollTop: 25,
    prevScrollTop: 10,
    currentlyHidden: false
  });
  assert.equal(shallow.hidden, false);

  // Small scroll near top stays visible
  const tiny = computeLibraryControlsVisibility({
    ...base,
    scrollTop: 20,
    prevScrollTop: 0,
    currentlyHidden: false
  });
  assert.equal(tiny.hidden, false);

  // Downward scroll past thresholds hides bar and sets transition lock
  const hideRes = computeLibraryControlsVisibility({
    ...base,
    scrollTop: 48,
    prevScrollTop: 20,
    accumulatedDelta: 10,
    currentlyHidden: false
  });
  assert.equal(hideRes.hidden, true);
  assert.equal(hideRes.changed, true);
  assert.ok(hideRes.ignoreScrollUntilMs > 1000);

  // Brief debounce lock after toggling absorbs jitter without bounce
  const clamped = computeLibraryControlsVisibility({
    ...base,
    scrollTop: 20,
    prevScrollTop: 48,
    currentlyHidden: true,
    nowMs: 1040,
    ignoreScrollUntilMs: hideRes.ignoreScrollUntilMs
  });
  assert.equal(clamped.hidden, true);
  assert.equal(clamped.changed, false);

  // After transition lock, upward scroll beyond showDelta reveals bar
  const revealRes = computeLibraryControlsVisibility({
    ...base,
    clientHeight: 608,
    scrollTop: 55,
    prevScrollTop: 80,
    currentlyHidden: true,
    nowMs: 1500,
    ignoreScrollUntilMs: hideRes.ignoreScrollUntilMs
  });
  assert.equal(revealRes.hidden, false);
  assert.equal(revealRes.changed, true);

  // forceVisible immediately restores bar
  const forced = computeLibraryControlsVisibility({
    ...base,
    scrollTop: 120,
    prevScrollTop: 120,
    currentlyHidden: true,
    forceVisible: true,
    nowMs: 2000
  });
  assert.equal(forced.hidden, false);
  assert.equal(forced.changed, true);

  // Collapsing overflow (e.g. items deleted while hidden) reveals bar
  const noLongerOverflowing = computeLibraryControlsVisibility({
    ...base,
    scrollHeight: 500,
    clientHeight: 608,
    scrollTop: 0,
    prevScrollTop: 40,
    currentlyHidden: true,
    nowMs: 2000
  });
  assert.equal(noLongerOverflowing.hidden, false);
  assert.equal(noLongerOverflowing.changed, true);
});

test('formatNotebookCardMeta formats page count and date cleanly without pills', () => {
  assert.equal(formatNotebookCardMeta({ pageCount: 4, formattedDate: '28 nov 26' }), '4 pag. · 28 nov 26');
  assert.equal(formatNotebookCardMeta({ pageCount: 0, formattedDate: '—' }), '1 pag.');
  assert.equal(formatNotebookCardMeta({}), '1 pag.');
});

test('normalizeNotebookMetadataUpdate normalizes title/color and reports actual changes', () => {
  const unchanged = normalizeNotebookMetadataUpdate(
    { title: '  Fisica 1  ', coverColor: '#4F46E5' },
    { title: 'Fisica 1', coverColor: '#4f46e5' }
  );
  assert.deepEqual(unchanged, { title: 'Fisica 1', coverColor: '#4f46e5', changed: false });

  const updated = normalizeNotebookMetadataUpdate(
    { title: '  Analisi Matematica  ', coverColor: '#059669' },
    { title: 'Fisica 1', coverColor: '#4f46e5' }
  );
  assert.deepEqual(updated, { title: 'Analisi Matematica', coverColor: '#059669', changed: true });

  const blankFallback = normalizeNotebookMetadataUpdate(
    { title: '   ', coverColor: 'invalid-color' },
    { title: 'Fisica 1', coverColor: '#2563EB' }
  );
  assert.deepEqual(blankFallback, { title: 'Fisica 1', coverColor: '#2563eb', changed: false });
});

test('resolveNotebookThumbnailAppearance & buildNotebookThumbnailCacheKey normalize theme, pattern, and invalidation keys', () => {
  const nb = {
    id: 'nb-1',
    pattern: 'grid',
    lastEditAt: '2026-12-04T10:00:00Z',
    toolbarSettings: {
      paperColor: '#FAF5E4',
      patternColor: '#AABBCC',
      showMargins: false
    }
  };

  assert.deepEqual(resolveNotebookThumbnailAppearance(nb, true), {
    pattern: 'grid',
    paperColor: '#faf5e4',
    patternColor: '#aabbcc',
    showMargins: false,
    isDarkMode: true
  });

  const fallback = resolveNotebookThumbnailAppearance({ id: 'nb-2', pattern: 'unknown', toolbarSettings: { paperColor: 'red' } }, false);
  assert.deepEqual(fallback, {
    pattern: 'ruled',
    paperColor: null,
    patternColor: null,
    showMargins: true,
    isDarkMode: false
  });

  const kLight = buildNotebookThumbnailCacheKey(nb, false);
  const kDark = buildNotebookThumbnailCacheKey(nb, true);
  assert.notEqual(kLight, kDark);
  assert.equal(kLight, buildNotebookThumbnailCacheKey({ ...nb }, false));
  assert.notEqual(kLight, buildNotebookThumbnailCacheKey({ ...nb, lastEditAt: '2026-12-04T11:00:00Z' }, false));
});

test('resolveLibraryMobileControlsState manages compact mobile drawer and active indicators', () => {
  assert.deepEqual(resolveLibraryMobileControlsState({ drawerMode: null, hasSearchQuery: false, onlyFavorites: false }), {
    drawerMode: null,
    showDrawer: false,
    showSearchRow: false,
    showFilterRow: false,
    searchActive: false,
    filtersActive: false,
    favActive: false
  });

  assert.deepEqual(resolveLibraryMobileControlsState({ drawerMode: 'search', hasSearchQuery: false, onlyFavorites: true }), {
    drawerMode: 'search',
    showDrawer: true,
    showSearchRow: true,
    showFilterRow: false,
    searchActive: true,
    filtersActive: false,
    favActive: true
  });

  // Active search query keeps search row visible even if drawerMode switches to filters or closes
  assert.deepEqual(resolveLibraryMobileControlsState({ drawerMode: 'filters', hasSearchQuery: true, onlyFavorites: false }), {
    drawerMode: 'filters',
    showDrawer: true,
    showSearchRow: true,
    showFilterRow: true,
    searchActive: true,
    filtersActive: true,
    favActive: false
  });
});

test('resolveLibraryCardSizeConfig, stepLibraryCardSize & normalizeLibraryCardSize manage grid/list sizes cleanly', () => {
  assert.deepEqual(LIBRARY_CARD_SIZES, ['small', 'medium', 'large']);
  assert.equal(normalizeLibraryCardSize('small'), 'small');
  assert.equal(normalizeLibraryCardSize('large'), 'large');
  assert.equal(normalizeLibraryCardSize('giant'), 'medium');
  assert.equal(normalizeLibraryCardSize(undefined), 'medium');

  const smallGrid = resolveLibraryCardSizeConfig('small', 'grid');
  assert.equal(smallGrid.size, 'small');
  assert.equal(smallGrid.shortLabel, 'S');
  assert.equal(smallGrid.label, 'Piccolo');
  assert.equal(smallGrid.canDecrease, false);
  assert.equal(smallGrid.canIncrease, true);
  assert.equal(smallGrid.isDefault, false);
  assert.equal(smallGrid.displayModeClass, 'grid');
  assert.match(smallGrid.containerLayoutClasses, /\bgrid-cols-3\b/);
  assert.match(smallGrid.containerLayoutClasses, /\bxl:grid-cols-9\b/);

  const medGrid = resolveLibraryCardSizeConfig('invalid', 'grid');
  assert.equal(medGrid.size, 'medium');
  assert.equal(medGrid.shortLabel, 'M');
  assert.equal(medGrid.canDecrease, true);
  assert.equal(medGrid.canIncrease, true);
  assert.equal(medGrid.isDefault, true);
  assert.match(medGrid.containerLayoutClasses, /\bgrid-cols-2\b/);
  assert.match(medGrid.containerLayoutClasses, /\bxl:grid-cols-7\b/);

  const largeList = resolveLibraryCardSizeConfig('large', 'list');
  assert.equal(largeList.size, 'large');
  assert.equal(largeList.shortLabel, 'L');
  assert.equal(largeList.canDecrease, true);
  assert.equal(largeList.canIncrease, false);
  assert.equal(largeList.displayModeClass, 'flex');
  assert.match(largeList.containerLayoutClasses, /\bflex-col\b/);

  assert.equal(stepLibraryCardSize('medium', 1), 'large');
  assert.equal(stepLibraryCardSize('large', 1), 'large');
  assert.equal(stepLibraryCardSize('medium', -1), 'small');
  assert.equal(stepLibraryCardSize('small', -1), 'small');
  assert.equal(stepLibraryCardSize('small', 0), 'small');
});


