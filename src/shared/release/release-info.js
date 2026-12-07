// File generato automaticamente da scripts/sync-release.mjs durante il build.
// NON modificare manualmente: viene rigenerato ad ogni `npm run build`.

export const RELEASE_INFO = Object.freeze({
  "version": "0.5.24",
  "builtAt": "2026-12-07T14:19:55.441Z",
  "date": "2026-12-07",
  "currentNotes": [
    "**Spostamento della rasterizzazione `_cacheCanvas` fuori dal `pointerup` (`ink.js`, `render-worker-client.js`, `render.js`, `stroke-cache.js`)**:",
    "**Disegno immediato a singola passata su `pointerup`**: in `_renderFinalStroke` (`src/notebook/tools/ink.js`), i tratti definitivi vengono ora disegnati direttamente sul canvas principale con **`renderFullStroke`** (popolando subito `_renderVectorsCache` per il layer HD), eliminando `drawStrokeWithCache` e l'allocazione/rasterizzazione sincrona di `_cacheCanvas` al sollevamento della punta.",
    "**Flag `skipCacheBuild` per evidenziazioni e post-smoothing**: aggiunta l'opzione `skipCacheBuild` a `redrawPageCanvas`, `drawStrokeWithCache` e `_drawUnifiedHighlighterPass` (`src/notebook/render/render.js`) usata sia dal percorso `highlighter` in `_renderFinalStroke` sia dal callback asincrono di `_postSmoothCache`, riutilizzando le bitmap già pronte senza mai bloccare il main thread con `buildStrokeBitmap`.",
    "**Pre-warm asincrono in background su `render.worker.js`**: `endInkStroke` accoda `schedulePagePrewarmInWorker` (`src/notebook/render/render-worker-client.js`) con ritardo `180 ms` dopo la fine del tratto (e al completamento di `schedulePostSmoothStrokeInWorker`). Estratto `shouldPrewarmStrokeInWorker` in `src/notebook/render/stroke-cache.js` per saltare i tratti in `_postSmoothPending` e disaccoppiato `_cancelGen` da `_prewarmGen` per preservare la coda della pagina attiva tra pause brevi scartando comunque i risultati in-flight obsoleti.",
    "**Documentazione, Test & Release `v0.5.24` (`ALGORITMO_SCRITTURA.md`, `render.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
    "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti test unitari dedicati in `src/notebook/render/render.test.js` e allineata la versione `0.5.24` su Web e Desktop Tauri."
  ],
  "notesSourceVersion": "0.5.24",
  "hasExactChangelog": true,
  "releases": [
    {
      "version": "0.5.24",
      "date": "2026-12-07",
      "items": [
        "**Spostamento della rasterizzazione `_cacheCanvas` fuori dal `pointerup` (`ink.js`, `render-worker-client.js`, `render.js`, `stroke-cache.js`)**:",
        "**Disegno immediato a singola passata su `pointerup`**: in `_renderFinalStroke` (`src/notebook/tools/ink.js`), i tratti definitivi vengono ora disegnati direttamente sul canvas principale con **`renderFullStroke`** (popolando subito `_renderVectorsCache` per il layer HD), eliminando `drawStrokeWithCache` e l'allocazione/rasterizzazione sincrona di `_cacheCanvas` al sollevamento della punta.",
        "**Flag `skipCacheBuild` per evidenziazioni e post-smoothing**: aggiunta l'opzione `skipCacheBuild` a `redrawPageCanvas`, `drawStrokeWithCache` e `_drawUnifiedHighlighterPass` (`src/notebook/render/render.js`) usata sia dal percorso `highlighter` in `_renderFinalStroke` sia dal callback asincrono di `_postSmoothCache`, riutilizzando le bitmap già pronte senza mai bloccare il main thread con `buildStrokeBitmap`.",
        "**Pre-warm asincrono in background su `render.worker.js`**: `endInkStroke` accoda `schedulePagePrewarmInWorker` (`src/notebook/render/render-worker-client.js`) con ritardo `180 ms` dopo la fine del tratto (e al completamento di `schedulePostSmoothStrokeInWorker`). Estratto `shouldPrewarmStrokeInWorker` in `src/notebook/render/stroke-cache.js` per saltare i tratti in `_postSmoothPending` e disaccoppiato `_cancelGen` da `_prewarmGen` per preservare la coda della pagina attiva tra pause brevi scartando comunque i risultati in-flight obsoleti.",
        "**Documentazione, Test & Release `v0.5.24` (`ALGORITMO_SCRITTURA.md`, `render.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti test unitari dedicati in `src/notebook/render/render.test.js` e allineata la versione `0.5.24` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.23",
      "date": "2026-12-07",
      "items": [
        "**Ottimizzazione trigger, allocazioni e path canvas di `drawPredictions` su ogni `pointermove` (`ink.js`, `prediction.js`, `pen-style.js`)**:",
        "**Trigger condizionato e guard sub-pixel**: rimossa in `moveInkStroke` (`src/notebook/tools/ink.js`) l'invocazione incondizionata `stroke.points.length >= 2` su ogni `pointermove` (anche a penna ferma o su campioni deduplicati/sub-soglia); `drawPredictions` viene ora chiamata solo con `e.getPredictedEvents()` o `bridgePoints` visibili (`>= 0.75 px` o `>= 2` punti), ripulendo l'eventuale `_lastPredBBox` solo quando serve (inclusa la sospensione per cordino). Aggiunto inoltre `shouldSkipSubpixelPredictionRedraw` in `src/notebook/render/prediction.js` per saltare clear+ridisegno quando, senza predizioni hardware native, la punta avanza di `< 0.45 px` su schermo sullo stesso tratto.",
        "**Zero-GC su `Float64Array`, riuso contesto pre-risolto e path unificati**: `moveInkStroke` inoltra `profile`, `caps`, `_pressureNormCtx` e `viewport.scale` a `drawPredictions` ed estende `computePredictionWidth` (`src/notebook/tools/ink/pen-style.js`) con `pressureCtx` (`normalizePenPressureFast`), evitando lookup ripetuti di profilo/capability/parametri pressione e allocazioni per frame. Sostituiti gli array temporanei in `drawPredictions` (`computePredictionPolylinePoints` / cinematica / `rawSegs`) con buffer `Float64Array` riutilizzabili (`_predPtsX`/`_predPtsY`, `_kinTrailX`/`Y`/`Ts`), fusi `clearRect` e disegno in un unico `ctx.save()/restore()`, e accorpati in un solo `beginPath()/stroke()` sia la modalità lineare (`stabilization < 0.5%`) sia gli strumenti a larghezza costante (`highlighter`).",
        "**Documentazione, Test & Release `v0.5.23` (`ALGORITMO_SCRITTURA.md`, `prediction.test.js`, `pen-style.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti test di batching/save-restore/guard sub-pixel (`prediction.test.js`) ed equivalenza `computePredictionWidth` con `pressureCtx` (`pen-style.test.js`), e allineata la versione `0.5.23` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.22",
      "date": "2026-12-07",
      "items": [
        "**Memoizzazione parametri filtro live & pre-risoluzione pressione per singolo tratto (`live-stabilizer.js`, `pen-style.js`, `pointer-utils.js`, `ink.js`)**:",
        "Memoizzato `cfg` all'interno di `createStrokeStabilizer` (`src/notebook/tools/filters/live-stabilizer.js`) in base a `(stabilization, scale, platform, lazyString)`: `getStabilizerParams(...)`, le relative potenze `Math.pow(...)` e `getDeviceProfile(...)` vengono ora calcolati una sola volta per tratto (o al reale cambio di zoom/impostazioni) anziché su ogni singolo punto coalesced; rimossa inoltre l'allocazione di `getStabilizerParams` dentro `shouldSuspendPredictionForLazyString`.",
        "Aggiunti `resolvePressureNormalizationContext` e `normalizePenPressureFast` in `src/notebook/tools/ink/pen-style.js` (con memoizzazione di `userGain` su `Math.pow(2.2, ...)`): `beginInkStroke` e `moveInkStroke` (`src/notebook/tools/ink.js`) pre-risolvono `_pressureNormCtx` una sola volta per tratto/batch (invalidato solo al cambio riferimento snapshot di `getPenCapabilities()` o impostazioni) e lo passano a `getCanvasCoords` (`src/notebook/tools/pointer-utils.js`, con contesto fallback memoizzato anche fuori tratto), eliminando letture ripetute, chiamate `Math.pow` e allocazioni di oggetti su ogni campione coalesced.",
        "**Documentazione, Test & Release `v0.5.22` (`ALGORITMO_SCRITTURA.md`, `live-stabilizer.test.js`, `pen-style.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti test di memoizzazione (`live-stabilizer.test.js`) e di equivalenza bit-a-bit (`pen-style.test.js`), e sincronizzata la versione `0.5.22` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.21",
      "date": "2026-12-07",
      "items": [
        "**Ottimizzazione zero-alloc e snapshot throttled per `getPenCapabilities()` (`capabilities.js`, `dispatcher.js`, `platform/profiles/index.js`)**:",
        "Sostituiti gli array dinamici con `.shift()` e `pressureSamples` in `createPenCapabilityTracker` (`src/notebook/platform/profiles/capabilities.js`) con buffer circolari preallocati `Float64Array` (`_ringPush` in `O(1)` senza allocazioni) e calcolo mediana zero-GC tramite buffer scratch preallocato con insertion sort in-place (`_ringMedian`).",
        "Eliminato il ricalcolo/allocazione dello snapshot ad ogni `pointermove` e ad ogni tick `rAF` (`recordPointerEvent` non invoca più `getSnapshot()` durante i move; `_cachedSnapshot` viene aggiornato in modalità piggyback/throttled ogni `14` campioni oppure ai confini `pointerdown` / `pointerup` / `pointercancel`, oltre ai primi `3` frame rAF e al primo rilevamento di hover/tilt).",
        "Ottimizzato `src/notebook/tools/dispatcher.js` per registrare la telemetria solo su eventi stilo (`pen` / `eraser`), evitare chiamate ridondanti durante l'hover continuo a penna sollevata una volta rilevato `hoverSupported`, e chiudere/aggiornare in modo sicuro anche su `pointerup` e `pointercancel` (senza falsi positivi di `hoverSupported` al rilascio).",
        "**Documentazione, Test & Release `v0.5.21` (`ALGORITMO_SCRITTURA.md`, `capabilities.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti test di regressione per wrap-around circolare e throttling in `src/notebook/platform/profiles/capabilities.test.js`, e allineata la versione `0.5.21` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.20",
      "date": "2026-12-07",
      "items": [
        "**Ricalibrazione graduata del filtro LIVE «Stabilizzazione live» ed «Effetto cordino» (`live-stabilizer.js`, `ink.js`, `tool-shared.js`, `ios.js`, `toolbar.html`)**:",
        "Ridotto il tetto massimo dello slider (`100%`) ai parametri del precedente `60%` (`minCutoff: 7.20 Hz`, `beta: 0.132`, `fastSlope: 0.12`, `lazyRadius: 7.20 px / zoom`, `baseDeadzone: 0.115 px`, `minDeadzonePx` iOS fino a `0.70 px`), eliminando la fascia alta troppo aggressiva e inutilizzabile.",
        "Reso impercettibile e progressivo il passaggio da `0` a `1` aumentando la risoluzione sui bassi valori: `minCutoff` parte quasi trasparente a `95.0 Hz` (`beta: 2.10`), rimosso il pavimento fisso iniziale da `0.05 px` sul cordino (`lazyRadius` parte da `~0.002 px` a `1%` con esponente `1.55`), spostata a destra la curva Hill stazionaria (`k = 0.19`, esponente `2.6`) e scalata progressivamente `landingStabilizePx` da `0` a `25%` (`tool-shared.js`).",
        "Introdotto `shouldSuspendPredictionForLazyString` (`ink.js`, `live-stabilizer.js`): con **Effetto cordino** attivo, `.prediction-canvas` resta attiva nei valori minimi e viene sospesa solo quando il raggio su schermo supera `0.35 px`, azzerando lo scatto di latenza al valore `1`.",
        "**Documentazione, Test & Release `v0.5.20` (`ALGORITMO_SCRITTURA.md`, `live-stabilizer.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, estesi i test unitari in `src/notebook/tools/filters/live-stabilizer.test.js` e sincronizzata la versione `0.5.20` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.19",
      "date": "2026-12-07",
      "items": [
        "**Eliminazione della pulizia forzata dell'intero overlay al frame 2 e al fine tratto (`ink.js`, `tool-shared.js`, `canvas-overlay.js`, `stroke-renderer.js`)**:",
        "Sostituito `stroke._needsOverlayRebase = true` incondizionato in `beginInkStroke` (`src/notebook/tools/ink.js`) con `shouldRebaseAfterInitialDot(stroke)`: i tratti solidi di **Penna** (`marker`), **Stilografica** (`pen`) ed **Evidenziatore** (`highlighter`) con pressione reale non svuotano più l'overlay né ridisegnano da `drawnIdx = 0` al primo movimento, proseguendo subito in modalità puramente incrementale (il rebase iniziale resta attivo solo per `pencil`, stili tratteggiati/punteggiati e correzioni retroattive `_pendingInitialPressure` / `landingStabilizePx`).",
        "Aggiunta l'opzione `applyOpacity: false` in `renderStrokeDot` per i punti iniziali su overlay (`overlayCanvas` e `.hd-live-canvas`) in modo da delegare la trasparenza al solo CSS ed evitare doppia opacità su `p0` prima del segmento successivo.",
        "Introdotto il tracciamento incrementale del bounding box sporco live (`trackOverlayDirtyPoints`, `_overlayDirtyBBox` / `_hdDirtyBBox`, `markOverlayDirty` / `_overlayDirty`) e le funzioni selettive `clearActiveOverlayDirtyRect` / `clearCommittedStrokeOverlay` (`clearOverlayBBox` e `clearHdLiveBBox` in `src/notebook/render/canvas-overlay.js`): sia gli eventuali rebase sia la pulizia a fine tratto in `endInkStroke` svuotano ora il solo rettangolo sporcato invece dell'intera pagina A4 HiDPI, evitando anche il `clearOverlay` ridondante al `pointerdown` successivo in `dispatcher.js` quando l'overlay è già pulito.",
        "**Documentazione, Test & Release `v0.5.19` (`ALGORITMO_SCRITTURA.md`, `canvas-overlay.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md`, aggiunti i test unitari in `src/notebook/render/canvas-overlay.test.js` e allineata la versione `0.5.19` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.18",
      "date": "2026-12-07",
      "items": [
        "**Eliminazione del triplo ricalcolo di larghezze e vettori tra Live, `pointerup`, Zoom HD e Cache Bitmap (`stroke-renderer.js`, `stroke-geometry.js`, `ink.js`, `tool-shared.js`)**:",
        "Introdotta la cache incrementale non-enumerabile **`_liveWidths`** (`_ensureLiveBaseWidths`, `invalidateStrokeLiveWidths`) in `src/notebook/render/stroke-renderer.js`: `drawIncrementalBatch` (inclusi matita e tratteggi) calcola lo spessore base di ogni nuovo punto una sola volta propagando `w1 = w2` lungo i segmenti ed evitando il ricalcolo tra frame `rAF` consecutivi.",
        "Introdotta la cache non-enumerabile **`_renderVectorsCache`** (`invalidateStrokeRenderVectors`) dentro `computeFullStrokePointsAndWidths`: quando `renderPts === stroke.points` (`smoothing = 0`), riusa direttamente i valori di `_liveWidths` (senza ripetere `Math.pow`/tilt per `marker`/`pencil` e calcolando solo i 2–5 punti di taper attacco/stacco su `pen`), condividendo `renderPts` e `widths` tra canvas principale, layer Zoom HD (`renderStrokeOntoHdRegion`), `buildStrokeBitmap` ed export PDF vettoriale.",
        "Aggiornato `_renderFinalStroke` in `src/notebook/tools/ink.js` per usare subito **`drawStrokeWithCache`** sui tratti cachabili definitivi (non in attesa di `_postSmoothPending`) e allineato `isPaperDark(state.isDarkMode, state.paperColor)`, popolando `_cacheCanvas` al `pointerup` in una sola rasterizzazione ed eliminando la ricostruzione completa al primo redraw/pan.",
        "Estesa `invalidateStrokeBBox` in `src/notebook/render/stroke-geometry.js` (e gli hook di mutazione retroattiva in `tool-shared.js` / ritorno Worker in `ink.js`) per invalidare correttamente `_liveWidths` e `_renderVectorsCache` in caso di edit, snap o `_postSmoothCache`.",
        "**Documentazione, Test & Release `v0.5.18` (`ALGORITMO_SCRITTURA.md`, `stroke-renderer.test.js`, `stroke-geometry.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari dedicati (con verifica bitwise-exact tra calcolo live riusato e calcolo da zero) e sincronizzata la versione `0.5.18` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.17",
      "date": "2026-12-07",
      "items": [
        "**Separazione netta tra filtro geometrico XY (`live-stabilizer.js`) e smorzamento pressione (`pen-style.js`) (`live-stabilizer.js`, `pen-style.js`, `ink.js`, `tool-shared.js`, `pressure-preview.js`)**:",
        "Rimosso `_blendPressure`, `pressureTauMs` e `pressureNewWeight` da `src/notebook/tools/filters/live-stabilizer.js`: **Stabilizzazione live** ora agisce esclusivamente sulle coordinate `(x, y)` e lascia passare la pressione 1:1 senza introdurre ritardi.",
        "Spostato lo smoothing temporale EMA della pressione (`createPressureSmoother`, `computePressureSmoothingTauMs`) in `src/notebook/tools/ink/pen-style.js` e corretto il fallback `0.80` in `pressure-preview.js`. A `0%` la risposta della pressione è sempre `1:1` istantanea (`tauMs = 0 ms`) su Desktop/Surface, iPadOS e Android; tra `1%` e `100%` applica una rampa progressiva `2..45 ms` invariante al refresh rate.",
        "**Nuovo slider per singolo strumento «Smorzamento pressione» (`toolbar.html`, `toolbar.js`, `toolbar-settings.js`, `ui-bindings.js`, `editor.js`, `state.js`, `types.js`)**:",
        "Aggiunto nel menu configurazione strumento (`#toolConfigPopover`) lo slider indipendente per ogni strumento di scrittura (`Penna`, `Matita`, `Stilografica`, `Evidenziatore`) con valore predefinito `0` (`0–100`), persistito in `toolbarSettings.tools[tool].pressureSmoothing`.",
        "**Documentazione, Test & Release `v0.5.17` (`ALGORITMO_SCRITTURA.md`, `live-stabilizer.test.js`, `pen-style.test.js`, `toolbar-settings.test.js`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari dedicati e sincronizzata la versione `0.5.17` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.16",
      "date": "2026-12-07",
      "items": [
        "**Rimozione definitiva di `DelegatedInkTrailPresenter` (`navigator.ink`) (`delegated-ink.js`, `prediction.js`, `tool-shared.js`, `ink.js`, `pages.js`, `desktop.js`, `app-settings.js`, `settings-modal.html`, `settings-modal.js`)**:",
        "Eliminata l'integrazione sperimentale `DelegatedInkTrailPresenter` (compresi il file dedicato `src/notebook/render/delegated-ink.js`, i relativi test `delegated-ink.test.js`, la preferenza `delegatedInk` e il toggle diagnostico nella scheda **Impostazioni → Input & Penna**).",
        "La pipeline resta unificata sul solo percorso software a bassa latenza su `overlayCanvas` + `.prediction-canvas` (`bridgePoints` + `getPredictedEvents()` / estrapolazione cinematica), senza doppie scie o discrepanze visive di spessore rispetto alla resa finale dell'inchiostro.",
        "**Documentazione & Release `v0.5.16` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.16` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.15",
      "date": "2026-12-07",
      "items": [
        "**Mantenimento `DelegatedInk` attivo anche con Effetto cordino (`delegated-ink.js`, `ink.js`, `prediction.js`, `settings-modal.html`, `delegated-ink.test.js`)**:",
        "Rimossa la disattivazione automatica di `DelegatedInk` con `lazyString` in `shouldUseDelegatedInk` e in `moveInkStroke` (`ink.js`), mantenendo sospesa la sola predizione software `.prediction-canvas` quando il cordino è attivo e l'opzione `DelegatedInk` è spenta.",
        "**Documentazione & Release `v0.5.15` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari (`delegated-ink.test.js`) e sincronizzata la versione `0.5.15` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.14",
      "date": "2026-12-07",
      "items": [
        "**Abilitazione `DelegatedInk` su tutto il range `0–100%` di Stabilizzazione live (`delegated-ink.js`, `prediction.js`, `settings-modal.html`, `delegated-ink.test.js`)**:",
        "Rimossa la limitazione `stabilization < 0.5%` da `shouldUseDelegatedInk` (mantenendo esclusi `pencil`, `highlighter` e `lazyString` con stabilizzazione `>= 0.5%`, oltre alla sincronia `rAF` in `_doFlush` su `overlayCanvas`), così è possibile confrontare direttamente dalla spunta in Impostazioni l'effetto di Windows Ink anche con stabilizzazione live attiva.",
        "**Documentazione & Release `v0.5.14` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari (`delegated-ink.test.js`) e sincronizzata la versione `0.5.14` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.13",
      "date": "2026-12-07",
      "items": [
        "**Allineamento W3C di `DelegatedInkTrailPresenter` in `rAF` (`tool-shared.js`, `ink.js`, `prediction.js`, `delegated-ink.js`, `settings-modal.html`)**:",
        "**Regola 1 — Sincronia `rAF` post-draw**: spostata la chiamata a `presentDelegatedInkPoint` (`updateInkTrailStartPoint`) da `moveInkStroke` dentro `_doFlush` (`tool-shared.js`), eseguendola immediatamente dopo `_flushOverlayForActiveStroke` sull'ultimo `PointerEvent` trusted appena disegnato in quel frame e sullo spessore aggiornato della punta (evitando l'invio anticipato pre-`rAF` e qualsiasi chiamata al `pointerup`). In `moveInkStroke`, `.prediction-canvas` viene sospesa solo quando `isDelegatedInkReadyForStroke` conferma che il presenter OS è già pronto (`status === 'ready'`).",
        "**Regola 2 — Coincidenza geometrica (`0%`)**: ristretta l'attivazione di `shouldUseDelegatedInk` ai tratti con `Stabilizzazione live < 0.5%` (oltre a escludere il cordino), ricadendo automaticamente su `.prediction-canvas` quando il filtro One Euro sposta le coordinate rispetto al grezzo hardware.",
        "**Regola 3 — Strumenti compatibili & `presentationArea` precisa**: limitato `DelegatedInk` a **Penna** (`marker`) e **Stilografica** (`pen`), escludendo **Matita** (grana grafite/tilt) ed **Evidenziatore** (fusione `multiply`/`screen`), e allineata `presentationArea` a `pageData.overlayCanvas` quando connessa.",
        "**Documentazione & Release `v0.5.13` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari (`delegated-ink.test.js`) e sincronizzata la versione `0.5.13` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.12",
      "date": "2026-12-07",
      "items": [
        "**Opzione `Scia hardware Windows Ink (DelegatedInk)` in Impostazioni → Input & Penna (`app-settings.js`, `settings-modal.html`, `settings-modal.js`, `delegated-ink.js`, `prediction.js`, `desktop.js`)**:",
        "Aggiunta la preferenza `delegatedInk` (predefinita `false`, salvata in `localStorage`) controllabile dal pannello **Impostazioni → Input & Penna** (`#delegatedInkCheck`) con rilevamento automatico di `navigator.ink` e visibilità limitata ai dispositivi Desktop/Windows (`desktopProfile.input.useDelegatedInk: true`, nascosta su iPadOS e Android dove l'API non è supportata/utilizzata).",
        "Lasciati invariati `useRawPointerUpdate: false` e la preview software `.prediction-canvas` con `bridgePoints` quando l'opzione è disattivata.",
        "**Documentazione & Release `v0.5.12` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari (`profiles.test.js`, `delegated-ink.test.js`) e sincronizzata la versione `0.5.12` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.11",
      "date": "2026-12-07",
      "items": [
        "**Disattivazione `DelegatedInk` e `pointerrawupdate` su Surface / Desktop (`desktop.js`, `dispatcher.js`, `tool-shared.js`, `profiles.test.js`)**:",
        "Disabilitati `useDelegatedInk: false` e `useRawPointerUpdate: false` su `desktopProfile` (allineando `_useRawPointerUpdate = false` in `tool-shared.js`) per isolare e verificare l'alterazione dei tratti veloci su Surface mantenendo attivi `bridgePoints` e la preview software su `.prediction-canvas`.",
        "Condizionata l'iscrizione del listener `pointerrawupdate` in `dispatcher.js` a `shouldUseRawPointerUpdate(getDeviceProfile(state.platform?.family))`, evitando l'invio di eventi DOM inutilizzati sul main thread e gli scarti per timestamp tra `pointerrawupdate` e `getCoalescedEvents()` di `pointermove`.",
        "**Documentazione & Release `v0.5.11` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornati `ALGORITMO_SCRITTURA.md`, i test unitari in `profiles.test.js` e sincronizzata la versione `0.5.11` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.10",
      "date": "2026-12-07",
      "items": [
        "**Riorganizzazione modulare filtri vs stile tratto (`tools/ink/pen-style.js`, `tools/filters/dedup.js`, `tools/filters/live-stabilizer.js`, `tools/filters/post-smoothing.js`, `tools/shapes/line-snap.js`)**:",
        "Separata l'espressività dello strumento (`pen-style.js`: pressione cross-device, inclinazione, curva spessore, velocità e contrasto pennino) dai filtri geometrici (`tools/filters/*`), mantenendo **Stabilizzazione live**, **Effetto cordino** e **Arrotondamento post-tratto** agnostici allo strumento su Penna, Matita e Stilografica. Spostati `getHoldMoveTolerancePx` e `trimStationaryTail` in `tools/shapes/line-snap.js` e rimossi i vecchi file `ink-calibration.js` e `render/post-smoothing.js`.",
        "**Rendering live incrementale unificato (`drawIncrementalBatch`) & fedeltà grezza a `0%` (`stroke-renderer.js`, `tool-shared.js`, `ink.js`, `prediction.js`, `desktop.js`, `ios.js`, `android.js`, `pressure-preview.js`)**:",
        "Unificato il rendering live su tutte le piattaforme su **`drawIncrementalBatch` lineare puro** (nessuna curva di post-smoothing né ridisegno continuo ad ogni frame durante la scrittura, disattivando `useContinuousRibbon` e `redrawActiveStrokeOnOverlay`), spostando tutte le curve post-tratto al termine della scrittura.",
        "Ripristinata la vera fedeltà grezza a **`0%`**: deduplica pura in distanza adattiva allo zoom (`shouldDiscardDedupPoint` senza mai mutare XY via centroide), `timeStamp` preservato su `points[0]` e `smoothedPoint`, `landingStabilizePx` disattivato sotto `0.5%`, `prediction.js` lineare sotto `0.5%` e calibrazione più graduale sulla rampa `1..100%` di `live-stabilizer.js` (fix anche di `pressure-preview.js` con passaggio di `stabilization` e `lazyString`).",
        "**Fase 1: `Arrotondamento post-tratto` a `0` di default, classificatore `11 px`, velocità su `captureScale` & cache Worker (`toolbar-settings.js`, `toolbar.html`, `state.js`, `sync-helpers.js`, `post-smoothing.js`, `stroke-bitmap-core.js`)**:",
        "Impostato il default di `smoothing` a **`0`** in Fase 1, portata a **`11.0 px`** la corda di `classifyStrokeIntent` per resistere al jitter `120/240 Hz`, normalizzata la velocità sui segmenti sparsi per `captureScale` e serializzato/ripristinato `_postSmoothCache` tra main thread e Web Worker in `stroke-bitmap-core.js`.",
        "**Documentazione, Regole & Release `v0.5.10` (`ALGORITMO_SCRITTURA.md`, `AGENTS.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Ristrutturato `ALGORITMO_SCRITTURA.md` con panoramica iniziale del flusso e mappa file, separando in sezioni dedicate la lettura dei dati grezzi, i tre livelli di filtraggio geometrico, la normalizzazione pressione/inchiostro (tratti leggeri e pesanti) e la guida rapida per modifiche future; aggiunta in `AGENTS.md` la regola obbligatoria di lettura e aggiornamento di `ALGORITMO_SCRITTURA.md` a ogni intervento sulla pipeline di scrittura.",
        "Migrati/ampliati i test unitari nei nuovi moduli e allineata la versione `0.5.10` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.9",
      "date": "2026-12-07",
      "items": [
        "**Opacità predefinita `100%` su Penna, livello uniforme Evidenziatore & Scribble disabilitato (`toolbar-settings.js`, `sync-helpers.js`, `highlighter-layer.js`, `render.js`, `stroke-renderer.js`, `ink.js`, `scribble.js`)**:",
        "Portata al `100%` (`1.0`) l'opacità predefinita di `Penna` (`marker`, lasciando regolabile lo slider per eventuale trasparenza ed evitando il passaggio sul canvas offscreen `_strokeScratchCanvas` nei tratti standard), mantenendo trasparente l'`Evidenziatore` (`0.35`).",
        "Introdotto il livello offscreen unificato dell'evidenziatore (`computeHighlighterLayerParams`, `acquireClearedHighlighterLayer`, `_drawUnifiedHighlighterPass` e recompositing del `dirtyRect` in `ink.js`): più passate sovrapposte sullo stesso punto con l'`Evidenziatore` mantengono densità e colore uniformi sotto i tratti di scrittura senza inscurirsi, mentre `Penna`, `Stilografica` e `Matita` conservano il naturale inscurimento alle intersezioni quando usate con opacità ridotta o grana grafite.",
        "Disabilitato lo *scribble-to-erase* su `highlighter` (`isScribbleAllowedForTool`) così evidenziare con tratti rapidi avanti e indietro evidenzia regolarmente invece di attivare la cancellazione.",
        "**Documentazione & Release `v0.5.9` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.9` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.8",
      "date": "2026-12-07",
      "items": [
        "**Windows Ink hardware (`DelegatedInkTrailPresenter`) & raccolta sub-frame `pointerrawupdate` (`delegated-ink.js`, `raw-pointer-helpers.js`, `prediction.js`, `desktop.js`, `dispatcher.js`, `ink.js`, `tool-shared.js`, `pages.js`)**:",
        "Integrata la W3C **Delegated Ink Trail API** (`navigator.ink.requestPresenter`) sul profilo `desktopProfile` (Edge / Chrome / WebView2 Tauri su Windows, **Surface Go 1** incluso): acquisizione lazy non bloccante su `pointerdown`, passaggio diretto al compositore Windows Ink dell'evento trusted con colore effettivo/trasparenza/diametro scalato allo zoom e sospensione automatica del ridisegno software su `.prediction-canvas` quando il presenter OS è attivo (con fallback trasparente alla predizione software se `navigator.ink` non è supportato, è ancora in avvio o è attivo l'effetto cordino).",
        "Attivato il listener passivo `pointerrawupdate` in `dispatcher.js` per aggiornare la punta sul presenter OS in sub-frame a `120–240 Hz` e accodare i campioni nel buffer `rAF`, con deduplica automatica rispetto a `pointermove` (`filterUnseenPointerMoveEvents`) per evitare campioni doppi o persi.",
        "Mantenuta invariata l'opacità predefinita `0.9` di `Penna` (`marker`) per preservare l'effetto realistico di scurimento alle intersezioni tra tratti.",
        "**Documentazione & Release `v0.5.8` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.8` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.7",
      "date": "2026-12-07",
      "items": [
        "**Riduzione tetto massimo ed estensione sensibilità ai minimi per Stabilizzazione live e Post-Scrittura (`ink-calibration.js`, `stroke-geometry.js`, `post-smoothing.js`, `ios.js`)**:",
        "**Stabilizzazione Live (`1..100`)**: ridotto il range massimo sopra il `60%` per evitare deformazioni e impastamento delle lettere anche al `100%` (`minCutoff` ora da `~47 Hz` a `1.35 Hz` invece di `0.45 Hz`, `beta` minimo `0.020` invece di `0.0048`, `fastSlope` residuo fino al `100%`, `lazyRadius` `0.05..13.5 px / zoom`), allargando la sensibilità fine nella fascia bassa (`1..40%`) e abbassando ulteriormente `baseDeadzone` (`0..0.28 px`), `restDeadzone` iniziale (`~0.001 px` a `1%`, curva Hill `k = 0.15`) e il gradino `minDeadzonePx` su iOS (`ios.js`).",
        "**Post-Gaussiano & Scrittura (`1..100`)**: spostato verso il basso il range di `buildGaussianSmoothedPoints` e `fitHybridGoodNotesStroke` (`Scrittura`) per non deformare i caratteri piccoli: `sigmaArc` ridotto da `14.4 px` a `0.90..8.50 px` (supporto kernel `3.3σ` così anche i tratti radi a `60 Hz` mantengono i vicini attivi), `maxShift` ridotto a `0.02..2.50 px` (invece di `5.80 px`), `blend` contenuto a `<= 0.82`, seconda passata gaussiana spostata oltre `78%`, guardia angoli/cuspidi ristretta su corda di `8 px` (`minLeg > 5 px`) e `fitHybridGoodNotesStroke` con tolleranza `0.025..1.20 px`, pre-pulizia più lieve e `cornerCos >= 0.06` fino al `100%`.",
        "**Documentazione & Release `v0.5.7` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.7` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.6",
      "date": "2026-12-06",
      "items": [
        "**Ricalibrazione graduale `0 → 1 → 100` dei filtri Live e Post-Scrittura (`ink-calibration.js`, `stroke-geometry.js`, `post-smoothing.js`)**:",
        "**Stabilizzatore Live (`1..100`)**: rimosso il salto iniziale a `live = 1` portando `minCutoff` a partire quasi trasparente (`~31 Hz` a `1%` fino a `0.45 Hz` a `100%`, `beta 1.15 → 0.0048`) e scalando sia `lazyRadius` (`0.15..16.0 px / zoom`) sia `restDeadzone` con curva dolce ad S (Hill, pressoché zero a `live = 1..5`), così `live = 1..15` non mangia più dettagli minuti né angoli di scrittura.",
        "**Filtri Post-Tratto (`1..100`)**: eliminati tutti i pavimenti fissi che alteravano le linee già a `post = 5`:",
        "`computeCurveWeight` (Catmull-Rom) passa da `0.06` (`post = 1`) a `1.0` anziché saltare subito a `0.86`;",
        "`buildGaussianSmoothedPoints` e `computeRelaxWeight` partono vicino a zero (`sigmaArc` da `0.6 px`, `blend` da `~3%`, `maxShift` da `0.05 px`);",
        "`fitHybridGoodNotesStroke` (**Scrittura**) e `fitPolynomialStroke` (**Disegno / Automatico**) rimuovono i minimi fissi su pre-pulizia e tolleranza (`maxErrorPx` da `~0.04 px`, `maxErrThreshold` da `~0.06 px` invece di `1.50 px` fisso), aggiungendo la guardia anti-Runge sul grado Chebyshev sugli span corti (`m <= floor((n-3)/2)`) ed evitando suddivisioni ridondanti sui tratti lineari (`dim = 0`).",
        "**Documentazione & Release `v0.5.6` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.6` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.5",
      "date": "2026-12-06",
      "items": [
        "**Stabilizzatore live continuo (`1..100`) & nuovo toggle opzionale «Effetto cordino (Disegno)» (`ink-calibration.js`, `tool-shared.js`, `ink.js`, `toolbar.html`, `toolbar.js`, `toolbar-settings.js`, `ui-bindings.js`, `editor.js`, `state.js`, `sync-helpers.js`)**:",
        "Sostituite nel filtro live **One Euro Filter 2D** le 3 fasce artificiali (`precision` / `balanced` / `calligraphic`) con un'unica **curva continua $C^\\infty$ su `1..100`** (mantenendo il **bypass puro 1:1 a `0%`**) e rimossi i parametri morti residui, per garantire scrittura sempre naturale senza tagli di lettere né scatti.",
        "Aggiunto nel popover strumento il toggle per-strumento **Effetto cordino (Disegno)** (`#lazyStringToggle`, disattivato di default e sincronizzato via Cloud Sync): quando abilitato attiva un vero cordino virtuale O(1) (`lazyRadius` scalato con lo slider e lo zoom), sospende la preview predittiva davanti alla punta per evitare sfarfallii e completa dolcemente la coda residua al sollevamento dello stilo (`flushTail`) in base alla velocità reale d'uscita (raccordo curvo tangente ad arco sugli stacchi rapidi, nessuna chiusura su pause o micro-uncini da fermo).",
        "**Documentazione & Release `v0.5.5` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.5` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.4",
      "date": "2026-12-06",
      "items": [
        "**Filtri post-tratto separati per scopo (`auto` / `hybrid` / `polynomial`) & rilevamento automatico scrittura/disegno (`post-smoothing.js`, `stroke-geometry.js`, `toolbar.html`, `toolbar-settings.js`, `state.js`, `ink.js`, `render.worker.js`, `serialization*.js`, `sync-helpers.js`)**:",
        "Riorganizzato il selettore `#smoothingAlgoSelect` su tre strategie orientate all'uso reale con nuovo default **Automatico (Ibrido)** (`'auto'`):",
        "**`auto` — Automatico (Ibrido)** *(default)*: classificatore geometrico O(n) a zero allocazioni (`classifyStrokeIntent`) che instrada automaticamente i tratti compatti/articolati (scrittura e corsivo) al filtro morbido **Scrittura** e gli archi/linee ampie e sinuose al filtro **Disegno (Fluido)**.",
        "**`hybrid` — Scrittura**: filtro delicato e fedele per lettere ed occhielli stretti (tolleranza Bézier contenuta fino a `~1.93 px` invece di `4.55 px`, protezione cuspidi su `5 px` e pre-pulizia calibrata sulla velocità). Migrazione automatica trasparente dal valore legacy `'gaussian'` a `'hybrid'` in toolbar, mantenendo compatibilità di deserializzazione/Cloud Sync.",
        "**`polynomial` — Disegno (Fluido)**: interpolazione polinomiale ortogonale di Chebyshev (`deg 3..5`) stile vettoriale per curve da tavoletta grafica con protezione spigoli e split ricorsivo di sicurezza.",
        "Eliminate le discontinuità a scaglioni (`0.35 / 0.65`) in `computeRelaxWeight`, `buildGaussianSmoothedPoints` e `post-smoothing.js`, sostituite con curve matematiche continue su tutto l'intervallo `0..100`.",
        "Aggiunta gestione adattiva della velocità reale (`pt.speed`): densificazione con raccordo curvo *Centripetal Catmull-Rom* sui segmenti radi e veloci (`60 Hz`, nessuna corda piatta) e micro-pulizia adattata sui tratti lenti tremolanti.",
        "**Documentazione & Release `v0.5.4` (`ALGORITMO_SCRITTURA.md`, `package.json`, `scripts/sync-release.mjs`)**:",
        "Aggiornata la documentazione tecnica in `ALGORITMO_SCRITTURA.md` e sincronizzata la versione `0.5.4` su Web e Desktop Tauri."
      ]
    },
    {
      "version": "0.5.3",
      "date": "2026-12-06",
      "items": [
        "**Protezione totale di forme geometriche, frecce e simboli da deformazioni post-tratto (`shapes.js`, `shape-preview.js`, `geometric-shapes.js`, `arrow-recognition.js`)**:",
        "Impostato esplicitamente `smoothing: 0` (con invalidazione cache) su tutte le forme e simboli agganciati/riconosciuti (cerchi, ellissi, rettangoli, triangoli, linee raddrizzate, evidenziatore, simboli matematici/lettere greche e tutte le varianti di frecce a 1/2/3 tratti e `⇒`), nonché sull'anteprima live `shape-preview.js`, bypassando completamente i filtri post-tratto e le suddivisioni *Catmull-Rom* (addio effetto \"geoide\" sui cerchi, spigoli arrotondati o punte freccia smussate/arretrate).",
        "Aumentata la densità adattiva di cerchi ed ellissi riconosciuti da `48` a `96–128` punti proporzionali al perimetro (`computeCircleCurveSteps`) per mantenerli perfettamente circolari anche in forte zoom-in.",
        "Aggiornato `arrow-recognition.js` (`findArrowTipTarget`, `findThreeStrokeArrowTarget`, `findImplicationArrowTarget`) per leggere la curva visibile effettiva da `_postSmoothCache` ed evitare doppie passate gaussiane su aste già smussate, centrando con precisione la punta `>` sull'estremità e tangente d'uscita dell'asta.",
        "**Allineamento automatico versioni prima dei test e build CI (`.github/workflows/desktop-release.yml`, `.github/workflows/release.yml`, `tauri-ipc-contract.test.js`)**:",
        "Aggiunto lo step `npm run version:sync` (`scripts/sync-release.mjs`) subito dopo `npm ci` in entrambi i workflow GitHub, così `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` e `src/shared/release/release-info.js` risultano sempre allineati alla versione di `package.json` prima dei test unitari e della build."
      ]
    },
    {
      "version": "0.5.2",
      "date": "2026-12-06",
      "items": [
        "**Nomi descrittivi dei filtri post-tratto senza riferimenti ad app esterne (`toolbar.html`, `post-smoothing.js`, `ALGORITMO_SCRITTURA.md`)**:",
        "Sostituite nel selettore `#smoothingAlgoSelect` e nei tooltip dello strumento le etichette dei tre metodi di arrotondamento con voci sintetiche orientate all'uso reale: **Scrittura (Ibrido)**, **Tratto naturale** e **Disegno (Fluido)**.",
        "Aggiornato `ALGORITMO_SCRITTURA.md` rimuovendo i nomi di applicazioni terze dalla descrizione degli algoritmi."
      ]
    },
    {
      "version": "0.5.1",
      "date": "2026-12-06",
      "items": [
        "**Nuovo stabilizzatore live One Euro 2D isotropico & bypass puro a `0%` (`ink-calibration.js`, `capabilities.js`, `pointer-utils.js`, `stroke-geometry.js`, `ink.js`, `ios.js`)**:",
        "Sostituito il filtro live causale con il **One Euro Filter 2D isotropico** O(1) (discretizzazione continua esatta **First-Order Hold (FOH)** su rampa lineare, boost velocità rapida `fastSlope > 140 px/s` e derivata vettoriale `(edx, edy)`), che abbatte le ondulazioni sulle linee oblique lente (es. Surface Go 1 / MPP) preservando gli angoli netti (`L`, `V`) e garantendo invarianza sub-pixel tra `60/120/240 Hz`.",
        "Resa **indipendente dallo zoom** la deduplica dei punti coalesced (`getAdaptiveDedupMinDistPx` in `0.28..0.68 px` pagina) con compattazione a **media pesata a centroide locale** (`mergeLocalCentroidPoint`, `_clusterCount`), così scrivere in zoom-out riduce il carico CPU senza cancellare dettagli visibili facendo zoom-in.",
        "Ripristinato il **bypass puro 1:1 a `0%`**: a `Stabilizzazione live = 0` e `Arrotondamento post-tratto = 0`, l'app disegna il segnale grezzo senza smorzatori nascosti, senza filtri post-tratto e senza suddivisioni *Catmull-Rom* (`computeSegmentSteps = 1`, `computeCurveWeight = 0`).",
        "Aggiunta la guardia combinata punti/pixel anche su `iosProfile` (`redrawActiveMaxPoints: 480`, `redrawActiveMaxPixels: 2_400_000`) per proteggere la fluidità ad alto zoom su iPad.",
        "**3 algoritmi di arrotondamento post-tratto in Web Worker & selettore per-strumento (`post-smoothing.js`, `render.worker.js`, `render-worker-client.js`, `stroke-renderer.js`, `stroke-cache.js`, `toolbar.*`, `toolbar-settings.js`, `sync-helpers.js`, `serialization*.js`)**:",
        "Introdotto `post-smoothing.js` con tre strategie non distruttive selezionabili da `#smoothingAlgoSelect` nel popover strumento (salvate per singolo strumento, serializzate negli stroke e sincronizzate in Cloud Sync):",
        "**Scrittura (Ibrido)** (`'hybrid'`, default): rilevazione cuspidi + fitting ai minimi quadrati con **Cubiche di Bézier** (algoritmo Philip Schneider) per curve pulite fino al `400%` di zoom senza arrotondare angoli reali.",
        "**Tratto naturale** (`'gaussian'`): ricampionamento segmenti radi + convoluzione gaussiana spazio-temporale con compensazione `captureScale` per tratti disegnati in zoom-out.",
        "**Disegno (Fluido)** (`'polynomial'`): fitting polinomiale parametrico ortogonale (Chebyshev grado `2–5`) con vincolo agli estremi e split ricorsivo sull'errore massimo residuo.",
        "Esecuzione asincrona in background nel Web Worker (`render.worker.js`, messaggio `smoothStroke`, attiva anche senza `OffscreenCanvas`) al rilascio della penna con risposta visiva immediata e aggiornamento silenzioso del solo dirty-bbox (e layer HD se attivo).",
        "**Chiarezza UI e documentazione (`toolbar.html`, `ALGORITMO_SCRITTURA.md`)**:",
        "Rinominata la checkbox *Adattamento pressione* in **Auto-range pressione stilo** con descrizione esplicita del comportamento per iPad/Apple Pencil rispetto a Surface/PC 1:1.",
        "Aggiornato `ALGORITMO_SCRITTURA.md` e allineata la release Web/Desktop alla **`v0.5.1`**."
      ]
    },
    {
      "version": "0.5.0",
      "date": "2026-12-06",
      "items": [
        "**Nuova architettura degli algoritmi di scrittura & documentazione tecnica (`ALGORITMO_SCRITTURA.md`, `ink.js`, `ink-calibration.js`, `prediction.js`, `capabilities.js`, `stroke-geometry.js`, `app-settings.js`, `toolbar.*`)**:",
        "Consolidata e documentata in `ALGORITMO_SCRITTURA.md` l'intera pipeline di scrittura v0.5.0: acquisizione `coalesced` e coordinate su pool zero-GC, deduplica adattiva su pixel fisici (`zoom × DPR`), normalizzazione spazio-temporale $\\tau$ per penne/schermi a `60/120/240 Hz`, orizzonte predittivo cinematico dinamico su `frameMedianDtMs`, stabilizzazione live a 4 scaglioni (`bypass` a `0%` con smorzamento sotto `140 px/s`, `precision`, `balanced`, `calligraphic`), arrotondamento post-tratto gaussiano + *Centripetal Catmull-Rom* sempre attivo, gestione **Adattamento pressione** (`#adaptivePressureToggle`) e profili dedicati per Windows/Surface, iPadOS e Android.",
        "Avanzata la versione dell'applicazione Web e Desktop Tauri alla **`v0.5.0`** (`package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src/shared/release/release-info.js`)."
      ]
    },
    {
      "version": "0.4.1",
      "date": "2026-12-06",
      "items": [
        "**Curve continue sempre attive (addio linee spezzate su Surface / 60Hz) (`stroke-geometry.js`, `ink-ribbon.js`, `ink-calibration.js`, `desktop.js`, `tool-shared.js`)**:",
        "Resa sempre attiva la continuità geometrica *Centripetal Catmull-Rom* ($\\alpha = 0.5$) indipendentemente dallo slider **Arrotondamento post-tratto** (`computeCurveWeight` in fascia `0.86–1.00`, `prepareSegmentCurve` sempre curvo oltre `1e-4` e suddivisione `computeSegmentSteps` fino a `2–6` step per segmento), così anche con filtri a `0` i micro-tremori naturali vengono collegati da raccordi curvi anziché spezzate poligonali.",
        "Abilitato sul profilo Windows/Surface (`desktopProfile`) il ridisegno live del nastro continuo su dirty-bbox (`redrawActiveStrokeOnOverlay: true`, limitato a `redrawActiveMaxPoints: 550` per proteggere la CPU del Surface Go 1), `nibTangentMinSpanPx: 5` e la rimozione del cap a 3 suddivisioni, abbassando la soglia spine in `ink-ribbon.js` a `0.40 px`.",
        "Affinato il filtro di pausa stazionaria nello stabilizzatore (`createStrokeStabilizer`) per non scartare i passi progressivi delle curve strette sotto `1.38 px` mantenendo invariato lo zero-tremolio a punta ferma, e reso più selettivo il blocco angoli in `buildGaussianSmoothedPoints` (`minLeg > 6.5 px`, `cornerCosLimit` ristretto) per armonizzare senza spigoli i tratti corsivi lasciando nitidi gli angoli reali (`L`, `V`).",
        "**Ottimizzazione anti-lag e zero-GC per Surface Go 1 (`ink-ribbon.js`, `desktop.js`, `stroke-geometry.js`, `tool-shared.js`)**:",
        "Convertito `fillContinuousInkRibbon` su buffer tipizzati riutilizzabili (`Float64Array` per spine, tangenti, contorni sinistro/destro e giunti `sharpCaps` + tabelle `cos`/`sin` precalcolate) eliminando le allocazioni di oggetti per ogni frame durante il disegno live e il re-rendering pagina.",
        "Introdotto il limite combinato punti/area sporca per il ridisegno live su profilo desktop/Surface (`redrawActiveMaxPoints: 220`, `redrawActiveMaxPixels: 1_200_000`) tramite `shouldRedrawActiveStrokeOverlay`, con passaggio permanente (`sticky`) al disegno incrementale per tratti molto lunghi o molto ingranditi.",
        "**Normalizzazione spazio-temporale dei filtri penna (`ink-calibration.js`, `stroke-geometry.js`, `ink-calibration.test.js`, `stroke-geometry.test.js`)**:",
        "Sostituito il peso a indice fisso nello stabilizzatore live (`createStrokeStabilizer`, `getStabilizerParams`) con un ring buffer causale preallocato da 16 slot a ricampionamento continuo su nodi fisici adimensionali $\\tau$ ($\\Delta s / \\sigma_s$ e $\\Delta t / \\sigma_t$, zero GC), rendendo uniforme lo smussamento su penne a `60 Hz` (Surface Go 1), `120 Hz` e `240 Hz` senza introdurre ritardo elastico o tagliare le micro-curve lente.",
        "Convertito il filtro gaussiano post-tratto (`buildGaussianSmoothedPoints`) a convoluzione continua su lunghezza d'arco fisica ($\\Delta s$, con integrazione $\\Delta t$ quando disponibile nei punti) e quadratura trapezoidale su buffer `Float64Array` riutilizzabili, estendendo la guardia angoli su corda fisica di `12 px` per mantenere nitidi gli angoli (`L`, `V`) anche a `240 Hz`.",
        "**Predizione dinamica su refresh reale, deduplica su pixel fisici e stabilizzazione a 4 scaglioni (`prediction.js`, `capabilities.js`, `ink.js`, `ink-calibration.js`, `app-settings.js`, `pointer-utils.js`, `toolbar.*`, `ui-bindings.js`)**:",
        "Introdotto l'orizzonte predittivo cinematico dinamico (`computeDynamicPredictionHorizonMs`) adattato al frame rate reale dello schermo (`frameMedianDtMs`: ~`14.7 ms` a `60 Hz`, ~`7.3 ms` a `120 Hz`) con leggera compensazione nella fascia alta dello stabilizzatore.",
        "Aggiornata la deduplica `getAdaptiveDedupMinDistPx` sul prodotto `zoom × DPR` reale dello schermo per scartare punti ridondanti sullo stesso pixel fisico (leggerezza in zoom-out / dispositivi datati) preservando i micro-dettagli su zoom elevato, display HiDPI e `120/240 Hz`.",
        "Aggiunta l'opzione **Adattamento pressione** (`adaptivePressure` in `app-settings.js`) nel popover degli strumenti di scrittura per attivare o disattivare in tempo reale lo stretching min/max runtime sullo stilo (risposta fissa 1:1 su Surface/PC quando disattivata).",
        "Riorganizzato lo stabilizzatore live su 4 scaglioni O(1): **`0%` (`bypass`)** 1:1 a velocità normale con lieve smorzamento anti-tremolio solo sotto `140 px/s`, **`1–30%` (`precision`)**, **`31–65%` (`balanced`)** e **`66–100%` (`calligraphic`)** con smorzamento elastico tempo-normalizzato per linee e curve molto stabili vicino al `100%`."
      ]
    },
    {
      "version": "0.4.0",
      "date": "2026-12-05",
      "items": [
        "**Fix scomparsa forme riconosciute ad alto zoom (`src/notebook/tools/shapes/shapes.js`)**:",
        "Aggiornato `finalizePendingShape()` per disegnare la forma confermata (triangolo, rettangolo, cerchio, ellisse o linea hold-to-snap) anche sul layer HD ritagliato `_hdCtx`/`_hdRegion` oltre che sul canvas base, risolvendo correttamente `inkDark` tramite `isPaperDark(...)` ed evitando che la forma sparisca al rilascio fino al successivo zoom in/out.",
        "**Maniglie laterali sul riquadro Lazo per allungare e schiacciare (`selection-shape-edit.js`, `lasso-overlay.js`, `lazo.js`, `selection-shape-edit.test.js`)**:",
        "Aggiunte le 4 maniglie centrali sui lati (`n`, `s`, `e`, `w`) lungo il riquadro di selezione del Lazo (con cursori direzionali `ns-resize` / `ew-resize` e indicatori a barra orientata distinti da angoli, vertici e rotazione).",
        "Introdotto lo stiramento/schiacciamento mono-asse `computeAxisScaleFromEdge` rispetto al lato opposto con clamping di sicurezza ai bordi pagina e dimensione minima, più test unitari dedicati.",
        "**Gestione unificata della versione tra build Web e Desktop (`package.json`, `scripts/sync-release.mjs`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `package-lock.json`, `.github/workflows/desktop-release.yml`)**:",
        "Reso `package.json` l'unico punto di verità per la versione dell'intera app e rimosso `--bump` automatico da `npm run build` (mantenendo i comandi espliciti `npm run version:sync` e `npm run version:bump`), così le build locali per Firebase non avanzano la versione ad ogni compilazione.",
        "Esteso `scripts/sync-release.mjs` per propagare automaticamente la versione corrente in `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` e `src/shared/release/release-info.js`, allineando tutti i manifest alla nuova base pulita **`v0.4.0`**.",
        "Aggiornato `.github/workflows/desktop-release.yml` affinché l'avvio manuale senza tag esplicito ricavi automaticamente il tag di release da `package.json` (`v<versione>`), con nuovi test di coerenza in `release-info.test.js` e `tauri-ipc-contract.test.js`."
      ]
    },
    {
      "version": "0.3.31",
      "date": "2026-12-05",
      "items": [
        "**Fix pagine nere in zoom-out spinto e pool dinamico multi-pagina (`page-pool.js`, `page-pool-helpers.js`, `page-pool-helpers.test.js`, `transform.js`, `gestures.js`, `pages.js`, `src/style.css`)**:",
        "Rimossi `will-change: transform` permanente su `#canvasContainer` (ora applicato solo in movimento sopra il 70% di zoom) e `border-radius` diretti sui singoli `<canvas>` (`.page-canvas`, `.overlay-canvas`, `.prediction-canvas`) per prevenire il blackout del compositore GPU su Chromium/Edge (es. Surface Go 1 Intel HD) durante zoom-out spinti fino al `25%`.",
        "Aggiunto ridimensionamento adattivo del DPR bitmap e dell'overlay sotto `scale < 0.85` (`computePoolTargetDpr`, `computePoolOverlayDpr`) e pool dinamico fino a `12` slot leggeri (`computeNeededPoolPages`) così tutte le pagine visibili in zoom-out restano disegnate e nitide, liberando automaticamente i buffer extra al ritorno verso il `100%`.",
        "**Sensibilità pressione lieve per «Penna» e contrasto sfioramento su Surface/Stilo (`ink-calibration.js`, `app-settings.js`, `settings-modal.html`, `ink-calibration.test.js`)**:",
        "Aggiunta una curva di pressione delicata per lo strumento `Penna` (`marker`) che parte molto sottile allo sfioro del vetro, converge vicino allo spessore nominale (`~0,95x–1,0x`) alla pressione di scrittura normale e cresce leggermente fino a `~1,22x` sotto spinta decisa senza effetto calligrafico.",
        "Aggiornati i default e la migrazione automatica di `Tratto leggero` (`14`) e `Curva pressione` (`34`) con pavimento interno a `0,18 px` per ampliare nettamente lo stacco visivo tra sfioramento leggero e scrittura normale anche con `Stilografica`.",
        "**Riallineamento `package-lock.json` per `npm ci` in CI (`package-lock.json`, `scripts/sync-release.mjs`, `release-info.test.js`)**:",
        "Rigenerato `package-lock.json` sincronizzato con tutte le dipendenze correnti di `package.json` (inclusi `@tauri-apps/cli`, `@tauri-apps/plugin-dialog`, `@tauri-apps/plugin-opener`, `pdf-lib`, `eslint`, `@firebase/eslint-plugin-security-rules` e `vite-plugin-pwa`) per risolvere il fallimento `EUSAGE` di `npm ci` su GitHub Actions.",
        "Esteso `scripts/sync-release.mjs` affinché i bump di versione aggiornino automaticamente anche la versione root in `package-lock.json`, con relativo unit test in `release-info.test.js`."
      ]
    },
    {
      "version": "0.3.30",
      "date": "2026-12-05",
      "items": [
        "**Fix trasversali di input, predizione e rastremazione penna (`dispatcher.js`, `pointer-cancel-helpers.js`, `ink.js`, `prediction.js`, `stroke-renderer.js`)**:",
        "Gestito in modo sicuro l'evento `pointercancel` tramite `handlePointerCancel`: scarta senza salvare i tratti accidentali (`touch`, `lasso`, forme pendenti, `scribble` o micro-tocchi penna brevi interrotti da palm rejection, Scribble o gesture di sistema su iPadOS/Android) preservando invece la coerenza di `pushHistory()` per cancellazioni, testo o tratti penna lunghi già consolidati.",
        "Sbloccato il bridge predittivo in attesa di `requestAnimationFrame` anche su iOS e Android (rimosso il vincolo esclusivo desktop in `ink.js`) e aggiunta la predizione cinematica leggera a 1 frame di fallback quando `getPredictedEvents()` non è disponibile o restituisce array vuoto, disegnando la coda predittiva con raccordi quadratici e rastremazione progressiva della punta.",
        "Sostituita la rastremazione statica di uscita in `stroke-renderer.js` (`computeDynamicExitTaper`) con un tapering dinamico guidato da velocità di sollevamento e calo pressione finale (stacco rapido -> punta affilata, sosta in pressione -> punta piena).",
        "Soppressa l'apertura accidentale del menu contestuale `#pasteContextMenu` su eventi `contextmenu` generati da tasto laterale stilo (S Pen / Surface), penna attiva o finestra di cooldown subito dopo scrittura/cancellazione.",
        "**Parità profilo Android per tablet e stilo attivi (`android.js`, `stroke-cleaners.js`, `ios.js`, `geometric-shapes.js`, `page-pool.js`, `profiles.test.js`)**:",
        "Attivati su `androidProfile` il rendering a nastro continuo (`useContinuousRibbon: true`, `smoothPressurePass: true`, `nibTangentMinSpanPx: 5`), la deduplica sub-pixel per stili 240/360 Hz (`dedupCoalescedMinDistPx: 0.85`), la stabilizzazione di atterraggio (`landingStabilizePx: 2.0`), la cattura filtrata di `pointerup` e i pulitori conservativi di estremità (`cleanAndroidReleasePoints`, `cleanAndroidLinePoints`, `cleanAndroidShapePoints`).",
        "Sbloccati i cap HiDPI per tablet Android (`maxOverlayDpr: 2.5`, `maxZoomDprBoost: 1.65`, `maxRenderDpr: 3.6`, `scratchMaxDim: 3200`) aggiornando `page-pool.js` per usare uniformemente `maxOverlayDpr` del profilo, e attivato il riconoscimento forme orientate `ios-istraw-rdp` in `geometric-shapes.js` anche su Android."
      ]
    },
    {
      "version": "0.3.29",
      "date": "2026-12-05",
      "items": [
        "**Zoom HD ritagliato stile OneNote oltre il 150% (`hd-zoom.js`, `hd-zoom-helpers.js`, `hd-zoom-helpers.test.js`, `paper-background.js`, `render.js`, `page-pool.js`, `ink.js`, `tool-shared.js`, `canvas-overlay.js`, `gestures.js`, `pages.js`, `style.css`)**:",
        "Introdotta la ri-vettorializzazione progressiva della sola porzione visibile del foglio (+22% buffer di scorrimento) sul layer `.hd-page-canvas` per zoom `> 150%` fino al `400%` (DPR fino a `6.0x`, con tetto pixel/dimensione sicuro per Surface Go 1 e iPad), mantenendo il canvas base sottostante come fallback istantaneo durante pinch e pan rapidi e liberando la memoria HD appena si torna a zoom normale o la pagina esce dallo schermo.",
        "Aggiunti `drawPaperBackgroundVector` per mantenere nitide righe, quadretti, puntini e margini A4 anche al 350%–400% e una superficie live transitoria `.hd-live-canvas` attiva solo durante la scrittura ad alto zoom, con aggiornamento sincronizzato per gomma, testo, lazo e undo/redo.",
        "**Tratto minimo più sottile per stilo di precisione (`desktop.js`, `android.js`, `ios.js`, `profiles.test.js`, `ink-ribbon.js`, `canvas-helpers.js`, `stroke-renderer.js`)**:",
        "Abbassato `minRenderWidthPx` a `0.22 px` su Windows/Desktop (`0.25 px` su Android, `0.30 px` su iOS) e il pavimento raggio in `ink-ribbon.js` a `0.10 px`, estendendo verso il basso i livelli più fini dello slider spessore (`1..3` in `sliderToBaseSize`, invariati `4..25`) mantenendo visibile il micro-punto singolo a tocco piuma."
      ]
    },
    {
      "version": "0.3.28",
      "date": "2026-12-05",
      "items": [
        "**Scomparsa del cursore a pallino al tocco sul foglio (`pen-cursor.js`, `pen-cursor-helpers.js`, `pen-cursor-helpers.test.js`, `dispatcher.js`)**:",
        "Nascosto istantaneamente `#penCursor` al `pointerdown` e durante la scrittura attiva (`isDrawing` / pressione attiva / frame rAF protetto), mantenendo attivo `cursor: none` sul foglio per evitare il ritorno della croce e ripristinando il pallino solo quando il puntatore torna in hover dopo il sollevamento.",
        "**Sblocco micro-variazioni di pressione e zero salto al rilascio su Surface Go 1 (`ink-calibration.js`, `pointer-utils.js`, `desktop.js`, `android.js`, `app-settings.js`, `settings-modal.html`, `ink.js`, `ink-ribbon.js`, `stroke-renderer.js`, `stroke-geometry.js`)**:",
        "Abbassato il pavimento di rendering (`minRenderWidthPx: 0.32 px` su desktop/Surface e `0.36 px` su Android, allineando anche `ink-ribbon.js` e il diametro di `renderStrokeDot`) e aggiornata la curva predefinita (`pressureLight: 32`, `pressureCurve: 14`, con migrazione automatica dei vecchi default non personalizzati) per eliminare la zona piatta sotto pressione `0,01–0,22` e far emergere subito le differenze di tocco leggere.",
        "Rimosso il clamp residuo a `0,02` nello stabilizzatore e nel seed pressione (`0,005`), reso diretto (`1:1`) il tracciamento pressione quando `pressureTauMs === 0` su stili ad alta risoluzione (4096 livelli), ridotta la soglia di deduplica pressione nei punti coalesced (`0,004`) e ammorbidita la rastremazione/smoothing post-tratto al `pointerup` per evitare scatti tra anteprima live e tratto finale."
      ]
    },
    {
      "version": "0.3.27",
      "date": "2026-12-05",
      "items": [
        "**Miglioramento sensibilità pressioni molto leggere e feedback immediato al tocco (`ink-calibration.js`, `capabilities.js`, `desktop.js`, `android.js`, `app-settings.js`, `settings-modal.html`, `ink.js`, `tool-shared.js`, `dispatcher.js`, `stroke-renderer.js`, `pressure-preview.js`)**:",
        "Ridotta la soglia minima di `normalizePenPressure` da `0.02` a `0.005` preservando i livelli sottili iniziali, ed evitato l'appiattimento dei tratti piuma grazie al fade progressivo dell'`effectiveFloor` (`minObs >= 0.045`, sottrazione limitata a `max(raw * 0.65, raw - effectiveFloor)`).",
        "Riconosciute le micro-variazioni di pressione molto leggere (`pMin < 0.18 && spread >= 0.002`) come penne dinamiche in `capabilities.js` e sincronizzato il riquadro di prova pressione (`pressure-preview.js`) con tracker capacità e profilo dispositivo.",
        "Alzato il pavimento visivo `minRenderWidthPx` a `0.5 px` su `desktopProfile` (Surface / Windows) e `androidProfile` (con giunzioni sottili sempre attive), aggiornati i default di curva pressione (`pressureLight: 18`, `pressureCurve: 42`) e aggiunto il rendering immediato del punto iniziale su `overlayCanvas` al `pointerdown` (`beginInkStroke` / `tool-shared.js`) per dare riscontro istantaneo prima dell'uscita dalla deadzone."
      ]
    },
    {
      "version": "0.3.26",
      "date": "2026-12-05",
      "items": [
        "**Cursore a pallino stile OneNote per gli strumenti di scrittura (`pen-cursor.js`, `pen-cursor-helpers.js`, `pen-cursor-helpers.test.js`, `dispatcher.js`, `toolbar.js`, `page-pool.js`, `text.js`, `lazo.js`, `lasso-drag.js`, `floating-menu.js`, `style.css`)**:",
        "Sostituito il cursore `crosshair` sui fogli con un puntino dinamico centrato sulla punta per `Penna`, `Matita`, `Stilografica` ed `Evidenziatore`, aggiornato in `requestAnimationFrame` e accompagnato da `cursor: none` esclusivamente sopra il foglio per evitare doppi cursori.",
        "Dimensione del pallino proporzionale allo spessore impostato sullo strumento attivo (incluso l'evidenziatore più largo) e al livello di zoom corrente con soglia minima leggibile (`4,5 px`); colore pieno adattivo a tema/foglio scuro (traslucido per l'evidenziatore) con micro-bordo a contrasto.",
        "Mantenuto invariato il comportamento per `Gomma` (cerchio tratteggiato, incluso tasto gomma della penna), `Testo`, `Lazo/Selezione`, input `touch` e controlli delle toolbar, con suite di unit test dedicati.",
        "**Riallineamento versioni (`package.json`, `log.md`, `release-info.js`, `tauri.conf.json`, `Cargo.toml`)**:",
        "Allineati i manifest web e Tauri desktop, i metadati di release e il changelog alla versione **`v0.3.26`** (successiva alla `v0.3.25`)."
      ]
    },
    {
      "version": "0.3.25",
      "date": "2026-12-05",
      "items": [
        "**Separazione controlli Stabilizzazione live e Arrotondamento post-tratto (`ink-calibration.js`, `tool-shared.js`, `toolbar-settings.js`, `toolbar.html`, `toolbar.js`, `editor.js`, `ui-bindings.js`, `state.js`, `sync-helpers.js`)**:",
        "Sostituito lo slider unico *Levigatura* nel popover strumento con due controlli indipendenti e salvati per singolo strumento: **Stabilizzazione live** (`#stabilizationSlider`, default `30`) dedicato esclusivamente al filtro spaziale gaussiano leggero anti-tremolio (rimossa la modalità elastica `'strong'` per mantenere sempre zero lag dietro la punta) e **Arrotondamento post-tratto** (`#smoothingSlider`, default `50`) dedicato alla morbidezza delle curve al rilascio della penna (`buildGaussianSmoothedPoints`).",
        "Aggiunta migrazione automatica retrocompatibile per quaderni esistenti (`toolbar-settings.js`), persistenza in Cloud Sync (`sync-helpers.js`) e nuovi unit test (`ink-calibration.test.js`, `toolbar-settings.test.js`, `sync-helpers.test.js`)."
      ]
    },
    {
      "version": "0.3.24",
      "date": "2026-12-05",
      "items": [
        "**Offloading multi-thread con Web Worker + `OffscreenCanvas` (`render.worker.js`, `render-worker-client.js`, `pdf-export.worker.js`, `canvas-factory.js`)**:",
        "Spostata su Web Worker dedicato (`render.worker.js`) la rasterizzazione in background delle cache `ImageBitmap` per i tratti complessi delle pagine adiacenti nel pool e dopo lo zoom (`stroke-cache.js`, `stroke-bitmap-core.js`, `page-pool.js`), con sospensione immediata durante la scrittura attiva (`dispatcher.js`) per proteggere la reattività su **Surface Go 1** e rilascio automatico `ImageBitmap.close()`.",
        "Spostato su Web Worker con `OffscreenCanvas` il rendering progressivo delle miniature reali di Pagina 1 in Libreria (`library-thumbnail.js`, `library-thumbnail-core.js`), con cancellazione rapida su cambi filtro/cartella e fallback trasparente su main thread.",
        "Spostato l'intero export **PDF A4** (`export-pdf.js`, `pdf-export-core.js`, `pdf-export-client.js`) in `pdf-export.worker.js` mantenendo intatti barra di avanzamento, path vettoriali nativi `pdf-lib` e rasterizzazione HD tramite `OffscreenCanvas.convertToBlob`."
      ]
    },
    {
      "version": "0.3.23",
      "date": "2026-12-05",
      "items": [
        "**Nitidezza tratti e riduzione latenza penna su Windows / Desktop (`desktop.js`, `capabilities.js`, `prediction.js`, `page-pool.js`, `ink.js`, `tool-shared.js`)**:",
        "Attivato il nastro continuo singolo (`useContinuousRibbon: true`) e la giunzione sui tratti sottili (`alwaysJoinThinSegments: true`, `jointMinWidthThresholdPx: 0`) nel profilo `desktopProfile` per eliminare i bordi a gradini e pixellati sulle curve sottili, aggiungendo la deduplicazione sub-pixel (`dedupCoalescedMinDistPx: 0.65`) e mantenendo disattivato il ridisegno integrale per-frame su overlay e il cap a `3` step su segmenti `<= 34px` per proteggere le prestazioni di **Surface Go 1**.",
        "Sbloccato il DPR dell'overlay fino a `2.0x` e lo zoom DPR boost a `1.5x` sui display desktop HiDPI (lasciando inalterato `1.5x` nativo su Surface Go 1 a zoom `100%`) con pulizia automatica dei canvas di predizione quando le pagine escono dal pool.",
        "Ripristinata l'inizializzazione on-demand del canvas di predizione (`ensurePredictionCanvas` in `drawPredictions`, finora mai invocata), abilitato il contesto `{ desynchronized: true }` a bassa latenza per Edge WebView2, portata la risoluzione predittiva al DPR nativo (`1.5x`–`2.0x`), innalzato `PREDICTION_ALPHA` a `0.80` e collegati i punti coalesced in attesa di `rAF` per eliminare il distacco visivo tra punta reale e tratto."
      ]
    },
    {
      "version": "0.3.22",
      "date": "2026-12-05",
      "items": [
        "**Fix build macOS Universal e identificativo bundle (`desktop-release.yml`, `tauri.conf.json`, `tauri-ipc-contract.test.js`)**:",
        "Configurato `tauriScript: 'npm run tauri'` (senza `--` finale) in `tauri-apps/tauri-action@v0` per forzare `npm` al posto di `bun.lock` ed evitare il doppio `--` (`tauri build -- --target universal-apple-darwin`) che passava `--target universal-apple-darwin` direttamente a `rustc` invece che a Tauri CLI.",
        "Aggiornato `identifier` in `src-tauri/tauri.conf.json` da `com.inknotestudio.app` a `com.inknotestudio.desktop` per evitare il conflitto con l'estensione `.app` su macOS."
      ]
    },
    {
      "version": "0.3.21",
      "date": "2026-12-04",
      "items": [
        "**Allineamento `package-lock.json` e Node 24 in CI (`package-lock.json`, `.github/workflows/desktop-release.yml`)**:",
        "Rigenerato `package-lock.json` per includere le dipendenze Tauri e `vite-plugin-pwa` richieste da `npm ci` su GitHub Actions.",
        "Aggiornato `node-version` a `'24'` nel workflow desktop per allinearlo ai requisiti `@firebase/*` (`>=24.12.0`)."
      ]
    },
    {
      "version": "0.3.20",
      "date": "2026-12-04",
      "items": [
        "**Fix sintassi YAML nel workflow desktop GitHub Actions (`.github/workflows/desktop-release.yml`, `tauri-ipc-contract.test.js`)**:",
        "Risolto l'errore di parsing YAML alla riga `with:` dovuto agli apici singoli annidati dentro `releaseName`, estraendo la risoluzione del tag nello step `prep` (`steps.prep.outputs.tag`) e aggiungendo una verifica automatica nei test."
      ]
    },
    {
      "version": "0.3.19",
      "date": "2026-12-04",
      "items": [
        "**Setup completo Tauri v2 (`src-tauri/`, `tauri-ipc-contract.test.js`, `.github/workflows/desktop-release.yml`, `package.json`, `.gitignore`)**:",
        "Aggiunta la configurazione nativa completa in `src-tauri/` (`Cargo.toml`, `build.rs`, `src/main.rs`, `src/lib.rs`, `tauri.conf.json`, `capabilities/default.json` e set completo icone `.icns`/`.ico`/`.png` in `src-tauri/icons/`) con i 6 comandi IPC (`desktop_pick_save_path`, `desktop_write_file`, `desktop_open_external_url`, `desktop_oauth_start`, `desktop_oauth_wait`, `desktop_oauth_cancel`), test unitari Rust e verifica automatica del contratto IPC JS↔Rust.",
        "Aggiunta `@tauri-apps/cli` nelle devDependencies (script `npm run tauri`) e la pipeline GitHub Actions `desktop-release.yml` per generare automaticamente gli installer per **Windows** (`.exe`/`.msi`) e **macOS Universal** (Apple Silicon + Intel `.dmg`).",
        "**Predisposizione Auth Google ed Export nativo per app desktop Tauri v2 (`desktop-bridge.js`, `desktop-bridge.test.js`, `desktop-auth-bridge.js`, `desktop-auth-bridge.test.js`, `firebase.js`, `firebase-config-helpers.js`, `export-pdf.js`, `fileManager.js`, `pwa.js`, `sharing-notifications.js`, `sharing-ui.js`, `vite.config.js`, `package.json`)**:",
        "Introdotto il bridge cross-platform `desktop-bridge.js` con rilevamento automatico del runtime Tauri (`__TAURI_INTERNALS__`), salvataggio nativo \"Salva con nome\" per esportazioni **PDF** e backup **`.inknote`** (gestendo l'annullamento senza falsi toast o chiusura del modale) e risoluzione sicura dell'URL web pubblico (`VITE_DESKTOP_AUTH_BRIDGE_URL` / `https://<projectId>.web.app`) anche per i link invito.",
        "Aggiunto il flusso **Desktop Auth Bridge** (`?desktop_auth=1` su browser di sistema + callback loopback `127.0.0.1` + `signInWithCredential`) sia per l'accesso Google sia per l'autorizzazione contatti Google, con validazione rigorosa di porta/state e disattivazione automatica di Service Worker / installazione PWA in Tauri (`build:tauri` e `TAURI_ENV_PLATFORM`)."
      ]
    },
    {
      "version": "0.3.18",
      "date": "2026-12-04",
      "items": [
        "**Toast silenziosi su azioni ovvie in editor, impostazioni e libreria (`lazo.js`, `text.js`, `scribble.js`, `gestures.js`, `pages.js`, `pages-sidebar.js`, `toolbar.js`, `settings-modal.js`, `library.js`)**:",
        "Rimossi i toast ridondanti su azioni sincrone o dal riscontro visivo immediato (selezione/colore/spessore/stile/copia/taglia/incolla/duplica/elimina nel lazo, eliminazione casella testo e scribble, aggiunta/pulizia/eliminazione pagina, toggle riconoscimento forme, dimensione gomma, reset colori foglio, aggiunta/rimozione preferiti, creazione/modifica/spostamento raccolte e quaderni, salvataggio impostazioni, reset pressione e cambio schermo intero).",
        "Mantenute le notifiche solo per operazioni asincrone (sync cloud, backup `.inknote`, esportazione PDF, autenticazione, condivisione), errori, avvisi di blocco/validazione e conferme di eliminazione o duplicazione asincrona."
      ]
    },
    {
      "version": "0.3.17",
      "date": "2026-12-04",
      "items": [
        "**Pulizia overlay e selezione lazo su Undo/Redo dopo spostamento (`history.js`, `history-helpers.js`, `history-helpers.test.js`, `pages.js`)**:",
        "Risolto il bug per cui spostando un oggetto selezionato con il lazo e premendo **Undo**, lo stato di selezione veniva svuotato prima dell'evento `history:restore`, impedendo a `restorePageFromSnapshot()` di eseguire `clearSelection()` e lasciando l'oggetto spostato e la cornice lazo duplicati su `overlayCanvas` fino al clic successivo.",
        "Introdotto l'helper `shouldClearSelectionOnRestore`, posticipato il reset di fallback della selezione dopo `emit('history:restore', ...)` e aggiunta la pulizia esplicita di `clearOverlay(page)` durante il ripristino dello snapshot."
      ]
    },
    {
      "version": "0.3.16",
      "date": "2026-12-04",
      "items": [
        "**Controllo flottante dimensione quaderni e raccolte in Libreria (`library-page.html`, `library.css`, `library.js`, `library-helpers.js`, `library-helpers.test.js`, `app-settings.js`, `types.js`)**:",
        "Aggiunta la barra flottante compatta `#librarySizeBar` nell'angolo inferiore destro della libreria con pulsanti **Riduci (`-`)**, **ripristino rapido Medio (`S`/`M`/`L`)** e **Aumenta (`+`)**, disabilitazione ai limiti e occultamento automatico con libreria vuota, caricamento, selezione multipla o drag-and-drop.",
        "Introdotta la preferenza globale persistita `libraryCardSize` (`'small'` | `'medium'` | `'large'`) con aggiornamento istantaneo del layout senza ricaricare i dati: regolazione colonne su desktop e mobile (`3`/`2`/`1` colonne) con pulsanti cover ridimensionati per evitare sovrapposizioni su 3 colonne mobile, e ridimensionamento proporzionale di miniature, righe e tipografia anche in *Vista Lista*."
      ]
    },
    {
      "version": "0.3.15",
      "date": "2026-12-04",
      "items": [
        "**Opzione miniatura reale della Pagina 1 sulle copertine (`app-settings.js`, `settings-modal.html`, `settings-modal.js`, `db.js`, `library-helpers.js`, `library-thumbnail.js`, `library-cards.js`, `library.js`, `library.css`)**:",
        "Aggiunta la preferenza globale **Mostra miniatura della pagina 1 sulle copertine** in *Impostazioni → Aspetto* (disattivata di default) con anteprima live e persistenza immediata.",
        "Introdotto `loadNotebookFirstPagesFromDB()` e il renderer canvas offscreen con cache LRU in `library-thumbnail.js` per disegnare carta, pattern, margini, tratti e caselle di testo della Pagina 1 dentro copertina con dorso colorato e bordo carta in griglia e vista lista, con aggiornamento automatico su salvataggi, tema chiaro/scuro e import backup.",
        "**Compattazione barra controlli libreria su mobile (`390px`) (`library-page.html`, `library.js`, `library-helpers.js`, `library.css`, `library-helpers.test.js`)**:",
        "Ridotto l'ingombro verticale fisso su schermi stretti (`<640px`) comprimendo breadcrumb su singola riga scorrevole e pulsanti icona compatti per **Cerca**, **Preferiti** e **Ordina e vista**, con pannello apribile su richiesta così la prima riga di quaderni è subito visibile senza occupare spazio inutile."
      ]
    },
    {
      "version": "0.3.14",
      "date": "2026-12-03",
      "items": [
        "**Modifica vertici forme geometriche, rotazione pura e scala ai 4 angoli nel Lazo (`selection-shape-edit.js`, `selection-shape-edit.test.js`, `lasso-overlay.js`, `lasso-overlay.test.js`, `lasso-drag.js`, `lazo.js`, `state.js`)**:",
        "Introdotto il rilevamento geometrico su forme singole selezionate (`line` con 2 estremi, `triangle` con 3 vertici, `rectangle` / `quad` con 4 vertici) con maniglie circolari interattive sui singoli vertici per modificare direttamente la forma mantenendo lati dritti, snap dolce H/V per le linee e aggiornamento live di lunghezza/angolo.",
        "Separata la **rotazione pura** dal ridimensionamento tramite maniglia dedicata a stelo con icona freccia curva (`rotate`), rotazione rigida attorno al centro senza distorsione di proporzioni/dimensioni, snap magnetico morbido ai multipli di `45°` e badge angolare live.",
        "Aggiornata la cornice esterna di selezione a **4 maniglie d'angolo** (`nw`, `ne`, `sw`, `se`) con scala proporzionale dall'angolo opposto senza rotazione involontaria, distanziamento adattivo tra cornice e vertici interni, hit-testing lungo il segmento per le linee e margini dedicati sulla barra flottante `#selectionMenu` (`gap: 18`, `bottomGap: 48`) per non coprire angoli o maniglia di rotazione."
      ]
    },
    {
      "version": "0.3.13",
      "date": "2026-12-03",
      "items": [
        "**Evidenziazione stato attivo su «Tutti locali» / «Tutti cloud» nella modale conflitti sync (`sync-ui.js`, `sync-helpers.js`, `sync-helpers.test.js`)**:",
        "Aggiunto l'helper puro `resolveConflictBulkChoice` e l'evidenziazione visiva con colore attivo (`bg-indigo-600 text-white`, `aria-pressed=\"true\"`) sui pulsanti **Tutti locali** e **Tutti cloud** quando tutte le voci in conflitto risultano selezionate su quella scelta (mantenendo invariata la preselezione automatica basata sull'ultima versione modificata e lasciando neutri entrambi i pulsanti in caso di selezioni miste)."
      ]
    },
    {
      "version": "0.3.12",
      "date": "2026-12-03",
      "items": [
        "**Pattern su tutto il foglio, margini laterali A4 rossi leggeri e tema Dark OneNote più profondo (`paper-pattern-spec.js`, `paper-background.js`, `pages-sidebar.js`, `export-pdf.js`, `pressure-preview.js`, `src/style.css`)**:",
        "Ripristinati righe, quadretti e puntini su tutta la superficie del foglio (`0..794 × 0..1123`).",
        "Sostituita la cornice a 4 lati con **due sole righe verticali laterali sottili** (`0,9 px` a `47 px` dai bordi destro/sinistro) in rosso tenue (`#F5C2C7` in tema chiaro, `#4A262B` in tema scuro) per indicare i margini di stampa A4.",
        "Reso lo sfondo dark più nero stile OneNote (`#131416`) con linee blu (`#1E2D45`) e puntini (`#2E4366`) più discreti e riposanti."
      ]
    },
    {
      "version": "0.3.11",
      "date": "2026-12-03",
      "items": [
        "**Margini interni al foglio e nuova palette Dark stile OneNote (`paper-pattern-spec.js`, `paper-background.js`, `pages-sidebar.js`, `export-pdf.js`, `pressure-preview.js`, `src/style.css`)**:",
        "Ridisegnata la geometria del foglio A4 (`794×1123`) in `paper-pattern-spec.js`: righe, quadretti e punti sono ora contenuti entro margini interni (`47 px` laterali, `49 px` verticali, `28×41` quadretti interi da `25 px`) anziché partire dal perimetro esterno, con cornice dedicata per i margini interni.",
        "Aggiornata la palette predefinita in tema scuro con sfondo stile **OneNote** (`#1B1F27`) e righe/griglia/punti/margini in tonalità di blu (`#2E4366`, `#466494`, `#4C6B9E`), condivisa tra canvas editor, miniature, anteprima colori e PDF scuro.",
        "**Toggle «Mostra margini» nel menu Foglio e in Esporta PDF (`toolbar.html`, `toolbar.css`, `toolbar.js`, `toolbar-settings.js`, `state.js`, `sync-helpers.js`, `history.js`, `history-helpers.js`, `export-pdf.js`)**:",
        "Aggiunta la checkbox **Mostra margini** nel popover *Foglio* (`#pageShowMarginsInput`), persistita per quaderno (`showMargins`), sincronizzata su cloud e Undo/Redo, e riflessa in tempo reale su canvas e sidebar miniature.",
        "Aggiunta l'opzione indipendente **Includi margini** (`#exportPdfIncludeMargins`) nel modale *Esporta PDF* per includere o nascondere vettorialmente i margini interni durante la stampa/esportazione PDF."
      ]
    },
    {
      "version": "0.3.10",
      "date": "2026-12-03",
      "items": [
        "**Chiusura stabile di `#toolConfigPopover` con `autoHideDock` su selezione modalità gomma (`toolbar-hover-preview.js`, `toolbar-hover-preview.test.js`, `toolbar.js`)**:",
        "Introdotto l'helper `canAutoCloseHoverPopover` e il tracciamento dello stato aperto del `<select id=\"eraserModeSelect\">` (`pointerdown`, `mousedown`, `keydown`, `change`, `blur`, `Escape`) affinché l'uscita del puntatore sulle opzioni del menu nativo del browser non chiuda prematuramente `#toolConfigPopover` durante la scelta tra *Tratto intero* e *Raggio puntuale*.",
        "**Gestione completa dei popover e menu contestuali dell'editor con il tasto Indietro (`src/main.js`)**:",
        "Esteso `_dismissTopTransientUI()` per intercettare e chiudere in ordine di priorità anche `#pasteContextMenu` (`isPasteContextMenuOpen`), `#toolConfigPopover` (`isToolConfigPopoverOpen`) e `#shapesPopover` (`isShapesPopoverOpen`) prima di uscire dall'editor verso la libreria.",
        "**Consolidamento `pendingShape` e storico Undo al cambio/spostamento pagina (`src/notebook/editor/pages.js`)**:",
        "Invocata `finalizePendingShape()` prima di cambiare pagina attiva o riordinare le pagine in `_syncActivePageFromViewport()`, `movePage()` e `scrollToPage()`, evitando che la forma pendente venga registrata dopo il cambio di `activePageIndex` saltando `pushHistory()`.",
        "**Aggiornamento report di analisi architetturale e audit (`analisi_architetturale_e_audit_bug_inknote_studio.md`)**:",
        "Aggiornato lo stato delle 5 criticità architetturali, i percorsi post-modularizzazione, la metrica aggiornata dei file più estesi e i 3 nuovi bug individuati e corretti alla versione `v0.3.10`."
      ]
    },
    {
      "version": "0.3.9",
      "date": "2026-12-03",
      "items": [
        "**Pulsanti Annulla/Ripristina più grandi, visibili su temi/fogli scuri e regolabili da Impostazioni (`app-settings.js`, `types.js`, `settings-modal.html`, `settings-modal.js`, `hud-layout.js`, `hud-layout.test.js`, `ui-bindings.js`, `notebook-page.html`, `index.html`, `src/style.css`)**:",
        "Aggiunta la preferenza **Dimensione Annulla / Ripristina** in *Impostazioni → Aspetto* (`Piccolo` `36 px`, `Medio` `44 px` come nuovo default più grande e touch-friendly, `Grande` `52 px`) con anteprima immediata al click, normalizzazione `normalizeUndoRedoSize`, fallback dimensionali `getUndoRedoDimensions` e ricalcolo automatico del posizionamento sicuro nei bordi del viewport.",
        "Migliorato il contrasto di `#undoRedoContainer` soprattutto in tema scuro e su fogli scuri: superficie rialzata (`rgba(36,38,44,0.97)`), bordo luminoso discreto, ombreggiatura dedicata e icone ad alto contrasto (`--ink-text-primary` da attive e miglior leggibilità anche da disabilitate).",
        "**Notifiche toast coerenti con il design system in tema chiaro e scuro (`index.html`, `src/style.css`, `toast.js`, `ui-icons.js`, `ui-icons.test.js`)**:",
        "Sostituite le classi scure/invertite di `#toastNotification` con `.hud-toast`, allineando sfondo (`rgba(255,255,255,0.96)` in chiaro / `rgba(24,25,28,0.96)` in scuro), colore testo (`--ink-text-primary`), bordo hairline (`--ink-border` / `--ink-border-strong`), ombreggiatura (`--ink-elevation-float`), supporto `prefers-reduced-motion` e bordi semantici discreti tramite `data-toast-tone` (`resolveToastTone`).",
        "Invertita la scala cromatica delle icone semantiche dei toast (`-600` su superficie chiara, `dark:text-*-400` su superficie scura) per garantire pieno contrasto e leggibilità in entrambi i temi.",
        "**Barra flottante «Incolla» fissata a schermo dopo Copia/Taglia e menu contestuale multipagina (`lazo.js`, `selection-clipboard.js`, `selection-clipboard.test.js`, `notebook-page.html`, `toolbar.js`, `keyboard.js`, `ui-bindings.js`, `editor.js`, `dispatcher.js`, `gestures.js`, `pages.js`, `selection-text.css`)**:",
        "Dopo **Copia** o **Taglia** (`#copySelectionBtn`, `#cutSelectionBtn`, `Ctrl/Cmd+C`, `Ctrl/Cmd+X`), la selezione sorgente viene subito deselezionata ma la barra flottante `#selectionMenu` resta visibile e **fissata nella propria posizione a schermo** (`data-selection-mode=\"paste-pinned\"`, analogamente ai controlli Annulla/Ripristina) mostrando i soli pulsanti **Incolla** (`#pasteSelectionBtn`) e **Chiudi (`×`)** durante lo scroll, lo zoom e il cambio pagina.",
        "Cliccando **Incolla** (da barra fissata, dock, `Ctrl/Cmd+V` o menu contestuale `#pasteContextMenu` «Incolla qui») oppure selezionando un nuovo oggetto con il Lazo, la barra esce dallo stato fissato e torna a seguire l'oggetto selezionato; cambiando strumento dalla toolbar, premendo `×` o `Esc` la barra fissata si chiude mantenendo comunque gli appunti in memoria.",
        "Tracciato l'ID della pagina sorgente nella selezione Lazo (`_selectionPageId`), allocazione sincrona del canvas di destinazione e sincronizzazione immediata della pagina attiva al cambio pagina, su `paste` (con centratura automatica se la destinazione è fuori vista da pagina diversa o cascata progressiva se nella stessa vista) e dopo **Annulla/Ripristina** o spostamento pagina.",
        "**Visibilità menu flottanti in scroll, zoom e schermo intero (`floating-menu-position.js`, `floating-menu-position.test.js`, `floating-menu.js`, `lazo.js`, `text.js`, `lasso-drag.js`, `notebook-page.html`)**:",
        "Aggiunta la verifica `isRectVisibleInViewport` per nascondere automaticamente `#selectionMenu` (chiudendo anche `#selectionStylePopover`, solo in modalità ancorata all'oggetto) e `#textSelectionMenu` quando l'area selezionata esce dal viewport visibile o scivola completamente sotto l'header durante lo scorrimento, riaprendoli al rientro in vista.",
        "Esteso `getEditorTopObstructionBottom()` per considerare `#editorTopBar`, `#mainHeader` e `#secondaryToolbar` visibile (inclusa l'anteprima hover in modalità schermo intero `compact-mode`), abbassando `#selectionMenu` a `z-[39]` sotto la barra superiore e impedendo la ricomparsa spuria su gesture annullate (es. pinch a due dita).",
        "**Autohide stretto su hover/prossimità, cooldown penna e bridge esteso (`dock-autohide.js`, `dock-autohide.test.js`, `toolbar-hover-preview.js`, `toolbar-hover-preview.test.js`, `toolbar.js`, `settings-modal.html`)**:",
        "Con `autoHideDock` attivo la seconda barra non si riapre più automaticamente al sollevamento della penna o dopo timer, indipendentemente da scrittura con le dita o palm rejection, restando accessibile solo tramite hover/prossimità o tap su Riga 1.",
        "Aggiunto un cooldown post-tratto di `320 ms` dopo il `pointerup` della penna sul foglio per evitare riaperture accidentali vicino al bordo superiore in schermo intero e portato a `300 ms` il ritardo di chiusura su uscita hover di seconda riga e popover."
      ]
    },
    {
      "version": "0.3.8",
      "date": "2026-12-02",
      "items": [
        "**Hover su strumenti e modalità senza cambio strumento automatico (`toolbar.js`, `toolbar-hover-preview.js`, `toolbar-hover-preview.test.js`, `ui-bindings.js`)**:",
        "Passando in hover o prossimità penna sugli strumenti di Riga 2 (`Penna`, `Matita`, `Stilografica`, `Evidenziatore`, `Gomma`) o attraversando/entrando nel popover `#toolConfigPopover`, lo strumento attivo selezionato (es. `Gomma`) resta invariato finché l'utente non clicca lo strumento oppure non modifica uno dei suoi parametri.",
        "Applicato lo stesso comportamento alle voci di Riga 1 (`Scrittura`, `Testo`, `Selezione`): passare in hover e attraversare `#secondaryToolbar` mostra e mantiene visibile solo l'anteprima del pannello senza cambiare `activeTool`, che si aggiorna solo su click esplicito della voce o dei pulsanti strumento/selezione (`Lazo`, `Rettangolo`).",
        "Modificando un parametro dentro `#toolConfigPopover` (spessore, opacità, levigatura, stile tratto, dimensione o modalità gomma) tramite `resolveConfigPopoverTargetTool` e `resolveToolToActivateOnPopoverEdit`, la modifica viene applicata allo strumento del popover e quest'ultimo viene contestualmente selezionato come strumento attivo mantenendo aperto il popover."
      ]
    },
    {
      "version": "0.3.7",
      "date": "2026-12-02",
      "items": [
        "**Barra secondaria sempre nascosta in `autoHideDock` senza scrittura con le dita (`dock-autohide.js`, `dock-autohide.test.js`, `toolbar.js`, `settings-modal.html`)**:",
        "Quando **Nascondi barra strumenti mentre scrivi** (`autoHideDock`) è attivo e la **Scrittura con il dito** è disattiva (uso con penna o mouse), la seconda riga della toolbar rimane ora chiusa per impostazione predefinita e non riappare da sola dopo i tratti di penna, aprendosi solo all'hover/prossimità (Surface Pen, mouse o Apple Pencil compatibile) o tramite tap esplicito su Riga 1 e richiudendosi appena si riprende a scrivere o si esce dai menu.",
        "Quando invece **Scrittura con il dito** è attiva, la seconda barra mantiene il ritorno automatico dopo la breve pausa di inattività (`~1,2 s`)."
      ]
    },
    {
      "version": "0.3.6",
      "date": "2026-12-02",
      "items": [
        "**Conferma con `Invio` nei titoli di quaderni e raccolte (`library-page.html`, `library-new-modal.js`, `library-modals.js`, `toolbar.html`, `ui-bindings.js`)**:",
        "Racchiuse le modali **Nuovo Quaderno**, **Nuova/Modifica Raccolta** e **Modifica Quaderno** in un `<form>` dedicato con `enterkeyhint=\"done\"`, pulsante di conferma `type=\"submit\"` e gestione `Enter` / `NumpadEnter` (`!isComposing`), così premendo Invio dopo aver digitato il titolo viene salvato e confermato subito senza andare a capo.",
        "Aggiunto feedback visivo se si conferma una raccolta o un titolo vuoto e supporto alla conferma rapida con `Invio` anche sul campo `#docTitle` nell'intestazione dell'editor.",
        "**Chiusura automatica dei menu aperti da hover/prossimità all'uscita del puntatore (`toolbar-hover-preview.js`, `toolbar.js`, `toolbar-hover-preview.test.js`)**:",
        "Quando `autoHideDock` è attivo, spostando il mouse o la penna fuori da `#secondaryToolbar`, `#toolConfigPopover`, `#shapesPopover` o `#pagePopover` dopo averli aperti o consolidati tramite hover/click con puntatore `mouse`/`pen`, il menu o popover si richiude automaticamente (mantenendo aperto l'insieme finché ci si sposta verso un sottomenu figlio o durante il trascinamento di slider e selettori colore, e lasciando invariata l'interazione `touch`)."
      ]
    },
    {
      "version": "0.3.5",
      "date": "2026-12-02",
      "items": [
        "**Anteprima all'hover / prossimità penna per Riga 2 e popover strumenti con `autoHideDock` (`toolbar-hover-preview.js`, `toolbar-hover-preview.test.js`, `toolbar.js`, `toolbar.css`)**:",
        "Quando **Nascondi dock durante la scrittura** (`autoHideDock`) è attivo, passare con mouse o penna in avvicinamento (`pointerType` `mouse` o `pen` con `buttons === 0`) sui pulsanti di Riga 1 (`Scrittura`, `Testo`, `Selezione`, `Forme`, `Foglio`) mostra subito in anteprima la relativa seconda riga (`#secondaryToolbar`) o il rispettivo dropdown rapido senza cambiare strumento né espandere definitivamente la barra; spostando il puntatore all'interno dell'area mostrata l'apertura viene consolidata come da click, mentre uscendone senza entrarvi l'anteprima si richiude ripristinando lo stato precedente.",
        "Applicata la stessa logica ai singoli strumenti di cancelleria in Riga 2 (`Penna`, `Matita`, `Stilografica`, `Evidenziatore`, `Gomma`) per aprire in anteprima `#toolConfigPopover` con i parametri dello strumento puntato, selezionandolo e mantenendo aperto il popover solo entrando nel menu; i tocchi (`touch`) e il riordino tramite pressione prolungata restano invariati."
      ]
    },
    {
      "version": "0.3.4",
      "date": "2026-12-02",
      "items": [
        "**Slittamento a scomparsa della seconda riga toolbar e toggle su voce attiva (`dock-autohide.js`, `toolbar.html`, `toolbar.css`, `toolbar.js`, `pages.js`, `pages-sidebar.js`, `ui-bindings.js`, `floating-menu.js`, `settings-modal.html`)**:",
        "Ancorata la seconda riga (`#secondaryToolbar`) sotto `#mainHeader` tramite `#secondaryToolbarClip` (`position: absolute; top: 100%; overflow: hidden`) così sia l’**autohide durante la scrittura** (`autoHideDock`) sia la chiusura manuale **fanno scivolare la barra dietro la prima riga** senza lasciare fasce vuote e senza spostare il foglio sotto la penna (inclusa la modalità schermo intero).",
        "Introdotto il **toggle rapido con click sulla voce attiva** di Riga 1 (`Scrittura`, `Testo`, `Selezione`) per comprimere o riespandere manualmente la seconda riga senza aggiungere pulsanti o chevron extra; il cambio modalità o il ri-click durante l'autohide riespande automaticamente la barra.",
        "Aggiornati il margine iniziale del foglio, l'allineamento della sidebar pagine, il pannello Annulla/Ripristina e il calcolo degli ingombri ai due stati espanso/nascosto."
      ]
    },
    {
      "version": "0.3.3",
      "date": "2026-12-02",
      "items": [
        "**Toolbar a due righe stile GoodNotes, popover strumenti, levigatura indipendente e dropdown rapidi (`app-settings.js`, `toolbar-settings.js`, `toolbar.html`, `toolbar.css`, `toolbar.js`, `color-popover.js`, `ui-bindings.js`, `editor.js`, `pages.js`, `pages-sidebar.js`, `floating-menu.js`, `keyboard.js`)**:",
        "Mantenuta intatta la prima riga dell'header (`#mainHeader`) riducendo il menu centrale a 5 voci (`Scrittura`, `Testo`, `Selezione`, `Forme`, `Foglio`), spostando la **Gomma** insieme a Penna, Matita, Stilografica ed Evidenziatore nella nuova **seconda barra integrata** (`#secondaryToolbar`) insieme alla palette colori rapida (attenuata e inerte quando la Gomma è attiva).",
        "Introdotto il popover di configurazione strumento (`#toolConfigPopover`) cliccando sullo strumento già attivo in Riga 2: per penne e matite include Spessore, Opacità, **Levigatura indipendente per ogni strumento** e Stile tratto; per l'Evidenziatore Spessore, Opacità e Levigatura; per la Gomma Dimensione, Modalità e Pulisci pagina.",
        "Convertiti **Forme** (`#shapesPopover`) e **Foglio** (`#pagePopover`) in dropdown rapidi ancorati sotto i rispettivi pulsanti della prima riga senza alterare la seconda barra né lo strumento attivo, aggiornando i calcoli di ingombro per sidebar pagine, HUD Annulla/Ripristina e viewport in modalità standard e schermo intero."
      ]
    },
    {
      "version": "0.3.2",
      "date": "2026-12-02",
      "items": [
        "**Blocco scorrimento orizzontale e centramento stile GoodNotes (`settings-modal.html`, `settings-modal.js`, `app-settings.js`, `viewport-bounds.js`, `transform.js`, `gestures.js`, `pages.js`)**:",
        "Aggiunta nelle impostazioni (*Input & Penna*) l’opzione **Blocca scorrimento orizzontale** (attiva di default).",
        "Quando attiva, mantiene il foglio centrato in orizzontale (inclusi i livelli di zoom-out e i cambi di dimensione finestra) azzerando la deriva laterale su pan, momentum e trackpad; non appena lo zoom-in porta la pagina oltre la larghezza disponibile dello schermo, lo scorrimento orizzontale torna fluido fino ai bordi del foglio.",
        "Quando disattivata, mantiene invariato il comportamento libero originale."
      ]
    },
    {
      "version": "0.3.1",
      "date": "2026-12-01",
      "items": [
        "**Sidebar pagine in overlay e loader immediato all'apertura del quaderno (`pages-sidebar.css`, `editor.js`, `open-loader-plan.js`, `progress-dialog.js`, `src/style.css`)**:",
        "Convertita la sidebar delle pagine in pannello flottante in overlay sopra al foglio (`box-shadow: var(--ink-elevation-float)` coerente con il dock contestuale), rimuovendo il restringimento/spostamento di `#viewport` all'apertura e chiusura così il foglio resta perfettamente fermo.",
        "Reso immediato il dialog di caricamento in `openNotebook()` (eliminando il ritardo cieco di `120 ms` e il `backdrop-blur-sm`), con spinner, stato di avanzamento, yield garantito per il repaint prima del rendering ad alta densità, ordinamento `pagePool` centrato sulla pagina attiva (`open-loader-plan.js`) e chiusura dopo il completamento del primo frame renderizzato."
      ]
    },
    {
      "version": "0.2.28",
      "date": "2026-12-01",
      "items": [
        "**Menu Condividi focalizzato e Schermo intero nelle Impostazioni (`toolbar.html`, `toolbar.js`, `settings-modal.html`, `settings-modal.js`)**:",
        "Rimossa la sezione *Vista e aiuto* (`Schermo intero` e `Scorciatoie da tastiera`) dal menu `#toolbarMenuPanel`, mantenendolo dedicato esclusivamente a esportazione e condivisione (dato che la guida e le scorciatoie sono già accessibili dal pulsante `?` nelle Impostazioni e dal tasto `?`).",
        "Integrato il comando sincronizzato `Schermo intero` nella scheda *Aspetto* delle Impostazioni (`#settingsFullscreenCard` / `#settingsFullscreenBtn`), così resta raggiungibile anche da mobile in Libreria ed Editor."
      ]
    },
    {
      "version": "0.2.27",
      "date": "2026-12-01",
      "items": [
        "**Barra superiore Libreria stile applicativo desktop e centratura toolbar editor (`library-page.html`, `library.css`, `library.js`, `toolbar.html`, `toolbar.css`)**:",
        "Trasformata la barra superiore della Libreria in un'autentica fascia applicativa desktop a tutta larghezza (`bg-white` / `#18191C` con bordo inferiore continuo a tutta finestra, altezza compatta `48px`), sostituendo il riquadro blu stile app mobile con un emblema studio neutro e lockup tipografico `InkNote / Libreria`, e convertendo i pulsanti secondari/utilità in comandi piatti stile toolbar desktop riservando il colore primario a `Nuovo Quaderno`.",
        "Riorganizzato `#mainHeader` da `768px` in su con griglia simmetrica a tre colonne (`minmax(0, 1fr) auto minmax(0, 1fr)`) per centrare esattamente `#mainMenuBar` rispetto al viewport e al dock sottostante anche con titoli quaderno lunghi, spostando la comparsa delle etichette testuali a `1024px` così da evitare qualsiasi sovrapposizione con il pulsante `Condividi`."
      ]
    },
    {
      "version": "0.2.26",
      "date": "2026-12-01",
      "items": [
        "**Toolbar e dock editor responsive su mobile (`toolbar.html`, `toolbar.css`, `toolbar.js`, `ui-overlays.css`, `ui-bindings.js`)**:",
        "Spostato `Schermo intero` nel menu rapido (`#fullscreenFromMenu`) sotto `640px` per liberare spazio nella barra superiore e mostrare tutti e **6 i pulsanti strumenti** in una sola riga senza tagli orizzontali anche su viewport stretti (`360px`–`390px`), mantenendo target touch da `32–34px`.",
        "Abilitato il ritorno a capo ordinato dei gruppi nei dock contestuali (`flex-wrap: wrap`) per impedire lo sforamento di `Elimina` nel dock **Selezione**, nascosti i divisori verticali orfani su righe spezzate, riorganizzati i controlli in sottogruppi bilanciati (**Testo** con grassetto/corsivo + allineamento riuniti e **Gomma** con modalità + pulisci pagina accoppiati), stilizzate le spunte di **Forme** e **Selezione** come chip piatti ad alto contrasto e riallineato automaticamente `#undoRedoContainer` al cambio dock."
      ]
    },
    {
      "version": "0.2.25",
      "date": "2026-12-01",
      "items": [
        "**Fase 3 Libreria, Copertine e Card (`library-page.html`, `library.css`, `library-cards.js`, `library.js`, `library-modals.js`, `library-new-modal.js`)**:",
        "Ribilanciato l'header superiore della Libreria (`36px` su pulsanti/logo/avatar, proporzioni compatte allineate all'editor), uniformato `#libraryMobileMenu` agli stili `.ui-menu-item`, aggiornati i breadcrumb flat con separatore `/` e introdotta un'icona freccia direzionale su `#librarySortDirBtn` distinta dal chevron del selettore.",
        "Ridimensionati i quaderni e le raccolte secondo lo stile **Ultra-Flat Tecnico**: dorso netto, taglio blocco fogli laterale, accenno pattern angolare nitido, targhetta titolo cartacea ad alto contrasto con banda colore dedicata, folio raccolta senza blur pesante, vista lista con righe e tag allineati ai token `--ink-*` e modali di creazione/modifica con preset Cobalto `#2563EB` predefinito e anelli swatch stabili."
      ]
    },
    {
      "version": "0.2.24",
      "date": "2026-12-01",
      "items": [
        "**Fase 2 Editor & Toolbar (`src/style.css`, `notebook-page.html`, `toolbar.html`, `toolbar.css`, `toolbar.js`, `ui-overlays.css`, `pages-sidebar.css`, `selection-text.css`)**:",
        "Esteso `#viewport` a tutta l'altezza residua tramite `flex: 1 1 0%` (eliminando il vecchio taglio di 28px dal margine inferiore), allineati titolo e contatore pagina nell'header e uniformate le altezze dei controlli (`34px` desktop / `38px` touch) con badge `#pullPageIndicator` piatto.",
        "Rifiniti i dock contestuali (`top: 58px`, separatori hairline tra le righe multi-riga, indicatori numerici in `JetBrains Mono`, anelli swatch senza jitter di scala), arricchito `#pagePopover` con icone SVG dei pattern e input colore senza cornice OS, e migliorata la leggibilità degli HUD (`#undoRedoContainer` disabilitato, `#zoomBadge`, `#pagesSidebarTab`)."
      ]
    },
    {
      "version": "0.2.23",
      "date": "2026-12-01",
      "items": [
        "**Rifinitura palette neutra in Dark Mode su carta, pattern, anteprime e toast (`paper-background.js`, `pages-sidebar.js`, `export-pdf.js`, `toolbar.js`, `pressure-preview.js`, `ui-overlays.css`, `src/style.css`, `index.html`)**: eliminati i residui blu-ardesia su foglio scuro (`#18191C`), righe/griglie (`#2B2C32` / `#E4E4E7`), puntini (`#52525B` / `#A1A1AA`), area prova inchiostro (con font `Plus Jakarta Sans`) e toast di notifica in tema scuro (`dark:bg-slate-800`)."
      ]
    },
    {
      "version": "0.2.22",
      "date": "2026-12-01",
      "items": [
        "**Fase 1 Design System \"Ultra-Flat Tecnico\" (`index.html`, `src/style.css`, `ui-overlays.css`, `toolbar.*`, `pages-sidebar.css`, `selection-text.css`, `settings-modal.*`, `library.*`, `confirm-dialog.js`, `progress-dialog.js`)**:",
        "Introdotti i font tipografici **Plus Jakarta Sans** e **JetBrains Mono**, la nuova palette neutra tecnica senza dominante azzurra (`#F7F7F8` / `#FFFFFF` / `#E4E4E7` in Light e `#111214` / `#18191C` / `#2B2C32` in Dark) e l'accento **Cobalt Studio Ink** (`#2563EB` / `#3B82F6`) mappati su token `--ink-*` e `@theme`.",
        "Sostituiti i controlli nativi del browser con slider sottili custom in puro CSS, checkbox piatti con spunta SVG e `<select class=\"ink-select\">` / `.ui-dock-select` con chevron SVG coerente light/dark a zero impatto prestazionale.",
        "Uniformate le superfici ultra-flat con bordi hairline `1px` ed elevazione ridotta tra header editor, dock contestuali, sidebar pagine, barra flottante selezione/testo, Impostazioni, modali e base Libreria."
      ]
    },
    {
      "version": "0.2.21",
      "date": "2026-11-30",
      "items": [
        "**Riconoscimento `α` compatta da linguetta alta e separazione `B` maiuscola vs `β` (`shapes/math-greek-recognition.js`, `math-greek-recognition.test.js`)**: aggiunti i riferimenti `buildAlphaTopTabLoopUnit`, `buildAlphaTopTabCwUnit` e nuvole `$P` compatte (`0.50:1`, `minAspect: 0.40`, controllo strettoia sull'intero tratto) per riconoscere `α` anche quando è scritta stretta/schiacciata partendo dalla linguetta superiore e chiudendo in basso; introdotta la verifica di sporgenza inferiore dello stelo rispetto alla pancia inferiore (`1` e `2` tratti) e i distrattori di `B` maiuscola (con guard anti-falso-positivo sulla nuvola `$P` quando un distrattore vince nettamente in sequenza) per evitare falsi scatti da `B` a `β` mantenendo intatto il rifiuto su `a` corsiva stretta."
      ]
    },
    {
      "version": "0.2.19",
      "date": "2026-11-30",
      "items": [
        "**Riconoscimento `α` e `β` con scheletri di riferimento `$P`, 2 tratti e scala iOS (`shapes/math-greek-recognition.js`, `shapes/shapes.js`, `platform/profiles/ios.js`, `math-greek-recognition.test.js`, `profiles.test.js`)**: integrata normalizzazione con rapporto d'aspetto reale e nuvola di punti di riferimento bidirezionale stile `$P` (`normalizeAspectCloud`, `symPointCloudDistance`) con nuovi archetipi naturali (`alphaCloseTails`, `alphaKissRibbon`, `betaMidStart`, `betaSoftWaist`), aggiunto supporto **`β` a 2 tratti** in qualsiasi ordine (`recognizeGreekMultiStroke`, scartando `\"1 3\"`), abbassata la soglia minima per minuscole curve da rigo (`>= 14 px`), scalata la pulizia `cleanIosReleasePoints` sui tratti piccoli per non mozzare codine/pance su iPadOS e mantenuto il rifiuto sicuro di `a` corsiva, `B` maiuscola, `3`, `8` e cerchi.",
        "**Larghezza fissa badge stato salvataggio nella toolbar (`toolbar.css`)**: impostata larghezza fissa (`6.75rem`, `white-space: nowrap`, `overflow: hidden`, `text-overflow: ellipsis`) su `#statusBadge` per impedire lo spostamento orizzontale delle icone in `#mainMenuBar` durante la transizione tra `\"Salvato\"` e `\"Salvataggio...\"`."
      ]
    },
    {
      "version": "0.2.18",
      "date": "2026-11-30",
      "items": [
        "**Telemetria adattiva Apple Pencil / iPad, riconoscimento Cerchi/Frecce 1-2-3 tratti e Lettere Greche cross-device (`capabilities.js`, `ios.js`, `ink-calibration.js`, `ink.js`, `geometric-shapes.js`, `arrow-recognition.js`, `math-greek-recognition.js`, `shapes.js`)**:",
        "**Telemetria adattiva display e stilo (`platform/profiles/capabilities.js`, `profiles/index.js`, `ink-calibration.js`, `pointer-utils.js`, `dispatcher.js`, `ink.js`, `tool-shared.js`)**: rilevamento runtime di refresh ProMotion 120/240Hz vs 60Hz, pressione dinamica (Apple Pencil 1ª/2ª gen/Pro) vs costante (Apple Pencil USB-C / stilo senza pressione), supporto hover e campioni ad alta variazione di pressione senza quantizzare o perdere dettaglio sui display ad alta risoluzione.",
        "**Cerchio vs Rettangolo (`shapes/geometric-shapes.js`, `ios.js`)**: aggiunte metriche isoperimetriche (`4πA/P²`) e verifica reale degli angoli dei rettangoli per evitare che cerchi ed ellissi disegnati a mano libera vengano classificati come rettangoli sia su iPadOS sia su desktop/Surface; tarato lo stacco `cleanIosReleasePoints` a `8.2px` per non troncare alette di frecce o codine greche.",
        "**Frecce 1, 2 e 3 tratti (`shapes/arrow-recognition.js`, `shapes/shapes.js`)**: introdotto riconoscimento delle frecce disegnate in 3 tratti separati (`findThreeStrokeArrowTarget`: asta + 2 alette), fallback di inversione curva per frecce a 1 tratto ad U e tolleranze migliorate per punte compatte/veloci mantenendo intatti i filtri anti falsi positivi (`\"l v\"`, `\"d v\"`, `\"7\"`, `\"= v\"`, `\"11 v\"`).",
        "**Lettere greche (`shapes/math-greek-recognition.js`)**: introdotta distanza bidirezionale di Chamfer (`chamferBoxDistance`) con varianti multiple di tracciamento per 1 tratto (`α`, `β`, `γ`, `δ`, `ε`, `ζ`, `θ`, `λ`, `μ`, `π`, `σ`, `φ`, `ψ`, `ω`, `Ω`, `Δ`) e riconoscimento multi-tratto completamente indipendente dall'ordine di disegno per `θ`, `φ`, `ψ`, `π` e `λ`.",
        "**Riconoscimento greco non aggressivo con distrattori negativi (`shapes/math-greek-recognition.js`, `math-greek-recognition.test.js`)**: ribilanciato lo scoring sequenziale + Chamfer stile `$Q` (`_scoreSeqChamfer`) rispetto alle vecchie soglie permissive, aggiunte 19 classi negative latine/cifre (`a, b, d, e, g, h, m, n, s, u, w, y, z, 2, 3, 5, 6, 8, 9`) con rifiuto competitivo a margine minimo (`>= 0.012`), riparate le varianti top-down di `β`/`μ` e ristretti lookback (`3` tratti) e vincoli geometrici multi-tratto.",
        "**Adattamento dinamico livelli penna cross-platform senza lag su Surface Go 1 (`capabilities.js`, `ink-calibration.js`, `pointer-utils.js`, `prediction.js`, `stroke-geometry.js`, `stroke-renderer.js`, `ink-ribbon.js`, `pencil-grain.js`)**: rilevamento runtime della risoluzione effettiva della pressione (`high` 2048–4096 livelli / `medium` / `low` ≤ 256 / `none`) con cache O(1) a zero allocazioni nel percorso caldo, estensione della normalizzazione dinamica `pressureMin..pressureMax` a Desktop/Surface, Android e iOS (invariato 1:1 sugli stili già a escursione completa), smoothing temporale pressione (`getAdaptivePressureTauMs`) e DPR prediction/step geometrici adattivi che mantengono invariato il budget leggero 60 Hz su Surface Go 1."
      ]
    },
    {
      "version": "0.2.17",
      "date": "2026-11-29",
      "items": [
        "**Chiusura interventi di Priorità Media (Multi-tab `BroadcastChannel`, History Undo/Redo, Rotazione Lazo su caselle di testo, Coerenza Export PDF)**:",
        "**Filtro account sugli eventi multi-tab (`tab-sync.js`, `main.js`, `library-auth.js`, `session.js`, `sync-cloud.js`)**: introdotti `normalizeTabOwnerUid`, `shouldAcceptTabEventForOwner` e resolver globale `setTabSyncOwnerResolver` per ignorare eventi cross-account in `library:mutated`, `notebook:deleted`, `notebook:saved` e `cloud:sync-completed` (supportando `claim-guest` tramite `affectedOwnerUids: [null, uid]`).",
        "**Cronologia Undo/Redo completa (`history-helpers.js`, `history.js`, `toolbar.js`, `pages.js`, `pages-sidebar.js`)**: sostituito l'hash parziale con `computeHistoryStateHash()` su tutti i punti/pressioni, `tool`, `tb.angle`, `bgPattern`, `paperColor` e `patternColor`; innalzato `MAX_CACHED_PAGES` da `6` a `64` e registrati in cronologia i cambi di `paperColor`, `patternColor` e `resetPageColors()` con sincronizzazione UI su Undo/Redo.",
        "**Rotazione Lazo e interazione completa su caselle di testo (`stroke-geometry.js`, `text-helpers.js`, `text-box-render.js`, `render.js`, `lasso-overlay.js`, `lazo.js`, `text.js`)**: aggiunta proprietà `angle` alle `textBoxes` con rotazione attorno al pivot nel resize/rotate del Lazo, hit-testing e maniglie in coordinate locali ruotate, editor `<textarea>` ruotato, clamping AABB nei margini foglio e selezione overlay coerente.",
        "**Coerenza Export PDF (`paper-pattern-spec.js`, `paper-background.js`, `stroke-pdf-vector.js`, `pdf-text-layout.js`, `export-pdf.js`, `ink-ribbon.js`, `stroke-renderer.js`)**: unificate le coordinate di righe/quadretti/punti con l'editor, esportati i tratti (`pen`, `marker`, `highlighter`) come path vettoriali PDF nativi (mantenendo in raster HD in ordine Z solo la matita grafite `pencil`), aggiunto supporto alla rotazione delle caselle di testo in PDF e preservato l'aspetto visivo del font `'hand'` via raster HD con layer testo ricercabile sottostante."
      ]
    },
    {
      "version": "0.2.16",
      "date": "2026-11-29",
      "items": [
        "**Eliminazione cicli in `src/notebook/` e pulizia completa warning ESLint**:",
        "Estratti i moduli puri `notebook/render/stroke-renderer.js`, `notebook/tools/text-helpers.js` e `notebook/tools/pointer-utils.js` (con suite di unit test `text-helpers.test.js` e `pointer-utils.test.js`), rimuovendo il ciclo di rendering `render.js ↔ stroke-cache.js`.",
        "Disaccoppiati `editor/pages.js` e `tools/dispatcher.js` da `toolbar/toolbar.js` tramite eventi (`editor:page-count-changed`, `editor:dock-drawing-hidden`), e introdotti gli adapter espliciti `registerHistoryTextAdapters` in `history/history.js` (cablati da `main.js`) insieme a `hasLassoSelectionItems()` in `lasso-overlay.js` per sciogliere il ciclo tra `history/`, `page-pool.js`, `text.js` e `lazo.js`.",
        "Azzerati tutti i 44 warning ESLint residui tra `src/notebook/` e `src/shared/` mantenendo 263 unit test verdi.",
        "**Unificazione `shared/persistence/` (`backup/` & `sync/`) e disaccoppiamento completo di `src/shared/`**:",
        "Spostato `backup-format.js` al livello base di `shared/persistence/` (condiviso tra `persistence/backup/` e `sharing/`), raccolti i moduli `.inknote` in `shared/persistence/backup/` e il motore/UI di sincronizzazione cloud in `shared/persistence/sync/`.",
        "Disaccoppiati `db.js` e `autosave.js` rispettivamente da `sync-helpers.js` (tombstone gestite tramite eventi `db:item-saved` / `db:items-deleted`) e da `ui-components/toast.js` (notifiche UI tramite evento `autosave:status`).",
        "Estratti `shared/auth/user-profile.js` e `user-profile-helpers.js` (`ensureUserProfile`, `getMyProfile`, `updateUserHandle`) rimuovendo la dipendenza di `sync-cloud.js` da `sharing/`, e spostati i helper guest-claim in `db-scope-helpers.js`.",
        "Spostata `library-auth.js` in `src/library/library-auth.js` con injection degli handler UI sync/sharing da `main.js`, rendendo `shared/auth/` e `shared/persistence/` del tutto unidirezionali.",
        "**Riorganizzazione completa per blocchi funzionali (`shared/services/` sciolta, `notebook/render/canvas-helpers.js`, `notebook/tools/`, `src/assets/`)**:",
        "Sciolta `src/shared/services/` distribuendo `db.js` e `db-scope-helpers.js` in `shared/persistence/`, `sync-cloud.js` in `shared/sync/`, `sharing-cloud.js` in `shared/sharing/` e `firebase.js` in `shared/auth/`.",
        "Estratti gli helper generici di configurazione Firebase/OAuth e formattazione errori Auth/Firestore in `shared/auth/firebase-config-helpers.js` (con suite `firebase-config-helpers.test.js`) riducendo l'accoppiamento verso `sharing-helpers.js`.",
        "Spostato `canvas-helpers.js` da `shared/core/` in `notebook/render/canvas-helpers.js` (utilizzato esclusivamente dai moduli dell'editor quaderno).",
        "Organizzata `notebook/tools/` nelle due sottocartelle `tools/shapes/` (forme, linee, frecce e simboli matematici/greci) e `tools/selection/` (lazo, drag, overlay, stile selezione) e rimossa la cartella residua inutilizzata `src/assets/`."
      ]
    },
    {
      "version": "0.2.15",
      "date": "2026-11-29",
      "items": [
        "**Fix errori ESLint (`render.js`, `pencil-grain.js`, `toolbar.js`, `color-popover.js`, `lazo.js`, `main.js`, `*.test.js`)**:",
        "Esportato `renderPencilIncrementalSegment()` in `pencil-grain.js` e collegato in `render.js` risolvendo i 4 `ReferenceError` nel path incrementale della matita.",
        "Aggiunto supporto al controllo colore in `clearPendingRecent(matchingColor)` (`color-popover.js`) e sostituito l'accesso alle variabili rimosse in `toolbar.js`.",
        "Ripristinato l'import mancante `sliderToBaseSize` in `lazo.js` (`_getSelectionDirtyRect`) e rimossi gli import duplicati in `main.js`, `sharing-helpers.test.js` e `sync-helpers.test.js`.",
        "**Scorporo `sharing-ui.js` (`sharing-modal-renderers.js`, `sharing-notifications.js`, `sharing-modal-renderers.test.js`)**:",
        "Estratti i renderer HTML puri della modale condivisione in `sharing-modal-renderers.js` (con suite di unit test dedicati).",
        "Estratte notifiche browser, preferenza locale, sincronizzazione badge e copia link invito in `sharing-notifications.js`, lasciando in `sharing-ui.js` l'orchestrazione sessione/eventi.",
        "**Scorporo funzionale `render.js` (`paper-background.js`, `ink-ribbon.js`, `shape-preview.js`, `lasso-overlay.js`, `scribble.js`)**:",
        "Spostata la grafica di scribble-to-erase (`drawScribbleSegment`, `drawScribbleStroke`) in `tools/scribble.js`, l'anteprima hold-to-snap (`drawPendingShape`, `renderPendingShapeOnOverlay`) in `tools/shape-preview.js` e geometria/overlay della selezione lazo in `tools/lasso-overlay.js` (con unit test dedicati `lasso-overlay.test.js`).",
        "Estratti cache/pattern del foglio in `render/paper-background.js` e motore nastri/poligoni rastremati e scratch buffer in `render/ink-ribbon.js`, aggiornando tutti i moduli chiamanti agli import diretti ed eliminando i re-export ponte da `render.js`.",
        "**Gestione centralizzata Backup/Import-Export (`shared/backup/fileManager.js`, `backup-helpers.js`, `fileManager.test.js`)**:",
        "Centralizzata l'orchestrazione `.inknote` import/export e la validazione file in `src/shared/backup/fileManager.js` (con helper puri in `backup-helpers.js` e suite `fileManager.test.js`).",
        "Spostati gli helper generici di download e sanitizzazione nomi file (`triggerFileDownload`, `sanitizeDownloadFilename`) in `shared/core/helpers.js` mantenendo `export-pdf.js` autonomo rispetto a `shared/backup/`.",
        "**Riorganizzazione `src/shared/` per blocchi funzionali (`ui-components`, `persistence`, `backup`, `core`)**:",
        "Rinominata `shared/components/` in `shared/ui-components/` raccogliendovi tutte le componenti grafiche condivise (`toast.js`, `confirm-dialog.js`, `progress-dialog.js`, `ui-icons.js`, modali, `user-menu` e `floating-menu`).",
        "Spostati `serialization-cloud*` in `shared/persistence/` e suddiviso il monolite `shared/core/utils.js` in moduli mirati (`events.js`, `canvas-helpers.js`, `helpers.js`)."
      ]
    },
    {
      "version": "0.2.14",
      "date": "2026-11-29",
      "items": [
        "**Configurazione ESLint (`eslint.config.js`)**: aggiunte regole flat ESLint per i moduli JavaScript in `src/` e `scripts/` (`no-undef`, `no-duplicate-imports`, `no-dupe-keys`, `no-unreachable`, `no-unused-vars`, `no-var`, `prefer-const`, `eqeqeq`) con separazione dei globali Browser, Node (`scripts/`, `*.test.js`) e fallback `Buffer` per `sharing-helpers.js`, mantenendo `@firebase/eslint-plugin-security-rules`."
      ]
    },
    {
      "version": "0.2.13",
      "date": "2026-11-29",
      "items": [
        "**Manutenibilità, Lint & Modularizzazione (`package.json`, `log.md`, `release-info.js`, `style.css`, `render.js`, `toolbar.js`, `lazo.js`, `library.js`, `sharing-ui.js`)**:",
        "Aggiunto lo script `\"lint\": \"eslint src scripts\"` in `package.json` per abilitare `npm run lint` con `eslint.config.js`.",
        "Riallineato l'ordine cronologico di `log.md` (spostando la voce `v0.2.11` tra `v0.2.12` e `v0.2.9`) e rigenerato `release-info.js` con corrispondenza esatta `hasExactChangelog: true`.",
        "Modularizzati i file più estesi separando stili (`ui-overlays.css`, `library.css`, `selection-text.css`), motore matita e rendering caselle di testo (`pencil-grain.js`, `text-box-render.js`, `canvas-overlay.js`), popover colore (`color-popover.js`), drag lazo (`lasso-drag.js`), azioni/modale libreria (`library-selection-actions.js`, `library-new-modal.js`) e renderer modale condivisione (`sharing-modal-renderers.js`).",
        "**Fix Priorità Alta — Titolo quaderno Firestore-safe, race `openNotebook(id)` & ownership P2P (`editor.js`, `open-guard.js`, `notebook-title.js`, `ui-bindings.js`, `toolbar.html`, `main.js`, `sharing-cloud.js`, `db-scope-helpers.js`, `db.js`)**:",
        "Normalizzato il titolo in `updateCurrentNotebookTitle()` (con helper puro `normalizeNotebookTitle()`, `maxlength=\"160\"` su `#docTitle`, commit/ripristino su `change`, `blur` e uscita editor) per impedire salvataggi con stringa vuota rifiutati dalle regole Firestore.",
        "Estratta la macchina a stati `createOpenGuard()` (`open-guard.js`) per tracciare l'ID in apertura e invalidare `_openToken` su `closeNotebookIfOpen(id)` anche prima che `loadNotebookWithPages(id)` completi, con flush dell'eventuale quaderno precedente aperto prima dello switch.",
        "Blindato `resolveStampedOwnerUid()` ignorando eventuali `ownerUid` su payload importati (`incomingRecord.ownerUid`) e forzato `ownerUid: user.uid` in `importIncomingTransfer()` su lettura e salvataggio DB.",
        "**Default e selezione automatica titolo \"Nuovo Quaderno\" (`library-page.html`, `library.js`)**: ripristinato sempre il titolo predefinito `\"Nuovo Quaderno\"` all'apertura della modale `#newNotebookModal` (evitando di riproporre il nome dell'ultimo quaderno creato) con focus e selezione automatica del testo pronto per la sostituzione immediata.",
        "**Azioni quaderni allineate alle raccolte (Rinomina, Colore, Sposta & layout cover) (`library-cards.js`, `library-modals.js`, `library.js`, `library-helpers.js`, `style.css`)**: uniformati i comandi sui quaderni (sia in vista griglia sia in vista lista) posizionando la maniglia di trascinamento all'estrema sinistra seguita da **Preferiti** e spostando a destra il gruppo **Modifica**, **Sposta** ed **Elimina** come sulle raccolte; aggiunta la modale `openNotebookEditorModal` per rinominare il quaderno e cambiarne il colore di copertina e collegato il tasto **Sposta** singolo a `openMoveItemsModal`."
      ]
    },
    {
      "version": "0.2.12",
      "date": "2026-11-29",
      "items": [
        "**Origine angolo linea dritta (Asse X / Asse Y topografico) (`line-snap.js`, `render.js`, `toolbar.html`, `toolbar.js`, `toolbar-settings.js`, `state.js`, `types.js`, `sync-helpers.js`)**: aggiunto nel dock **Forme** il selettore **Zero angolo** (`Asse X (0° →)` trigonometrico orario vs `Asse Y (0° ↑)` topografico azimutale orario con 0° verso l'alto/Nord), estratto il calcolo puro `computeLineAngleDegrees()` normalizzato in `0°–359°`, salvata la preferenza `lineAngleOrigin` nelle impostazioni toolbar del quaderno (con fallback `localStorage` e sanitizzazione Cloud Sync) e aggiunti unit test dedicati."
      ]
    },
    {
      "version": "0.2.11",
      "date": "2026-11-28",
      "items": [
        "**Pulsante \"Installa come App\" nelle Impostazioni (`pwa.js`, `settings-modal.html`, `settings-modal.js`)**: aggiunta una card dedicata nel pannello Impostazioni con rilevamento automatico dello stato (prompt nativo su Chromium/Edge/Android, guida rapida iOS/iPadOS Safari, stato già installato in modalità app o istruzioni browser).",
        "**Modale Impostazioni a tab e segmented control (`settings-modal.html`, `settings-modal.js`, `pressure-preview.js`, `style.css`)**: aggiunto pulsante di chiusura `×`, suddivisione in tre tab (`Aspetto`, `Input & Penna`, `Inchiostro`) e sostituzione dei `<select>` con segmented control visivi (`Tema`, `Tema Stampa / PDF`, `Mano Dominante`, `Dimensione Dock`, `Sidebar Pagine`), mantenendo sincronizzata l'anteprima curva pressione al cambio tab.",
        "**Copertine editoriali e metadati puliti (`app-settings.js`, `library-cards.js`, `library-helpers.js`, `style.css`)**: attivati di default titoli e metadati sotto copertina con `tabular-nums`, eliminate le capsule scure sovrapposte alle copertine, migliorato dorso e bordo fogli con accenno discreto del pattern fogli (`ruled`, `grid`, `dots`, `blank`) e footer sfumato opzionale.",
        "**Header Libreria pulito & layout mobile compatto (`library-page.html`, `library.js`, `style.css`)**: rimossi badge versione statico e sottotitolo ridondante dall'intestazione principale (info release accessibili da logo/titolo); compattata l'intestazione su smartphone (`< 640px`) in una singola riga con menu contestuale `<ink-menu id=\"libraryMobileMenu\">` per azioni secondarie (*Nuova Raccolta*, *Seleziona*, *Importa*, *Schermo intero*, *Installa come app*)."
      ]
    },
    {
      "version": "0.2.9",
      "date": "2026-11-28",
      "items": [
        "**Isolamento Libreria per Account & Migrazione Quaderni Guest (`db.js`, `db-scope-helpers.js`, `library-auth.js`, `sync-helpers.js`, `backup-import.js`, `sync-cloud.js`, `sharing-ui.js`, `main.js`)**: associati quaderni e raccolte locali al profilo Google autenticato (`ownerUid`) mantenendo i quaderni creati senza accesso (`ownerUid === null`) visibili da disconnessi; aggiunta richiesta interattiva al login per associare al proprio account eventuali elementi guest presenti sul dispositivo, isolamento delle tombstone per UID e protezione da collisioni ID multi-account in IndexedDB.",
        "**Loader operazioni asincrone & avvio pulito (`library-page.html`, `library.js`, `library-auth.js`, `sync-ui.js`, `main.js`)**: aggiunto stato di caricamento iniziale della libreria in attesa della verifica account/IndexedDB (senza lampeggiare stati vuoti o libreria di altri profili) e indicatori di caricamento dedicati su login, logout, associazione quaderni, creazione, duplicazione, spostamento ed eliminazione.",
        "**Fix Modale Sync Cloud su smartphone e annullamento (`sync-ui.js`, `sync-cloud.js`)**: impostato layout flex vincolato al viewport (`max-h-[90dvh]`) con header `×` e footer (`Chiudi` / `Annulla sync` / azione primaria) sempre fissi e corpo centrale/conflitti scrollabile; risolti i mancati click durante il progresso tramite aggiornamento testuale in-place e aggiunto supporto `AbortController` per interrompere la sincronizzazione in corso.",
        "**Disabilitazione `dev-dist/` in sviluppo (`vite.config.js`)**: impostato `devOptions.enabled: false` nella configurazione PWA per evitare la generazione della cartella temporanea `dev-dist/` durante `npm run dev`."
      ]
    },
    {
      "version": "0.2.8",
      "date": "2026-11-28",
      "items": [
        "**Fix Sync Cloud & Chunk Transition (`sync-cloud.js`, `sync-helpers.js`, `sync-ui.js`)**: rimossa l'invocazione doppia residua su `withCrossTabSyncLock` in `runManualCloudSync` (che causava `TypeError: ... is not a function`), corretto `prevChunkCount` nel passaggio di una pagina da documento singolo a chunked e normalizzato il formato errore Auth in `_formatSyncError`.",
        "**Stato copia cloud su nuovo dispositivo (`sync-cloud.js`, `sync-ui.js`, `sync-helpers.js`)**: introdotto controllo leggero dei soli metadati (`peekCloudSyncInventory`) quando il dispositivo corrente non ha ancora sincronizzato (`Mai su questo dispositivo`), mostrando chiaramente se esistono già quaderni e raccolte salvati nel cloud pronti per il download.",
        "**Configurazione Firebase unificata & sanitizzazione env (`sharing-helpers.js`, `firebase.js`, `.gitignore`)**: aggiunta sanitizzazione automatica di virgolette/punti e virgola accidentali sulle variabili `VITE_FIREBASE_*` e priorità unificata a `VITE_FIREBASE_*` in tutti gli ambienti (preview AI Studio, sviluppo locale PC e build/deploy esterni, con fallback automatico su `firebase-applet-config.json` e su database `(default)` se `VITE_FIREBASE_DATABASE_ID` punta a un vecchio DB AI Studio); aggiunta `dev-dist` a `.gitignore`."
      ]
    },
    {
      "version": "0.2.6",
      "date": "2026-11-28",
      "items": [
        "**Sidebar Pagine mobile senza collisioni e apertura con swipe (`pages-sidebar.js`, `pages-sidebar.css`, `sidebar-layout.js`, `gestures.js`)**: posizionato dinamicamente il bordo superiore della sidebar sotto alla toolbar contestuale su schermi stretti per mantenere sempre accessibile il tasto `+` (Nuova pagina), ampliata l'area touch della linguetta laterale (`24×74px` + hit-area estesa) e introdotto lo swipe da bordo/linguetta verso l'interno per aprire (e verso l'esterno per chiudere) la sidebar.",
        "**Redesign & Drag Intuitivo Annulla / Ripristina (`notebook-page.html`, `style.css`, `ui-bindings.js`, `hud-layout.js`, `shortcuts-catalog.js`)**: uniformata la grafica di `#undoRedoContainer` allo stile `.ui-dock` in tema chiaro e scuro (senza grip laterale) con trascinamento immediato da qualsiasi punto del pannello, anche sopra i pulsanti disabilitati, oltre al fallback a pressione breve.",
        "**Posizionamento adattivo HUD & Controlli Zoom (`hud-layout.js`, `ui-bindings.js`, `pages-sidebar.js`, `pages.js`, `keyboard.js`, `style.css`)**: spostati dinamicamente `#undoRedoContainer` e `#zoomBadge` quando la sidebar pagine sinistra o destra è aperta (e sotto il dock su smartphone) per evitare ogni sovrapposizione; esteso il badge zoom a controlli `− / 100% / +`.",
        "**Spazio iniziale pagina sotto il dock (`editor.js`, `pages.js`, `hud-layout.js`)**: calcolato il margine superiore utile sotto `#dockWriting` all'apertura del quaderno, al centramento, al reset zoom e all'aggiunta/navigazione pagine per non nascondere il bordo superiore del primo foglio.",
        "**Icone SVG uniformi (1.75px) & Toast silenziosi (`ui-icons.js`, `utils.js`, `gestures.js`, `library.js`, `library-page.html`, `settings-modal.html`, `backup-import.js`, `index.html`)**: sostituite le emoji OS con icone SVG monocromatiche coerenti in toast, indicatore pull-to-add-page, barra zoom, stati vuoti libreria, intestazioni Impostazioni e dialog conflitti; rimossi i toast superflui su apertura quaderno e reset zoom."
      ]
    },
    {
      "version": "0.2.5",
      "date": "2026-11-28",
      "items": [
        "**Salvataggio affidabile su chiusura e cambio app mobile (`main.js`, `editor.js`, `autosave.js`)**: introdotto `flushActiveEditorBeforeLeave()` su `visibilitychange` (`hidden`), `pagehide` e `beforeunload` per consolidare caselle di testo attive (`commitActiveTextBox`) e forme pendenti (`finalizePendingShape`) prima di eseguire `flushHistory()` e `flushAutoSave()`.",
        "**Ripristino sync su errori parziali e lock multi-tab (`sync-cloud.js`)**: salvati `nextSyncState` e `recordDailySyncUsage` nel blocco `finally` quando sono state completate operazioni parziali prima di un errore; aggiunto mutex cross-tab tramite `navigator.locks` (`inknote_cloud_sync`).",
        "**Coerenza `pageOrders` & gestione esplicita errori IndexedDB / Quota (`db.js`, `autosave.js`, `library.js`, `main.js`)**: scritto `pageOrdersStore.put` ogni volta che `needsOrderRebuild` è attivo; trasformati in reject espliciti gli accessi a DB non disponibile (`!db`), gestiti `onblocked` e `onversionchange`, notificato `QuotaExceededError` su badge/toast e aggiunta gestione errore in `renderLibraryView()`.",
        "**Coordinamento multi-tab (`tab-sync.js`, `session.js`, `backup-import.js`, `main.js`)**: introdotto `BroadcastChannel('inknote_studio_tab_sync_v1')` per aggiornare la libreria, avvisare su modifiche concorrenti di un quaderno aperto e chiudere in sicurezza quaderni eliminati o sovrascritti da un'altra scheda.",
        "**Disaccoppiamento `library → notebook` & modalità PWA offline (`library.js`, `vite.config.js`, `pwa.js`, `index.html`, `library-page.html`, `public/`)**: invertiti gli import da `library.js` verso `notebook/` tramite `registerLibraryNotebookHandlers()`; configurati manifest, Service Worker (`vite-plugin-pwa`), icone app, installazione in-app (Chromium e guida iOS) e badge di stato offline preservando le build `singlefile`."
      ]
    },
    {
      "version": "0.2.4",
      "date": "2026-11-28",
      "items": [
        "**Integrità Sync Cloud & P2P (C1, M4, A4)**: reso atomico l'ordine di upload su Firestore (`sync-cloud.js`) con caricamento preventivo di pagine e chunk prima dell'aggiornamento di `pageOrder`, errore esplicito su pagine mancanti in download, blocco preventivo oltre 500 pagine (`assertCloudSyncPageLimit` in `sync-helpers.js` e `sharing-cloud.js`) e gestione idempotente/deduplicata di `deleteTransferWithChunks`.",
        "**Race condition Eliminazione & Import Backup (A1, A2)**: attesa di `waitForPendingSaves()` e chiusura dell'editor (`closeNotebookIfOpen`, `cancelPendingSave`) prima delle eliminazioni in libreria (`library.js`) e prima della sovrascrittura in import backup `.inknote` (`backup-import.js`, `main.js`).",
        "**Viewport, Input & Editor (A3, M1, M2, M3, M5, M6)**: centrato e clampato `resetZoom()` (`pages.js`) con refresh risoluzione su `resetZoom()`, scorciatoie zoom (`keyboard.js`) e `wheel` debounced (`gestures.js`); prevenuti puntatori touch orfani in `fingerWriting` (`gestures.js`); evitata deselezione su pinch durante drag/resize lazo (`lazo.js`); consolidato il testo attivo prima di Undo/Redo da UI (`history.js`); limitato il refresh completo delle miniature su `history:restore` ai soli cambi pattern (`pages-sidebar.js`); mantenuta la selezione multipla cliccando i controlli libreria (`library.js`).",
        "**Test & Audit (B1)**: allineato `release-info.test.js` al percorso `src/shared/release/release-info.js` (197/197 test passati) e aggiornato `analisi_architetturale_e_audit_bug_inknote_studio.md`."
      ]
    },
    {
      "version": "0.2.2",
      "date": "2026-11-28",
      "items": [
        "Rimossi gli import residui da `src/shared/` verso `notebook/` e `library/`: spostati gli helper puri di gerarchia cartelle in `shared/core/folder-tree.js` e `setNonEnumerable` in `shared/core/utils.js`.",
        "Disaccoppiati `sharing-ui.js`, `settings-modal.js`, `library-auth.js`, `sync-ui.js` e `session.js` usando `closeAllFloatingMenus`, eventi (`auth:changed`, `help:open`) e registrazione adapter nel composition root (`main.js`).",
        "Aggiornato `analisi_architetturale_e_audit_bug_inknote_studio.md` con la mappatura architetturale `v0.2.2`, la verifica dei bug storici e il catalogo aggiornato delle criticità ancora aperte."
      ]
    },
    {
      "version": "0.2.0",
      "date": "2026-11-27",
      "items": [
        "Incluso il campo opzionale `smoothing` per-tratto nella serializzazione cloud/backup (`serialization-cloud-core.js`), completando l'allineamento dei metadati stroke con `serialization.js`.",
        "Aggiunto guard sul limite di 1 MiB di Firestore per singola pagina (`measureFirestorePagePayload`, `splitCompressedPageForFirestore`, `reassembleCompressedPageFromChunks`, `compressPageBundleForCloud`) con soglia di avviso e suddivisione/ricomposizione automatica in chunk binari.",
        "Implementata la sincronizzazione cloud manuale su Firestore (`sync-cloud.js`, `sync-helpers.js`, `sync-ui.js`): schema `firebase-blueprint.json` e regole di sicurezza `firestore.rules` per `sync_folders`, `sync_notebooks`, `pages` e `chunks`, zero listener automatici in background, deduplicazione delle pagine via SHA-256, tracciamento tombstone eliminazioni locali (`db.js`), risoluzione interattiva dei conflitti e riepilogo locale dei consumi giornalieri dal menu utente (`Sincronizza Cloud`)."
      ]
    },
    {
      "version": "0.1.11",
      "date": "2026-11-27",
      "items": [
        "Risolto errore `ResizeObserver loop completed with undelivered notifications` in libreria differendo le misurazioni di `#libraryControlsWrap` e `#libraryNotebooksScroll` su `requestAnimationFrame` e aggiornando le variabili CSS solo al cambio effettivo di valore."
      ]
    },
    {
      "version": "0.1.10",
      "date": "2026-11-27",
      "items": [
        "Spostata la barra di ricerca e filtri della libreria (`#libraryControlsWrap`) in overlay indipendente sopra la lista quaderni (`#libraryContentStage`), animandola esclusivamente su GPU (`transform` e `opacity`) senza spingere né ridimensionare la griglia sottostante.",
        "Ottimizzata la fluidità dello scorrimento su desktop rimuovendo i `backdrop-filter` ripetitivi dalle singole card, aggiungendo `contain: layout style paint` e sospendendo i micro-sollevamenti hover durante lo scroll attivo.",
        "Aggiunto `AGENTS.md` con le regole fisse del progetto (conferma esplicita prima di ogni modifica e aggiornamento costante di `log.md`)."
      ]
    },
    {
      "version": "0.1.9",
      "date": "2026-11-27",
      "items": [
        "Nascosta automaticamente la barra di ricerca e filtri della libreria (`#libraryControlsWrap`) sotto l'intestazione fissa quando si scorre verso il basso nella griglia/lista quaderni, con ricomparsa fluida allo scorrimento verso l'alto e protezione durante ricerca attiva, focus o drag-and-drop."
      ]
    },
    {
      "version": "0.1.8",
      "date": "2026-11-27",
      "items": [
        "Confinato lo scroll della libreria alla sola sezione quaderni/raccolte (`#libraryNotebooksScroll`) mantenendo fissi header e barra controlli, con scrollbar `.custom-scrollbar` coerente al tema chiaro e scuro dell'app."
      ]
    },
    {
      "version": "0.1.7",
      "date": "2026-11-27",
      "items": [
        "Pulito il meta tag `viewport` in `index.html` impostando `width=device-width, initial-scale=1.0` senza direttive contraddittorie (`user-scalable=no` / `maximum-scale=5.0`), preservando l'isolamento touch del canvas e prevenendo overflow su schermi mobili ridotti."
      ]
    },
    {
      "version": "0.1.6",
      "date": "2026-11-27",
      "items": [
        "Rendering a nastro continuo singolo su profilo isolato `ios` (iPadOS / Apple Pencil Pro) con ridisegno completo dello stroke attivo sull'overlay, finestre tangenti stabilizzate per la stilografica, canvas scratch ampliato, DPR adattivo allo zoom (fino a 3.8x/3.0x) e prediction layer 2x.",
        "Eliminazione delle sbavature a inizio e fine tratto su iPad: filtro anti-hover dopo contatto reale (`buttons === 0 && pressure === 0`), cattura controllata dell'estremità al `pointerup`, stabilizzazione iniziale di atterraggio e filtraggio temporale/spaziale della pressione a 120/240Hz.",
        "Potenziamento del riconoscimento su iPadOS di linee dritte (hold e rilascio), frecce, simboli, triangoli, cerchi, ellissi orientate e rettangoli inclinati tramite pulizia non distruttiva delle estremità (`cleanIosShapePoints` / `cleanIosReleasePoints`), ricampionamento uniforme e semplificazione RDP, senza impatti su Desktop/Surface e Android."
      ]
    },
    {
      "version": "0.1.5",
      "date": "2026-11-26",
      "items": [
        "Risolto l'overflow orizzontale su schermi stretti e smartphone in `#libraryView` e nell'intestazione libreria: adattata la barra azioni mobile (`< 420px`), abilitato il wrap sicuro su viewport molto strette, contenuto lo slot delle transizioni normale/selezione con `overflow-x: clip` e aggiunto `overflow-x-hidden` su `#libraryView` e `html, body`.",
        "Protetti da espansioni orizzontali i controlli filtro/ordinamento, i badge di ricerca nelle breadcrumb, le card in griglia/lista (`min-width: 0`), le miniature a ventaglio delle raccolte e i toast di notifica (`#toastNotification`) con messaggi lunghi."
      ]
    },
    {
      "version": "0.1.4",
      "date": "2026-11-26",
      "items": [
        "Centralizzato il calcolo di `visualViewport` e del clamping ai margini in `floating-menu-position.js` e `floating-menu.js` (rilevando anche resize/scroll della tastiera virtuale e pinch-zoom su iPadOS).",
        "Uniformati `#textSelectionMenu`, `#selectionMenu`, `#selectionStylePopover`, `#colorPickerPopover` e il dock trascinabile `#undoRedoContainer` sull'helper condiviso con flip automatico sotto l'header/dock e ripristino della posizione salvata alla chiusura della tastiera."
      ]
    },
    {
      "version": "0.1.3",
      "date": "2026-11-26",
      "items": [
        "Introdotta architettura a 3 profili dispositivo isolati (`desktop`, `ios`, `android`) in `notebook/platform/profiles`: comportamento Desktop/Surface preservato al 100%, tarature dedicate su iPadOS/Apple Pencil (Safari, Chrome e WKWebView) e profilo Android pronto per future calibrazioni.",
        "Risolto il tratto visivamente spezzato su iPadOS abilitando raccordi circolari continui anche sotto `1.8px`, fallback sicuro degli eventi `pointermove` a pressione `0` durante lo stroke attivo, deduplicazione coalesced e cattura dell'ultimo punto al `pointerup`.",
        "Migliorato il riconoscimento di linee dritte e frecce su iPad/Apple Pencil con pulizia non distruttiva dei micro-ganci di atterraggio/sollevamento e riduzione dell'effetto del micro-jitter 120/240Hz senza introdurre falsi snap su scrittura a mano libera."
      ]
    },
    {
      "version": "0.1.2",
      "date": "2026-11-26",
      "items": [
        "Segnalazione bug diretta su Firestore (`bug_reports`) tramite Auth anonima trasparente senza aprire il client email né esporre indirizzi.",
        "Controlli anti-spam su frontend e regole server (15–1500 caratteri, blocco duplicati/honeypot, cooldown atomico 5 min e limite 3 invii/24h)."
      ]
    },
    {
      "version": "0.1.1",
      "date": "2026-11-26",
      "items": [
        "Menu contestuale del lazo adattivo: mostra solo i controlli pertinenti per inchiostro, solo testo (colore, dimensione font `A- / px / A+`, modifica rapida) o selezione mista (colore unificato).",
        "Corretto il riquadro blu di selezione del lazo dopo duplicazione e incolla."
      ]
    },
    {
      "version": "0.1.0",
      "date": "2026-11-26",
      "items": [
        "Disaccoppiate impostazioni app e anteprima curva pressione dal motore di disegno, con aggiornamento live su `state.settings`.",
        "Unificato il drag & drop orizzontale della toolbar in un componente condiviso riutilizzabile."
      ]
    }
  ]
});
