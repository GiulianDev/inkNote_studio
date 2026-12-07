# Algoritmo di scrittura in InkNote Studio (`v0.5.24`)

Questo documento è la guida di riferimento dell'intera pipeline di scrittura a mano libera in InkNote Studio: spiega prima **in breve il flusso completo del segnale**, poi entra nel dettaglio dei tre pilastri operativi (**lettura dati grezzi**, **filtraggio geometrico** e **resa naturale dell'inchiostro in base alla pressione**), chiarendo **esattamente quali file e funzioni** intervengono in ogni passaggio per rendere semplici e sicure le modifiche future.

---

## 1. Flusso sintetico del segnale e mappa dei file

Quando la punta dello stilo tocca il foglio e si muove fino al sollevamento, il segnale segue questa catena lineare in **8 passaggi**:

```text
[1. Evento hardware Browser / OS]
   pointerdown / pointermove / pointerup (pointerrawupdate opzionale da profilo, disattivato su desktop/iOS/Android)
   └─ src/notebook/tools/dispatcher.js + src/notebook/tools/raw-pointer-helpers.js
        │
        ▼
[2. Lettura dati grezzi, coordinate pagina & normalizzazione pressione]
   getCoalescedEvents() -> pool zero-GC -> coordinate A4 (794×1123) + tilt + pressione [0..1]
   └─ src/notebook/tools/pointer-utils.js + src/notebook/tools/ink/pen-style.js
        │
        ▼
[3. Deduplica pura sub-risoluzione (zero alterazioni XY)]
   scarto campioni duplicati entro minDist zoom-aware con Δp < 0.004
   └─ src/notebook/tools/filters/dedup.js (invocato da src/notebook/tools/ink.js)
        │
        ├──────────────────────────────────────────────────────────┐
        ▼ (in attesa del frame successivo rAF, zero latenza)       ▼ (al tick rAF, batch max 16 pt)
[4a. Preview software a bassa latenza]                             [4b. Filtraggio LIVE geometrico (solo XY)]
   predictionCanvas (bridgePoints + getPredictedEvents / cinematica) 0%: bypass puro 1:1 | 1–100%: One Euro 2D (+ cordino)
   └─ src/notebook/render/prediction.js                              └─ src/notebook/tools/filters/live-stabilizer.js
                                                                    │
                                                                    ▼
                                                           [5. Smorzamento pressione & Espressività inchiostro LIVE]
                                                              createPressureSmoother (0% = 1:1, #pressureSmoothingSlider)
                                                              + spessore (pressione/tilt/velocità/pennino) su overlay
                                                              └─ tools/ink/pen-style.js + render/stroke-renderer.js
                                                                    │
                                                                    ▼ (al pointerup)
                                                           [6. Rilascio, pulizia coda, snap forme & Worker]
                                                              flush cordino, trim coda, eventuali forme/linee
                                                              └─ tools/ink.js + tools/shapes/* + render.worker.js
                                                                    │
                                                                    ▼ (se Arrotondamento post-tratto > 0%)
                                                           [7. Filtraggio POST-TRATTO off-thread -> _postSmoothCache]
                                                              Automatico / Scrittura (Bézier) / Disegno (Chebyshev)
                                                              └─ src/notebook/tools/filters/post-smoothing.js
                                                                    │
                                                                    ▼
                                                           [8. Rendering definitivo su pagina & cache]
                                                              Curva finale (`_renderVectorsCache`) + bitmap `_cacheCanvas`
                                                              └─ render/stroke-renderer.js + stroke-cache.js +
                                                                 ink-ribbon.js + pencil-grain.js + highlighter-layer.js + render.js
```

### Tabella riassuntiva: operazione ↔ file principale

