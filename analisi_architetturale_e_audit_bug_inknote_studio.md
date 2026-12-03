# Analisi Architetturale e Audit Bug — InkNote Studio (`v0.3.10`)

> **Ultimo aggiornamento**: 3 Dicembre 2026 — Verifica architetturale completa post-modularizzazione e risoluzione di 3 nuovi bug alla versione **`v0.3.10`** (`package.json`).  
> **Stato verifiche automatiche post-fix**:
> - `npx eslint src scripts`: **0 errori, 0 warning** (exit code `0`).
> - `node --test 'src/**/*.test.js'`: **326/326 passati su 28 suite, 0 falliti**.
> - Verifica end-to-end in browser (Chromium headless via `playwright-cli`): creazione quaderno, popover configurazione gomma con `autoHideDock` e `<select id="eraserModeSelect">`, chiusura progressiva dei popover con tasto Indietro (`history.back()`), consolidamento forme pendenti su cambio pagina e assenza di errori runtime/console.

Questo documento fotografa l'architettura attuale di **InkNote Studio**, traccia lo stato dei 10 bug storici, documenta la risoluzione dei bug dell'audit `v0.2.2`, le 5 criticità architetturali verificate dalla `v0.2.5` alla `v0.3.10` e i 3 nuovi bug individuati e risolti in `v0.3.10`.

---

## 1. Architettura Attuale del Progetto (`v0.3.10`)

L'applicazione è organizzata in tre domini principali orchestrati da un unico composition root (`src/main.js`), senza dipendenze verso l'alto da `shared/` o `library/` verso `notebook/`:

### 1.1 Bootstrap & Navigazione (`src/main.js`, `src/shared/core/back-navigation.js`, `src/shared/ui-components/modal.js`)
1. `window.load` monta in sequenza `#libraryView` + `#newNotebookModal` (`mountLibraryPage()`), `#viewport` + overlay (`mountNotebookPage()`), la barra strumenti (`mountToolbar()`), il modale impostazioni (`mountSettingsModal()`) e la sidebar pagine (`mountPagesSidebar()`).
2. Inizializza profilo piattaforma (`initPlatform`, `initDeviceProfile`), store globale (`initSettings()`), store toolbar (`initToolbarSettings(null)`), IndexedDB v5 (`initDB()`), redirect OAuth Firebase (`handleRedirectResult()`), adapter di sessione/sync/libreria/backup (`registerSessionAdapters`, `registerSyncNotebookHandlers`, `registerLibraryNotebookHandlers`, `registerBackupNotebookHandlers`), coordinamento multi-tab (`initTabSync`), PWA (`initPWA`), gesture, scorciatoie da tastiera e controller unificato del tasto Indietro (`initBackNavigation()`).
3. Tutte le modali passano attraverso lo stack LIFO `modal.js` (`registerModal` / `openModalOverlay`), mentre i menu e popover transitori dell'editor vengono intercettati da `_dismissTopTransientUI()` prima di tornare alla libreria.

### 1.2 Libreria, Cartelle, Persistenza Locale e Sync/Backup (`src/library/*`, `src/shared/*`)
* **Libreria (`src/library/library.js`, `library-helpers.js`, `library-modals.js`, `library-new-modal.js`, `library-auth.js`)**: griglia/lista di quaderni e raccolte gerarchiche, conferma rapida con `Invio` nei modali titolo, ricerca, filtro preferiti, ordinamento, selezione multipla e drag & drop. Non importa più direttamente `notebook/*` (riceve gli handler di apertura/chiusura da `src/main.js`).
* **Persistenza locale (`src/shared/persistence/db.js`, `session.js`, `autosave.js`, `lazy-strokes.js`, `serialization.js`)**: IndexedDB v5 (`notebooks`, `pages`, `pageOrders`, `folders`, `syncTombstones`) con gestione esplicita di errori DB (`_dbUnavailableError`), `onblocked`, `onversionchange`, `onclose`, rilevazione `QuotaExceededError`, decompressione lazy di `page.strokes` e salvataggio differenziale per pagine sporche (`dirtyPages` / `deletedPages` / `orderDirty`).
* **Cloud Sync manuale (`src/shared/persistence/sync/sync-cloud.js`, `sync-helpers.js`, `sync-ui.js`)**: sincronizzazione manuale su Firestore (`users/{uid}/sync_folders`, `sync_notebooks`, `pages`, `chunks`) protetta da `navigator.locks` tra schede, deduplicazione pagine via SHA-256 e chunking payload.
* **Backup `.inknote`, Condivisione P2P e PWA (`src/shared/persistence/backup/*`, `src/shared/sharing/sharing-cloud.js`, `src/shared/pwa/pwa.js`, `vite.config.js`)**: archivi `.inknote` con Web Worker, invio diretto su Firestore (`transfers/{transferId}/chunks`) e caching offline PWA tramite Workbox/Service Worker preservando i profili `singlefile` e `singlefileoffline`.