| Fase | Cosa succede al segnale | File coinvolti | Funzioni / Costanti chiave |
|---|---|---|---|
| **1. Cattura input** | Ricezione eventi, palm rejection, anti-hover (`pointerrawupdate` condizionato al profilo, disattivato in `v0.5.11`) | `src/notebook/tools/dispatcher.js`<br>`src/notebook/tools/raw-pointer-helpers.js`<br>`src/notebook/tools/pointer-cancel-helpers.js` | `attachPointerListeners`, `handlePointerDown`, `handlePointerMove`, `handlePointerRawUpdate`, `extractPointerEventsBatch`, `filterUnseenPointerMoveEvents` |
| **2. Dati grezzi & Telemetria** | Proiezione su foglio A4, tilt, pool oggetti, telemetria Hz/quantizzazione su buffer circolari `Float64Array` con snapshot throttled (~14 campioni o `down`/`up`) e contesto pressione pre-risolto `_pressureNormCtx` | `src/notebook/tools/pointer-utils.js`<br>`src/notebook/platform/profiles/capabilities.js` | `getCanvasCoords`, `getCanvasRect`, `isPenEraser`, `createPenCapabilityTracker`, `normalizePenPressureFast` |
| **3. Deduplica pura** | Scarto punti duplicati/troppo vicini senza spostare `(x, y)` | `src/notebook/tools/filters/dedup.js`<br>`src/notebook/tools/ink.js` | `getZoomAwareDedupMinDistPx`, `shouldDiscardDedupPoint`, `moveInkStroke` |
| **4a. Preview istantanea** | Ponte `bridgePoints` + predizione su `predictionCanvas` attivata solo con predizioni native o delta visibile (`>= 0.75 px`), salto sub-pixel (`< 0.45 px` schermo), buffer tipizzati zero-GC (`Float64Array`), singolo `save/restore` e riuso `_pressureNormCtx`/`profile`/`caps` (sospesa col cordino solo quando il raggio su schermo `>= 0.35 px`) | `src/notebook/render/prediction.js`<br>`src/notebook/tools/ink.js`<br>`src/notebook/tools/ink/pen-style.js` | `drawPredictions`, `shouldSkipSubpixelPredictionRedraw`, `computePredictionWidth`, `computePredictionPolylinePoints`, `computeKinematicPredictionPoints`, `shouldSuspendPredictionForLazyString`, `moveInkStroke` |
| **4b. Filtro LIVE** | Smorzamento geometrico (solo XY) dei micro-tremori con memoizzazione `cfg` per tratto (`level`, `scale`, `platform`, `lazyString`) e tetto all'ex `60%` (One Euro 2D + Cordino opzionale a rampa zero-gradino) | `src/notebook/tools/filters/live-stabilizer.js`<br>`src/notebook/tools/tool-shared.js` | `getStabilizerParams`, `shouldSuspendPredictionForLazyString`, `createStrokeStabilizer`, `filterPoint`, `flushTail`, `_processPointerPoint` |
| **5. Inchiostro & Pressione** | Normalizzazione pressione zero-GC tramite contesto pre-risolto (`resolvePressureNormalizationContext`), smorzamento temporale indipendente (`0%` = 1:1) + curve spessore, tilt, velocità, pennino | `src/notebook/tools/ink/pen-style.js`<br>`src/notebook/render/canvas-helpers.js` | `resolvePressureNormalizationContext`, `normalizePenPressureFast`, `normalizePenPressure`, `createPressureSmoother`, `computePressureSmoothingTauMs`, `derivePressureParams`, `computeInkStrokeWidth`, `computeDirectionalNibFactor`, `sliderToBaseSize` |
| **6. Rendering LIVE & Finale** | Disegno incrementale lineare in live (`_liveWidths` su `overlay`), pulizia selettiva per dirty bounding box (`canvas-overlay.js`), rendering immediato su `pointerup` con `renderFullStroke` (zero rasterizzazione `_cacheCanvas` sul main thread) e pre-warm asincrono in background su `render.worker.js` dopo `180 ms` | `src/notebook/render/stroke-renderer.js`<br>`src/notebook/render/canvas-overlay.js`<br>`src/notebook/render/render.js`<br>`src/notebook/render/render-worker-client.js`<br>`src/notebook/render/stroke-cache.js`<br>`src/notebook/render/ink-ribbon.js`<br>`src/notebook/render/pencil-grain.js`<br>`src/notebook/render/highlighter-layer.js` | `drawIncrementalBatch`, `renderStrokeDot`, `shouldRebaseAfterInitialDot`, `trackOverlayDirtyPoints`, `clearActiveOverlayDirtyRect`, `clearCommittedStrokeOverlay`, `clearOverlayBBox`, `renderFullStroke`, `computeFullStrokePointsAndWidths`, `_liveWidths`, `_renderVectorsCache`, `schedulePagePrewarmInWorker`, `shouldPrewarmStrokeInWorker`, `redrawPageCanvas` |
| **7. Filtro POST-TRATTO** | Arrotondamento/vettorializzazione opzionale (default `0%`) eseguito su Web Worker | `src/notebook/tools/filters/post-smoothing.js`<br>`src/notebook/render/render.worker.js`<br>`src/notebook/render/stroke-bitmap-core.js` | `computePostSmoothedPoints`, `classifyStrokeIntent`, `fitHybridGoodNotesStroke`, `fitPolynomialStroke`, `getPostSmoothedStrokePoints` |
| **8. Geometria, Snap & Profili** | Pulizia code stazionarie, snap linee/forme, parametri per Desktop/iOS/Android | `src/notebook/tools/shapes/line-snap.js`<br>`src/notebook/platform/profiles/{desktop,ios,android}.js` | `trimStationaryTail`, `desktopProfile`, `iosProfile`, `androidProfile` |

---

## 2. Dove e come vengono letti i dati grezzi

Tutta la fase di lettura hardware mira a non perdere alcun campione ad alta frequenza (`120–360 Hz`) e a non introdurre allocazioni/Garbage Collector durante la scrittura.

### 2.1 Listener e filtro di accesso (`src/notebook/tools/dispatcher.js`, `raw-pointer-helpers.js`)
1. **Aggancio su `.page-wrapper` (`attachPointerListeners`)**: i listener non stanno sul `<canvas>` ma sul contenitore della pagina, così il pool delle pagine può riciclare i canvas senza interrompere un tratto in corso.
2. **Palm rejection e tipo puntatore (`handlePointerDown` / `handlePointerMove`)**:
   - se `state.palmRejection` è attivo, i contatti `touch` vengono scartati per la scrittura (ammessi solo per Testo/Lazo su selezione attiva), lasciando passare `pen`, `eraser` e `mouse`.
   - **`isPenEraser(e)`** (`pointer-utils.js`) rileva automaticamente la gomma posteriore o il tasto laterale gomma (`pointerType === 'eraser'`, `button === 5`, `buttons & 32`).
3. **Filtro anti-hover (`shouldIgnoreUnpressedPenMove` nei profili `desktop.js` / `ios.js` / `android.js`)**:
   - Su Desktop/Android scarta subito gli eventi `pen` con `buttons === 0 && pressure <= 0`.
   - Su iOS (Apple Pencil Pro con hover) inizia a scartarli appena nello stroke è stato visto un primo valore di pressione reale (`_hasSeenRealPressure`), evitando sbavature quando si solleva la punta.
4. **Sottocampionamento `getCoalescedEvents()` & `pointerrawupdate` condizionale (`raw-pointer-helpers.js`, `dispatcher.js`, `ink.js`)**:
   - In **`v0.5.11`** tutti i profili attivi (`desktopProfile`, `iosProfile`, `androidProfile`) hanno `useRawPointerUpdate: false`: `dispatcher.js` non aggancia il listener `pointerrawupdate`, evitando l'overhead di eventi DOM extra tra un frame e l'altro e prevenendo scarti per `timeStamp` sui campioni coalesced veloci (`_lastRawTimeStamp` / `filterUnseenPointerMoveEvents`).
   - `handlePointerMove` legge comunque `e.getCoalescedEvents()` tramite `extractPointerEventsBatch`, acquisendo in un unico passaggio per frame tutti i sub-campioni generati dal digitalizzatore tra un VSync e l'altro. (Gli helper `raw-pointer-helpers.js` restano disponibili e coperti da test dietro flag `useRawPointerUpdate`).
5. **Telemetria hardware a zero allocazioni (`capabilities.js`, `dispatcher.js`)**:
   - `dispatcher.js` invoca `recordPenCapabilityEvent(e)` solo per eventi `pen`/`eraser`, saltando gli eventi di hover ripetuti una volta rilevato `hoverSupported` e forzando l'aggiornamento ai confini `pointerdown` / `pointerup` / `pointercancel`.
   - `createPenCapabilityTracker` (`capabilities.js`) usa buffer circolari preallocati su `Float64Array` (nessun `arr.shift()`, nessun `.slice().sort()`) e ricalcola `_cachedSnapshot` tramite insertion sort in-place zero-GC solo in modo throttled/piggyback ogni `14` campioni o ai confini `pointerdown`/`pointerup`, anziché ad ogni `pointermove` o tick `rAF` (fino a `240 Hz`).

### 2.2 Conversione in coordinate logiche e struttura punto grezzo (`src/notebook/tools/pointer-utils.js`)
La funzione **`getCanvasCoords(e, canvas, fallbackPointerType)`** trasforma ogni singolo `PointerEvent` in un oggetto punto riutilizzato dal pool `_pointPool` (max `2000` elementi per zero-GC):
- **Coordinate A4 (`x`, `y`)**: proiettate su pagina logica `794 × 1123` tramite `getCanvasRect(canvas)` (cache `_strokeRect` invalidata solo a cambio zoom/pan o fine tratto).
- **Inclinazione (`tiltX`, `tiltY`)**: letta direttamente in gradi se disponibile, oppure convertita trigonometricamente da `altitudeAngle` e `azimuthAngle` (WebKit/iPadOS) tramite `extractEventTilt` (`pen-style.js`).
- **Pressione grezza normalizzata (`pressure`)**: passata a `normalizePenPressureFast(...)` (`pen-style.js`) usando il contesto **`_pressureNormCtx`** pre-risolto una sola volta sullo stroke (`resolvePressureNormalizationContext` in `beginInkStroke` / `_ensureStrokePressureContext` in `ink.js`, con fallback memoizzato in `pointer-utils.js`) al posto di ricalcolare `getPressureParams()`, `getPenCapabilities()`, `getDeviceProfile()` e `Math.pow(2.2, ...)` ad ogni singolo campione coalesced. Se il driver invia `pressure <= 0` al tocco iniziale (caso noto su iPadOS), il flag `_pressureFallback = true` permette a `_processPointerPoint` (`tool-shared.js`) di correggere retroattivamente i primi campioni appena arriva il primo valore reale (`_pendingInitialPressure`).
- **Timestamp (`timeStamp`)**: conservato fedelmente fin da `points[0]` in `beginInkStroke` (`ink.js`) e sui punti filtrati `smoothedPoint` in `tool-shared.js`, requisito fondamentale per la velocità `One Euro` e per il gaussiano spazio-temporale.

---

## 3. Dove avviene il filtraggio (separato dallo stile)

I filtri sono **completamente agnostici allo strumento**: Penna (`marker`), Matita (`pencil`) e Stilografica (`pen`) condividono identica logica di deduplica, stabilizzazione live e smoothing post-tratto. Tutte le trasformazioni geometriche vivono in `src/notebook/tools/filters/`.

### 3.1 Livello 1 — Deduplica pura in distanza (`src/notebook/tools/filters/dedup.js`)
Chiamata **immediatamente** in `moveInkStroke` (`src/notebook/tools/ink.js`) prima ancora di accodare il batch per `rAF`:
- **`getZoomAwareDedupMinDistPx(profile, { refreshTier, scale })`**: calcola la soglia minima in coordinate pagina tra `0.12` e `0.68 px`, adattata al refresh dello stilo (`promotion` vs `standard`) e scalata inversamente allo zoom (`1 / max(1, scale)` fino a `0.25x`), così disegnando molto ingranditi non si perdono dettagli.
- **`shouldDiscardDedupPoint(prevPt, nextPt, minDist, 0.004)`**: restituisce `true` **solo** se `hypot(dx, dy) < minDist` **e** la variazione di pressione `|Δp| < 0.004`.
- **Garanzia a `0%`**: nessuna coordinata `(x, y)` già catturata viene spostata o mediata (niente centroidi nascosti).