### 1.3 Editor, Input & Rendering (`src/notebook/*`)
* **Viewport & Gesture (`gestures.js`, `palm-rejection.js`, `transform.js`, `viewport-bounds.js`)**: pan ad 1 dito (con blocco scorrimento orizzontale configurabile), pinch-to-zoom a 2 dita, zoom trackpad/rotellina, pull-to-add-page e `clampViewport()`.
* **Toolbar, Autohide & Hover Preview (`toolbar.js`, `toolbar-hover-preview.js`, `dock-autohide.js`, `color-popover.js`)**: barra a due righe con anteprima all'hover/prossimità penna in modalità `autoHideDock`, cooldown post-tratto (`320 ms`), popover configurazione per singolo strumento (`#toolConfigPopover`) e dropdown rapidi (`#shapesPopover`, `#pagePopover`).
* **Strumenti & Rendering (`tools/dispatcher.js`, `ink.js`, `eraser.js`, `tools/shapes/*`, `tools/selection/*`, `tools/text.js`, `render/*`, `page-pool.js`, `export-pdf.js`, `history/history.js`)**: rendering modulare per tratti/pattern su canvas pooled, riconoscimento forme geometriche/matematiche/greche, caselle di testo, clipboard lazo multipagina con barra Incolla fissata e undo/redo per-pagina (`pageId`).

---

## 2. Stato dei 10 Bug Storici dell'Audit Precedente

| # | Problema storico | Stato | Note di verifica |
|---|------------------|-------|------------------|
| 1 | Perdita contenuti nella duplicazione quaderni (`handleDuplicateSelection`) | **Risolto** | `library.js` clona le pagine preservando `textBoxes`, `paperColor`, `patternColor`, `bgPattern`, rigenerando solo `pageId` e ID caselle testo. |
| 2 | Blocco permanente `_gestureBlocked` se un puntatore resta orfano | **Risolto** | `gestures.js` usa cooldown temporizzato (`GESTURE_BLOCK_COOLDOWN_MS`) e `_clearTouchPointers()`. |
| 3 | Stato sporco `activePointers` quando `state.fingerWriting === true` | **Risolto** | I puntatori `fingerWriting` vengono etichettati e ripuliti preventivamente in `gestures.js`. |
| 4 | Impossibile passare da pan a 1 dito a pinch dopo `300 ms` | **Risolto** | Rimosso il vincolo temporale sul secondo dito in `gestures.js`. |
| 5 | `_clampCache` non invalidata al cambio quaderno o viewport | **Risolto** | `invalidateClampCache()` in `openNotebook`, `ResizeObserver`, `pages-sidebar.js`, e `resetZoom()` centrato sul viewport. |
| 6 | Zoom via `wheel` (`ctrlKey`) lascia i canvas a bassa risoluzione | **Risolto** | `gestures.js` usa `_scheduleWheelResolutionRefresh()` (`180 ms`), `keyboard.js` e `resetZoom()` usano `scheduleResolutionRefresh()`. |
| 7 | File `.inknote` non selezionabili su iPadOS | **Risolto** | `index.html` permette la selezione senza blocchi iPadOS. |
| 8 | Tocco sullo sfondo della libreria chiude `_selectionMode` su `pointerdown` | **Risolto** | `library.js` usa `click` escludendo `#libraryControlsWrap` e `#librarySelectionBar`. |
| 9 | Doppio tap "Crea Quaderno" e race condition in `renderLibraryView()` | **Risolto** | Introdotti `_isCreatingNotebook`, `confirmBtn.disabled`, suffisso random nell'ID e `_renderRequestToken`. |
| 10 | Posizionamento iniziale `#undoRedoContainer` su viewport stretti | **Risolto** | `hud-layout.js`, `notebook-page.html` e `ui-bindings.js` posizionano, ridimensionano (`Piccolo`/`Medio`/`Grande`) e clampano dinamicamente il dock. |

---

## 3. Stato dei Bug dell'Audit `v0.2.2` (Verificati Risolti)