### 3.2 Livello 2 — Filtro LIVE geometrico (solo XY) durante la scrittura (`src/notebook/tools/filters/live-stabilizer.js`)
Eseguito al tick di `requestAnimationFrame` dentro `_processPointerPoint` (`src/notebook/tools/tool-shared.js`) mentre i punti vengono aggiunti al tratto corrente (`stroke.points`). Regola **esclusivamente le coordinate `(x, y)`** lasciando intatta la pressione (gestita separatamente in § 4.1) ed è pilotato dallo slider per-strumento **Stabilizzazione live (`#stabilizationSlider`, `0–100%`, default `30`)** e dalla spunta **Effetto cordino (`#lazyStringToggle`)**:

1. **A `0%` (`stabilization < 0.005`) — Modalità `bypass`**:
   - Nessun filtro su `(x, y)`, nessun cordino, nessuna correzione d'atterraggio (`landingStabilizePx` in `tool-shared.js` è disattivato sotto `0.5%` e scala progressivamente fino al `25%`), deadzone ridotta a `0.01 px`. Le coordinate e la pressione restano **1:1 grezze** (al netto della sola deduplica § 3.1).
2. **Tra `1%` e `100%` — One Euro Filter 2D isotropico con discretizzazione FOH (`filterPoint`)**:
   - L'intero intervallo `1..100%` è stato **traslato verso il basso** e calibrato per offrire maggiore sensibilità ai bassi valori: l'ex `60%` rappresenta ora il nuovo **`100%`**, evitando qualsiasi alterazione eccessiva del tratto anche a fine corsa.
   - Calcola la velocità vettoriale filtrata $\|\vec{v}_{\text{filt}}\|_2$ (`EMA` con `dCutoff: 9.0 → 4.5 Hz`):
     $$f_c = f_{\min} + \beta \cdot \|\vec{v}_{\text{filt}}\|_2 + k_{\text{fast}} \cdot \max\bigl(0,\ \|\vec{v}_{\text{filt}}\|_2 - 140\bigr)$$
   - Applica la soluzione analitica esatta **First-Order Hold (FOH)** (`e = exp(-a)`, `φ = (1 - e)/a`), invariante al refresh rate (`60 / 120 / 240 Hz`) e perfettamente isotropa tra assi e diagonali:
     - **Passaggio graduale `0 → 1%` & mano lenta** (`<= 140 px/s`): `minCutoff` parte quasi trasparente (**`95.0 → 7.20 Hz`** su curva continua $C^\infty$, `~44 Hz` a `30%`, `7.20 Hz` a `100%`), rendendo il passaggio da `0` a `1` impercettibile e dando controllo fine su tutta la fascia bassa;
     - **A mano veloce o su spigoli rapidi** (`> 140 px/s`): `beta` (`2.10 → 0.132`) e `fastSlope` (`0.68 → 0.12`) alzano subito `fc` azzerando il ritardo.
   - **Scala reattività per piattaforma (`cutoffScale`)**: `1.0` Desktop, `1.08` Android, `1.35` iOS (con `minDeadzonePx` su `ios.js` ridimensionata al tetto `0.70 px`).
   - **Protezione punte ferme e micro-occhielli**: `baseDeadzone` (`0..0.115 px`) e `restDeadzone` (`curva Hill` spostata con `k = 0.19`, esponente `2.6`) restano pressoché nulli a `1–15%` (`~0 px` a `1%`, `~0.02 px` a `5%`) e salgono solo nella fascia media/alta fino a `1.38–1.85 px` per fermare il tremolio a punta immobile, disattivandosi istantaneamente su `isProgressiveCurve`.
3. **Effetto cordino opzionale (`lazyString = true`)**:
   - Nessun gradino fisso iniziale: `lazyRadius` segue la curva convessa `(t^{1.55} · 7.20 px) / zoom` partendo da `~0.002 px` a `1%` (`~0.19 px` a `10%`, `~1.09 px` a `30%`) fino a **`7.20 px / zoom`** al `100%` (ex `60%`).
   - La preview predittiva su `.prediction-canvas` viene sospesa da `shouldSuspendPredictionForLazyString` (`ink.js`) solo quando il raggio su schermo raggiunge **`>= 0.35 px`**, eliminando lo scatto di latenza al passaggio `0 → 1` con cordino attivo.
   - Al sollevamento (`pointerup`), `endInkStroke` (`ink.js`) chiama **`flushTail`** per chiudere dolcemente il gap residuo con un arco tangente quadratico (2–5 punti) solo se la velocità d'uscita supera `35 px/s`, evitando puntine o scatti quando ci si ferma piano.

### 3.3 Livello 3 — Filtro POST-TRATTO off-thread (`src/notebook/tools/filters/post-smoothing.js`)
Agisce **solo dopo `pointerup`** (`endInkStroke` in `ink.js`) nel thread dedicato di **`src/notebook/render/render.worker.js`** (senza bloccare la UI né i tratti successivi). Non sovrascrive mai `stroke.points`, ma salva il risultato nella cache non-enumerabile `stroke._postSmoothCache` (serializzata e preservata anche da `stroke-bitmap-core.js`):

- **Default Fase 1 = `0%` (`smoothness <= 0.005`)**: **bypass completo**. `computePostSmoothedPoints` ritorna i punti invariati, e in `stroke-geometry.js` sia `computeCurveWeight(0)` (`0`) sia `computeSegmentSteps(segLen, 0)` (`1`) disattivano le suddivisioni Catmull-Rom, rendendo il tratto finale identico a quello disegnato in live.
- **Quando `Arrotondamento post-tratto > 0%` (`#smoothingSlider`)**:
  - **`auto` — Automatico (Ibrido)** *(default selettore)*: esegue `classifyStrokeIntent(pts)` in O(n) su corda ampia **`>= 11.0 px`** (immune al micro-jitter `120/240 Hz`). Tratti brevi o con cambi netti (`'writing'`) passano al filtro morbido **Scrittura**, mentre archi e curve ampie (`'drawing'`) passano a **Disegno**.
  - **`hybrid` — Scrittura**: densificazione sparsa su velocità reale normalizzata per `captureScale`, lieve pre-pulizia gaussiana (`<= 0.28`, `buildGaussianSmoothedPoints`), rilevazione cuspidi (`_findCornerIndices` su corda `5 px` per proteggere `L`, `V`, angoli) e fitting con **Cubiche di Bézier di Philip Schneider** (`fitHybridGoodNotesStroke`, tolleranza `0.025..1.20 px`), ricampionando pressione/tilt/velocità lungo l'arco (`_sampleAttributesAtArc`).
  - **`polynomial` — Disegno (Fluido)**: densificazione Catmull-Rom, lieve pre-pulizia, split sugli spigoli (`7 px`) e fitting **polinomiale ortogonale di Chebyshev** (`fitPolynomialStroke`, grado `3..5` con guardia anti-Runge sugli span corti, tolleranza `0.06..9.0 px`).
- **Forme geometriche, frecce, linee e evidenziatore**: le forme riconosciute (`shapes.js`) salvano esplicitamente `smoothing: 0` per mantenere geometria matematica esatta; l'evidenziatore e i tratti tratteggiati saltano il post-smoothing Worker.

---

## 4. Dove lavoriamo sull'inchiostro: pressione e tratto naturale (leggero vs pesante)

La resa espressiva del tratto (linee sottili a sfioramento, corpose premendo, variazioni di velocità, inclinazione e pennino stilografico) è completamente separata dai filtri ed è divisa in **due stadi**: **normalizzazione della pressione** + **calcolo dello spessore e resa grafica**.

### 4.1 Stadio A — Normalizzazione hardware e smoothing temporale della pressione
1. **`normalizePenPressure` (`src/notebook/tools/ink/pen-style.js`, invocata in `pointer-utils.js::getCanvasCoords`)**:
   Converte il valore grezzo `e.pressure` del browser nel valore normalizzato `[0.005 .. 1.0]`:
   - **Slider «Sensibilità» utente (`settings.pressureSensitivity`, `0..100`, default `50`)**: applica $\text{userGain} = 2.2^{(\text{sensitivity} - 50) / 50}$ (`~0.45x` a `0`, `1.0x` a `50`, `2.2x` a `100`).
   - **Stilo senza sensore di pressione (`hasDynamicPressure === false`)**: rilevato dal capability tracker (`capabilities.js`) dopo `>= 14` campioni quasi costanti (`spread < 0.0025`, `pMin >= 0.20`, es. Apple Pencil USB-C); mappa il valore fisso a una pressione neutra controllata (`0.16..0.72`).
   - **Checkbox «Auto-range pressione stilo» (`settings.adaptivePressure`, `#adaptivePressureToggle`, default `true`)**:
     - Se **attiva (`true`, consigliata su iPad / Apple Pencil)**: legge `pressureMin` e `pressureMax` osservati nella sessione in `capabilities.js` per sottrarre un eventuale pavimento minimo residuo (`0.045..0.24`) ed espandere dinamicamente i driver che saturano sotto `1.0` (es. Safari/iPadOS che si ferma intorno a `0.58`).
     - Se **disattivata (`false`, consigliata su Surface / PC per controllo rigoroso)**: usa direttamente i parametri fissi del profilo piattaforma (`baseGain`: `1.0` Desktop/Surface 1:1, `1.12` Android, `1.54` iOS + `responseGamma = 0.94`).
   - **Soft-knee dolce sopra `0.80`**: evita che premendo forte il tratto saturi di colpo al massimo spessore (`0.80 + (scaled - 0.80) / (1 + (scaled - 0.80) * 1.4)`).