* **Critico C1 — Upload Cloud non atomico (`sync-cloud.js`)**: **Risolto** con staging iniziale `pageOrder: []` / `pageCount: 0`, caricamento atomico pagine/chunk e finalizzazione metadati; errore esplicito su pagina mancante in download.
* **Alto A1 — Eliminazione quaderno/cartella prima della chiusura editor (`library.js`, `session.js`)**: **Risolto** con `closeNotebookIfOpen()` + `await waitForPendingSaves()`.
* **Alto A2 — Import backup `"overwrite"` su quaderno aperto (`backup-import.js`, `main.js`)**: **Risolto** con `registerBackupNotebookHandlers` e flush/chiusura preventiva.
* **Alto A3 — `resetZoom()`, zoom tastiera e `wheel` (`pages.js`, `keyboard.js`, `gestures.js`)**: **Risolto** con centratura sul viewport e `scheduleResolutionRefresh()`.
* **Alto A4 — Cleanup concorrente trasferimenti (`sharing-cloud.js`)**: **Risolto** con `_transferDeleteInFlight`, `_recentlyDeletedTransfers` e gestione idempotente `not-found`/`permission-denied`.
* **Medio M1–M6 & Basso B1**: Tutti risolti (drag/resize lazo su `abortCurrentDrawing`, `fingerWriting` in `activePointers`, commit caselle testo su `#undoBtn`/`#redoBtn`, limite esplicito 500 pagine `assertCloudSyncPageLimit`, rebuild selettivo miniature su `history:restore`, selezione multipla in libreria e suite test riallineata).

---

## 4. Stato delle 5 Criticità Architetturali (Verifica `v0.3.10`)

1. **Perdita modifiche su chiusura app/tab mobile (`src/main.js`, `src/notebook/editor/editor.js`, `src/shared/persistence/autosave.js`) — RISOLTO**:
   - `src/main.js` collega `visibilitychange` (`visibilityState === 'hidden'`), `pagehide` e `beforeunload` a `flushActiveEditorBeforeLeave({ deselect })`, che consolida `#docTitle`, `finalizePendingShape()`, `commitActiveTextBox({ deselect })`, `flushHistory()` e `flushAutoSave()`.
   - *Nota residua*: `flushAutoSave()` avvia comunque una scrittura IndexedDB asincrona e un eventuale tratto a mano libera in corso (`state.currentStroke`, non `pendingShape`) viene interrotto se l'app passa in background a stilo abbassato.
2. **Stato sync non salvato su errori parziali (`src/shared/persistence/sync/sync-cloud.js`) — RISOLTO**:
   - Nel blocco `finally` di `executeCloudSync()`, `saveUserSyncState(uid, nextSyncState)` viene eseguito ogniqualvolta `syncSucceeded || hasPartialMutations`, insieme a `recordDailySyncUsage` (se traffico > 0) e broadcast `cloud:sync-completed`; lock multi-tab garantito da `navigator.locks`.
3. **Disallineamento `needsOrderRebuild` vs store `pageOrders` (`src/shared/persistence/db.js`) — RISOLTO**:
   - In `saveNotebookToDB()`, `needsOrderRebuild` si attiva anche quando `!Array.isArray(notebook.pageOrder) || notebook.pageOrder.length !== pages.length` e salva `pageOrdersStore.put({ notebookId: notebook.id, order })` nella stessa transazione `readwrite` di `notebooks` (`pageCount: order.length`) e `pages`.
4. **Gestione silenziosa errori IndexedDB / Quota e coordinamento multi-tab (`src/shared/persistence/db.js`, `src/shared/persistence/autosave.js`, `src/shared/core/tab-sync.js`, `src/main.js`, `src/library/library.js`) — RISOLTO**:
   - Tutte le operazioni DB rigettano con `_dbUnavailableError()` se `!db`; `initDB()` gestisce `onblocked`, `onversionchange` e `onclose` notificando la UI; `QuotaExceededError` viene intercettato in `autosave.js` con avviso dedicato; `library.js` mostra una schermata di errore esplicita se l'archivio locale non è accessibile; `tab-sync.js` coordina le schede tramite `BroadcastChannel('inknote_studio_tab_sync_v1')` filtrato per `ownerUid`.