2. **Smorzamento temporale della sola pressione (`createPressureSmoother` & `computePressureSmoothingTauMs` in `src/notebook/tools/ink/pen-style.js`, invocati in `tool-shared.js::_processPointerPoint` e `pressure-preview.js`)**:
   - Completamente disaccoppiato dalla **Stabilizzazione live** XY: è regolato dallo slider indipendente per singolo strumento **Smorzamento pressione** (`#pressureSmoothingSlider`, `0–100%`, **default `0`** salvato su `toolbarSettings.tools[tool].pressureSmoothing`).
   - **A `0%` (`pressureSmoothing <= 0.005`)**: `tauMs = 0 ms`, **bypass puro 1:1** della pressione normalizzata su tutte le piattaforme (Desktop/Surface, iPadOS, Android), zero media temporale e zero ritardo sulle variazioni di spessore.
   - **Tra `1%` e `100%`**: calcola $\tau = 2 + t^{1.35} \cdot 43\text{ ms}$ (`2..45 ms`) e applica la media mobile esponenziale invariante al refresh rate $w = 1 - e^{-\Delta t / \tau}$ preservando i campioni `_pressureFallback`.

### 4.2 Stadio B — Da pressione/tilt/velocità allo spessore naturale (`pen-style.js` & `stroke-renderer.js`)
Al `pointerdown` (`beginInkStroke` in `ink.js`), i 5 slider delle Impostazioni inchiostro (`pressureLight`, `pressureHeavy`, `pressureCurve`, `pressureSensitivity`, `pressureSpeedWeight`) vengono convertiti da **`derivePressureParams`** (`pen-style.js`) e salvati sullo stroke via **`cloneInkParams`** (così cambiare le impostazioni dopo non altera i vecchi appunti):
- **`lightMul`** (`0.06 .. 0.90`, default `pressureLight = 14` → `~0.18x`)
- **`heavyMul`** (`1.00 .. 5.00`, default `pressureHeavy = 340` → `3.40x`)
- **`curve`** (`0.65 .. 4.20`, gamma continuo, default `pressureCurve = 34` → `~1.88`)
- **`speedWeight`** (`0 .. 0.55`, default `pressureSpeedWeight = 20` → `0.11`)

La funzione **`computeInkStrokeWidth(tool, baseSize, pressure, tiltNorm, speedNorm, taper, inkParams)`** in **`src/notebook/tools/ink/pen-style.js`** (chiamata tramite `computeStrokeWidth` in **`src/notebook/render/stroke-renderer.js`**, partendo da `sliderToBaseSize` in `canvas-helpers.js`) modella diversamente ciascuno strumento:

1. **Stilografica (`'pen'`) — Massima espressività calligrafica**:
   - **Pressione**: `w = baseSize * (lightMul + p^curve * (heavyMul - lightMul))`.
   - **Inclinazione (`computeTiltNorm`: deadzone `<= 24°`, rampa fino `64°`)**: allarga fino a `+82%` (`*(1 + tiltNorm * 0.82)`).
   - **Velocità**: nei tratti rapidi snellisce progressivamente fino al `48%` (`*(1 - speedNorm * effectiveSpeedW)`), dando scioltezza ai filetti veloci.
   - **Pennino direzionale (`computeDirectionalNibFactor` & `getPointNibFactor` in `stroke-renderer.js`)**: attivo **solo** per `'pen'`. Valuta la tangente su una corda minima (`5–6 px`) per resistere al micro-jitter e modula lo spessore tra `0.80x` (traversali/ascendenti sottili) e `1.14x` (aste discendenti più piene).
   - **Rastremazione dinamica attacco/stacco (`computeDynamicExitTaper` in `stroke-renderer.js`)**: attacco morbido (`0.86`, `0.94`) e punta finale rastremata al `pointerup` in base alla velocità di uscita e al calo di pressione sugli ultimi 4 punti (`0.96 -> ~0.38` a stacco rapido).
2. **Penna (`'marker'`) — Scrittura controllata da appunti**:
   - Usa una curva con **soft-knee** (`(3.6 * mNorm) / (1 + 2.6 * mNorm)`) tra un minimo contenuto (`0.14..0.50x`) e un massimo stabile (`1.12..1.32x`), quasi insensibile a inclinazione (`+4%`) e velocità (`<= -10%`), per garantire tratti leggibili e costanti negli appunti lunghi senza sbalzi eccessivi.
3. **Matita (`'pencil'`) — Effetto grafite e chiaroscuro su tilt**:
   - Escursione moderata su pressione (`pencilLight >= 0.28x`, `pencilHeavy <= 2.6x`) ma **fortissima risposta all'inclinazione (`*(1 + tiltNorm * 1.45)`)** per fare ombreggiature realistiche coricando la punta.
   - Resa visiva in **`src/notebook/render/pencil-grain.js`**: nastro single-pass riempito con tile procedurale grafite `96×96` + scaglie deterministiche (`_drawPencilFlakesFromSpine`) la cui densità e dispersione esterna aumentano con pressione e inclinazione.
4. **Evidenziatore (`'highlighter'`)**:
   - Larghezza `baseSize * 4.0`, modulazione leggera (`0.85..1.15x` con pressione, `-15%` con velocità) e micro-jitter organico sui bordi (`getDisplayPoints` in `stroke-renderer.js`).

### 4.3 Come viene disegnato lo spessore variabile su canvas e cache (`stroke-renderer.js`, `canvas-overlay.js`, `stroke-cache.js`, `ink-ribbon.js`, `highlighter-layer.js`)
- **In tempo reale (`beginInkStroke` + `drawIncrementalBatch` + `canvas-overlay.js`)**:
  - Al `pointerdown`, `renderStrokeDot(..., { applyHighlighterComposite: false, applyOpacity: false })` disegna il punto iniziale con opacità piena sul layer overlay (lasciando la gestione di trasparenza e fusione al CSS dell'`overlayCanvas` / `.hd-live-canvas`, evitando doppie opacità su `p0`).
  - `shouldRebaseAfterInitialDot(stroke)` abilita il rebase del punto iniziale solo quando è strettamente necessario (`pencil` con grafite semitrasparente o tratti tratteggiati/punteggiati non highlighter, oltre alle correzioni retroattive `_pendingInitialPressure` o `landingStabilizePx`): per `Penna` (`marker`), `Stilografica` (`pen`) ed `Evidenziatore` (`highlighter`) solidi con pressione reale il frame 2 non svuota né ridisegna l'overlay, ma prosegue direttamente con i nuovi segmenti da `drawnIdx = 0`.
  - Su tutte le piattaforme `drawIncrementalBatch` disegna **solo i nuovi segmenti** da `fromIdx` a `n` in modalità lineare pura tramite trapezi rastremati + cerchi di giunzione, riusando `_liveWidths`, mentre `trackOverlayDirtyPoints` aggiorna incrementalmente in `O(batch)` il solo bounding box sporco (`_overlayDirtyBBox` / `_hdDirtyBBox`). Sia negli eventuali rebase (`clearActiveOverlayDirtyRect`) sia alla chiusura del tratto (`clearCommittedStrokeOverlay` in `endInkStroke`), viene ripulito tramite `clearOverlayBBox` / `clearHdLiveBBox` **solo il rettangolo sporco** al posto del `clearRect` su tutta la pagina A4 (azzerando `_overlayDirty` così il `pointerdown` successivo in `dispatcher.js` evita ulteriori `clearOverlay` ridondanti).
- **Render definitivo, Zoom HD & Bitmap cache asincrona (`_renderFinalStroke`, `computeFullStrokePointsAndWidths`, `schedulePagePrewarmInWorker`)**:
  - `computeFullStrokePointsAndWidths` riusa direttamente **`_liveWidths`** quando `renderPts === stroke.points` (es. `smoothing = 0`), evitando di ricalcolare curve di pressione/tilt sui punti già disegnati in live, e salva i vettori risultanti (`renderPts`, `widths`) nella cache non-enumerabile **`_renderVectorsCache`** (condivisa tra canvas principale, `renderStrokeOntoHdRegion`, `buildStrokeBitmap` e export PDF vettoriale, e invalidata automaticamente al ritorno di `_postSmoothCache` dal Worker o via `invalidateStrokeBBox`).
  - Al `pointerup` (`_renderFinalStroke` in `ink.js`), i tratti definitivi vengono disegnati subito in **singola passata immediata con `renderFullStroke`** direttamente su `pageData.ctx` (e `redrawPageCanvas(..., { dirtyRect, skipCacheBuild: true })` per l'evidenziatore e per il ritorno `_postSmoothCache`, così eventuali tratti già cachati usano la propria bitmap senza allocarne di nuove sul main thread). In questo modo `_renderVectorsCache` viene popolata subito per il layer `.hd-canvas`, mentre la rasterizzazione di **`_cacheCanvas`** viene spostata interamente in background in **`render.worker.js`** (`schedulePagePrewarmInWorker(..., { delayMs: 180 })` in `render-worker-client.js`), che parte `180 ms` dopo la fine del tratto (saltando i tratti con `_postSmoothPending` tramite `shouldPrewarmStrokeInWorker`) senza gravare sullo stacco penna.
  - Per `Penna` (`100%` opacità default) e `Stilografica` opache il percorso viene riempito in passata unificata; se l'opacità è `< 100%`, `_cacheCanvas` (o `_strokeScratchCanvas`) evita pallini più scuri ai giunti tra un trapezio e il successivo.
  - Per l'`Evidenziatore`, `src/notebook/render/highlighter-layer.js` (`computeHighlighterLayerParams`, `acquireClearedHighlighterLayer`) fonde tutti i tratti evidenziatore della pagina su un livello offscreen unificato sotto l'inchiostro in `multiply`/`screen`, mantenendo colore uniforme alle sovrapposizioni.

---

## 5. Preview a bassa latenza (`.prediction-canvas`)

Tra un evento `pointermove` e il tick `rAF` successivo:
- **Preview software unificata su `.prediction-canvas` (`src/notebook/render/prediction.js`, `ink.js`, `pen-style.js`)**:
  Su `predictionCanvas` (`{ desynchronized: true }`), `moveInkStroke` invoca `drawPredictions` **solo** quando esistono eventi nativi `e.getPredictedEvents()` oppure un ponte reale visibile (`pending.length >= 2` o distanza dal punto committato `>= 0.75 px`, ripulendo l'eventuale bbox residuo solo se necessario invece di eseguire ad ogni `pointermove` a stilo fermo o appena deduplicato). Inoltre:
  - **Filtro sub-pixel (`shouldSkipSubpixelPredictionRedraw`)**: senza predizioni hardware native, se la punta in attesa è avanzata di `< 0.45 px` su schermo sullo stesso tratto dall'ultimo frame predetto, evita la coppia `clearRect` + ridisegno ridondante;
  - **Percorso zero-GC e riuso contesto**: `moveInkStroke` passa il contesto pre-risolto (`profile`, `caps`, `_pressureNormCtx`, `viewport.scale`) a `drawPredictions` e `computePredictionWidth(..., { pressureCtx })` (`normalizePenPressureFast`); la polilinea ponte + estrapolazione cinematica anti-overshoot (`_appendKinematicScratch`) e il calcolo spessore usano buffer `Float64Array` riutilizzabili senza allocare array temporanei o segmenti intermedi;
  - **Singolo `save/restore` e path batched**: cancellazione selettiva del vecchio dirty bbox (`clearRect`) e disegno della nuova preview avvengono in un'unica coppia `ctx.save()/restore()`, unificando in un solo `beginPath() ... stroke()` sia la modalità lineare (`stabilization < 0.5%`) sia gli strumenti a spessore costante (`highlighter`) e mantenendo la rastremazione quadratica progressiva per `pen`/`marker`/`pencil`.
  - Quando è attivo l'**Effetto cordino** (`lazyString`), `shouldSuspendPredictionForLazyString` sospende la preview predittiva (pulendo un eventuale bbox attivo) solo quando il raggio su schermo del cordino è percettibile (`>= 0.35 px`).
- *(Nota architetturale `v0.5.16`)*: `DelegatedInkTrailPresenter` (`navigator.ink`) è stata rimossa definitivamente perché agisce solo come hint compositore a valle dei `PointerEvent` (stessi campioni/latenza lato JS) introducendo un tratto OS separato a spessore fisso non coerente con la pipeline espressiva InkNote.

---

## 6. Differenze per piattaforma (`src/notebook/platform/profiles/`)

La famiglia piattaforma è rilevata allo startup in `src/shared/core/platform.js` (`desktop`, `ios`, `android`) e seleziona uno dei tre profili dichiarativi:

| Parametro | Windows / Desktop / Surface (`desktop.js`) | iPadOS / iOS + Apple Pencil (`ios.js`) | Android + S Pen / USI (`android.js`) |
|---|---|---|---|
| **Gain base pressione / Gamma** | `1.0` / nessuna (`1:1`) | `1.54` / gamma `0.94` | `1.12` / nessuna |
| **Spessore min render (`minRenderWidthPx`)** | `0.22 px` | `0.30 px` | `0.25 px` |
| **Deduplica coalesced base** | `0.65 px` *(scalata `0.12..0.68 px`)* | `1.15 px` *(scalata `0.12..0.68 px`)* | `0.85 px` *(scalata `0.12..0.68 px`)* |
| **`pointerrawupdate`** | Disattivo (`pointermove` + `getCoalescedEvents`) | Disattivo (`pointermove` + `getCoalescedEvents`) | Disattivo (`pointermove` + `getCoalescedEvents`) |
| **Scale cutoff One Euro live** | `1.00x` | `1.35x` | `1.08x` |
| **Stabilizzazione atterraggio** | Disattiva (`0`) | `2.6 px` *(solo se filtro `>= 0.5%`)* | `2.0 px` *(solo se filtro `>= 0.5%`)* |
| **Rendering live** | `drawIncrementalBatch` lineare puro | `drawIncrementalBatch` lineare puro | `drawIncrementalBatch` lineare puro |
| **DPR max Overlay / Zoom / Pred** | `2.0x` / `1.5x` / fino `2.0x` | `3.0x` / `1.85x` (cap `3.8x`) / `2.0x` | `2.5x` / `1.65x` (cap `3.6x`) / `1x..2x` |

---

## 7. Guida rapida alle modifiche («Dove mettere le mani»)

- **Cambiare come arrivano gli eventi stilo, palm rejection o anti-hover**: `src/notebook/tools/dispatcher.js` + `src/notebook/platform/profiles/{desktop,ios,android}.js`.
- **Cambiare la distanza minima di deduplica grezza**: `src/notebook/tools/filters/dedup.js` (`getZoomAwareDedupMinDistPx`, `shouldDiscardDedupPoint`).
- **Tarare quanto smorza lo slider «Stabilizzazione live» (solo XY) o il cordino**: `src/notebook/tools/filters/live-stabilizer.js` (`getStabilizerParams`, `createStrokeStabilizer`, `flushTail`).
- **Tarare lo slider per-strumento «Smorzamento pressione»**: `src/notebook/tools/ink/pen-style.js` (`computePressureSmoothingTauMs`, `createPressureSmoother`).
- **Tarare i filtri post-scrittura (`Automatico`, `Scrittura`, `Disegno`) o il classificatore scrittura/disegno**: `src/notebook/tools/filters/post-smoothing.js` (`classifyStrokeIntent`, `fitHybridGoodNotesStroke`, `fitPolynomialStroke`, `buildGaussianSmoothedPoints`).
- **Modificare come la pressione, l'inclinazione, la velocità o il pennino rendono i tratti leggeri o pesanti**: `src/notebook/tools/ink/pen-style.js` (`normalizePenPressure`, `derivePressureParams`, `computeInkStrokeWidth`, `computeDirectionalNibFactor`) e, per il taper d'uscita/disegno poligoni, `src/notebook/render/stroke-renderer.js` (`computeDynamicExitTaper`, `drawIncrementalBatch`, `renderFullStroke`).
- **Modificare grana della Matita o fusione uniforme dell'Evidenziatore**: rispettivamente `src/notebook/render/pencil-grain.js` e `src/notebook/render/highlighter-layer.js`.