5. **Accoppiamento `library → notebook`, PWA offline e debito dei file più grandi — QUASI COMPLETAMENTE RISOLTO**:
   - **Disaccoppiamento**: `src/library/library.js` ha `0` import verso `src/notebook/*` (usa `registerLibraryNotebookHandlers()` da `src/main.js`). Resta migliorabile il solo *lazy-loading* del bundle editor, poiché `src/main.js` importa ancora staticamente `editor.js`, `toolbar.js` e `lazo.js` invece di caricarli con `import()` dinamico all'apertura del primo quaderno.
   - **PWA offline**: completa con `vite-plugin-pwa` (`vite.config.js`), meta tag iOS (`index.html`) e `src/shared/pwa/pwa.js`, mantenendo invariati i profili `singlefile` e `singlefileoffline`.
   - **Debito tecnico file estesi (situazione aggiornata a `v0.3.10`, escludendo `*.test.js`)**: `render.js` è stato modularizzato sotto `src/notebook/render/` e `sharing-ui.js` si è ridotto notevolmente; i file sorgente attualmente più estesi sono `math-greek-recognition.js` (2.764 righe), `toolbar.js` (2.469), `library.css` (1.709), `library.js` (1.572), `lazo.js` (1.568), `sync-cloud.js` (1.218), `pages-sidebar.js` (1.126), `text.js` (1.078), `db.js` (1.066), `arrow-recognition.js` (1.043), `toolbar.css` (1.038) e `style.css` (1.036).

---

## 5. Nuovi Bug Individuati e Risolti nell'Audit `v0.3.10`

1. **[Medio] Chiusura prematura di `#toolConfigPopover` con `autoHideDock` su `<select id="eraserModeSelect">` — RISOLTO**
   - **File**: `src/notebook/toolbar/toolbar-hover-preview.js`, `src/notebook/toolbar/toolbar-hover-preview.test.js`, `src/notebook/toolbar/toolbar.js`
   - **Causa**: `_toolHoverPreview` usava `canAutoClose: () => !_toolPopoverPointerDown`. Quando l'utente apriva il menu nativo di `<select id="eraserModeSelect">` dentro `#toolConfigPopover` e spostava il puntatore sulle opzioni, al `pointerup` `_toolPopoverPointerDown` tornava `false` e il `pointerleave` sul popover avviava il timer di chiusura automatica (`300 ms`), chiudendo il popover prima della selezione.
   - **Soluzione**: Introdotti l'helper puro `canAutoCloseHoverPopover()` (con unit test dedicato) e il tracciamento `_toolPopoverSelectOpen` su `pointerdown`/`mousedown`/`keydown`/`change`/`blur`/`Escape` di `#eraserModeSelect`, bloccando la chiusura finché la tendina nativa resta aperta e pianificando il controllo chiusura al termine della scelta.

2. **[Medio] Tasto Indietro (mobile/browser/Android) non chiude `#toolConfigPopover`, `#shapesPopover` e `#pasteContextMenu` — RISOLTO**
   - **File**: `src/main.js` (`_dismissTopTransientUI`)
   - **Causa**: Nell'editor, `_dismissTopTransientUI()` controllava `#toolbarMenuPanel`, `#colorPickerPopover`, `#pagePopover` e `isSelectionStylePopoverOpen()`, ma ignorava `#toolConfigPopover`, `#shapesPopover` e `#pasteContextMenu`: premendo Indietro con uno di questi menu aperti l'app tornava direttamente alla libreria.
   - **Soluzione**: Esteso `_dismissTopTransientUI()` per intercettare e chiudere nell'ordine anche `isPasteContextMenuOpen()`, `isToolConfigPopoverOpen()` e `isShapesPopoverOpen()`.

3. **[Basso/Medio] Cambio/spostamento pagina non consolida `state.pendingShape` prima di `syncHistoryToPage()` — RISOLTO**
   - **File**: `src/notebook/editor/pages.js` (`_syncActivePageFromViewport`, `movePage`, `scrollToPage`), `src/notebook/tools/shapes/shapes.js`
   - **Causa**: `_syncActivePageFromViewport()` e `scrollToPage()` consolidavano `commitActiveTextBox` e ripulivano il lazo prima di aggiornare `state.activePageIndex` e chiamare `syncHistoryToPage()`, ma non invocavano `finalizePendingShape()` (così come `movePage()`). Se `finalizePendingShape()` veniva poi eseguita con `activePageIndex` già cambiato, la forma veniva salvata su `curr.strokes` ma `if (curr.index === state.activePageIndex) pushHistory()` saltava la registrazione nello storico Undo della pagina d'origine.
   - **Soluzione**: Invocata `if (state.pendingShape) finalizePendingShape()` prima di cambiare `state.activePageIndex` o riordinare le pagine in `_syncActivePageFromViewport()`, `movePage()` e `scrollToPage()`.