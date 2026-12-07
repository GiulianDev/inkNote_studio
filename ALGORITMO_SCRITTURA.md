# Algoritmo di scrittura in InkNote Studio (`v0.5.10`)

Questo documento descrive in dettaglio l'intera pipeline di scrittura a mano libera in InkNote Studio: dalla cattura dell'evento grezzo del puntatore fino al rendering finale su pagina e all'offload in Web Worker, passando per la **deduplica pura in distanza adattiva allo zoom senza mutazioni XY** (`tools/filters/dedup.js`), il filtro live continuo **One Euro Filter 2D isotropico** con rampa progressiva 1–100% e **Effetto cordino opzionale** (`tools/filters/live-stabilizer.js`), la **separazione netta tra filtri ed espressività di pressione/inclinazione** (`tools/ink/pen-style.js`), il **rendering live unificato su tutte le piattaforme tramite `drawIncrementalBatch` puro lineare** (nessuna curva di post-smoothing in tempo reale), i **3 filtri post-tratto off-thread** (`tools/filters/post-smoothing.js`, default **Fase 1 = `0%`**) e i profili dedicati per **Windows/Surface**, **iPadOS/iOS** e **Android**.

---

## 1. Panoramica della pipeline end-to-end e organizzazione modulare

Ogni tratto attraversa 4 fasi ordinate con responsabilità separate nei moduli sotto `src/notebook/`:

1. **Cattura & normalizzazione input** (`tools/dispatcher.js`, `tools/raw-pointer-helpers.js`, `tools/pointer-utils.js`, `tools/ink/pen-style.js`, `tools/ink.js`)
   - Listener `pointerdown` / `pointermove` / `pointerrawupdate` *(passivo su `desktopProfile`)* / `pointerup` / `pointercancel` agganciati al wrapper pagina (`.page-wrapper`), con deduplicazione temporale automatica tra `pointerrawupdate` e `pointermove`.
   - Rilevamento piattaforma, palm rejection, gomma posteriore/tasto laterale (`isPenEraser`) ed estrazione dei sub-campioni hardware `getCoalescedEvents()`.
   - Conversione in coordinate logiche pagina (`794 × 1123`) su oggetti preallocati (pool zero-GC) conservando fedelmente `timeStamp` anche su `points[0]` e sui punti filtrati live.
   - Stile ed espressività del tratto separati in `tools/ink/pen-style.js` (normalizzazione pressione cross-device, curva min/max/gamma, influenza velocità e modulazione direzionale del pennino/inclinazione): i filtri restano **agnostici allo strumento** (identici tra Penna, Matita e Stilografica), mentre cambia solo la risposta espressiva in `pen-style.js`.
2. **Telemetria hardware & deduplica pura in distanza** (`platform/capabilities.js`, `tools/filters/dedup.js`, `tools/ink.js`)
   - Aggiornamento del tracker hardware (`createPenCapabilityTracker`) su tempi penna, frame rate reale schermo, pressione min/max e quantizzazione stilo.
   - Scarto puro dei campioni duplicati sub-risoluzione (`getZoomAwareDedupMinDistPx` + `shouldDiscardDedupPoint`): scarta esclusivamente i campioni troppo vicini al punto precedente con variazione pressione `< 0.004`, **senza mai alterare le coordinate `(x, y)` già catturate**.
3. **Preview istantanea (`DelegatedInkTrailPresenter` + Predizione) + Batching `rAF` + Rendering live incrementale unificato** (`render/delegated-ink.js`, `render/prediction.js`, `tools/filters/live-stabilizer.js`, `tools/tool-shared.js`, `render/stroke-renderer.js`)
   - Su Edge / Chrome / WebView2 (`desktopProfile`), i movimenti penna aggiornano direttamente il compositore Windows Ink via `navigator.ink.requestPresenter()`; su tutti gli altri runtime (o in attesa del presenter) subentra la predizione software su `predictionCanvas` (spezzata lineare grezza a `stabilization < 0.005`, raccordo curvo leggero solo quando il filtro live è attivo).
   - Al tick di `requestAnimationFrame`, i punti passano nel filtro live O(1) (`createStrokeStabilizer` — **One Euro Filter 2D isotropico** + eventuale **Effetto cordino**) e vengono disegnati in tempo reale su **tutte le piattaforme** esclusivamente tramite **`drawIncrementalBatch` lineare puro** sull'`overlayCanvas` (o su `.hd-live-canvas` oltre il `150%` di zoom), senza ricalcoli Catmull-Rom né nastro continuo live.
4. **Rilascio, fitting post-tratto off-thread e commit finale** (`tools/ink.js`, `tools/shapes/line-snap.js`, `tools/filters/post-smoothing.js`, `render/render.worker.js`, `render/stroke-bitmap-core.js`, `render/stroke-renderer.js`, `render/ink-ribbon.js`, `render/highlighter-layer.js`, `render/render.js`)
   - Pulizia conservativa delle code stazionarie (`tools/shapes/line-snap.js::trimStationaryTail`) e riconoscimento opzionale di linee/forme/frecce/simboli (le forme riconosciute salvano `smoothing: 0` esplicito e mantengono geometria matematica esatta).
   - Se `Arrotondamento post-tratto = 0` *(default Fase 1)*, nessun filtro curvo viene eseguito e il tratto resta fedele 1:1 al segnale catturato/stabilizzato. Se attivo (`> 0`), `render.worker.js` calcola `_postSmoothCache` off-thread (`auto`, `hybrid` o `polynomial`) e serializza/ripristina la cache tra main thread e Worker (`stroke-bitmap-core.js`), ridisegnando in modo silenzioso il solo `dirtyRect`.
   - **Opacità e compositing per strumento**: `Penna` (`marker`) parte a `1.0` (`100%`) saltando `_strokeScratchCanvas` offscreen nei tratti standard; con opacità `< 100%` o grana grafite (`pencil`), i tratti di scrittura sovrapposti si inscuriscono naturalmente alle intersezioni, mentre l'`Evidenziatore` (`0.35`, con *scribble-to-erase* disabilitato) viene fuso su un livello offscreen unificato (`_drawUnifiedHighlighterPass`) sotto i tratti di penna per mantenere colore e trasparenza uniformi senza inscurire le sovrapposizioni.

---

## 2. Cosa succede ai punti grezzi rilevati

### 2.1 Ricezione eventi e filtraggio iniziale (`dispatcher.js`)
- I listener sono collegati a `.page-wrapper` così il Pool pagine può riassegnare dinamicamente i `<canvas>` senza perdere l'inizio del tratto.
- **Palm rejection e tool guard**: se `palmRejection` è attivo e lo strumento non è Testo o Lazo su selezione attiva, gli input `touch` vengono ignorati e vengono accettati solo stilo (`pen` / `eraser`) o mouse.
- **Scarto dell'hover involontario**: durante `pointermove`, il profilo dispositivo (`shouldIgnoreUnpressedPenMove`) scarta eventi penna con `buttons === 0 && pressure <= 0`:
  - su **Desktop/Android** sempre;
  - su **iOS/Apple Pencil Pro** appena nello stroke è già arrivata una pressione reale (`_hasSeenRealPressure`), evitando sbavature quando la punta si solleva entrando in hover.
- **Gestione `pointercancel` (`pointer-cancel-helpers.js`)**: se il sistema operativo interrompe il gesto (palmo su iPad, Scribble di sistema, gesto touch), i micro-tocchi o i gesti incompleti vengono scartati senza sporcare la pagina; un tratto di scrittura già consolidato può essere chiuso in sicurezza (`ink-commit`).

### 2.2 Sottocampionamento hardware (`getCoalescedEvents`) e coordinate (`pointer-utils.js`)
In un solo intervallo di refresh del browser (`~16.67 ms` a `60 Hz`, `~8.33 ms` a `120 Hz`), il digitalizzatore della penna emette più campioni intermedi (`120–360 Hz`):
- `moveInkStroke` legge `e.getCoalescedEvents()` e itera tutti i campioni intermedi.
- `getCanvasCoords` proietta `(clientX, clientY)` nel sistema logico del foglio A4 (`794 × 1123`) usando la cache `_strokeRect`, riutilizzando il pool preallocato `_pointPool` (cap `2000` elementi, `_clusterCount = 1`).
- Estrazione completa di inclinazione (`tiltX`, `tiltY` o conversione trigonometrica da `altitudeAngle`/`azimuthAngle` WebKit).

### 2.3 Feedback istantaneo al tocco e correzione atterraggio (`ink.js`, `tool-shared.js`)
- **`pointerdown` immediato**: `beginInkStroke` disegna subito il punto iniziale su `overlayCanvas` (o `_hdLiveCanvas`), salvando sul tratto sia `smoothingAlgorithm` sia `captureScale` (lo zoom al momento della scrittura).
- **Fix `pressure = 0` iniziale (iPadOS)**: se il driver emette `pressure === 0` sul primo `pointerdown`, `_pendingInitialPressure` riallinea retroattivamente i primi campioni appena arriva la pressione reale.
- **Stabilizzazione d'atterraggio (`landingStabilizePx`)**: su **iOS** (`2.6 px`) e **Android** (`2.0 px`), corregge eventuali micro-uncini di appoggio nei primi 3 punti **solo quando la stabilizzazione live è attiva (`>= 0.5%`)**; a `0%` non altera alcun punto iniziale.

---

## 3. Deduplica pura in distanza adattiva allo zoom (`tools/filters/dedup.js`) & frequenza (Hz)

### 3.1 Scarto puro senza alterazioni XY (`getZoomAwareDedupMinDistPx`, `shouldDiscardDedupPoint`)
Con filtri a `0%`, l'obiettivo è registrare il segnale grezzo della penna eliminando unicamente campioni ripetuti o sub-risoluzione troppo vicini tra loro, **senza mai spostare né mediare le coordinate già catturate**:
- `getZoomAwareDedupMinDistPx` calcola la soglia minima `minDist` in coordinate logiche pagina in `0.12 .. 0.68 px`, adattata sia al tier di refresh (`promotion` vs `standard`) sia allo zoom corrente (`1 / max(1, scale)` fino a `0.25x` quando si zooma oltre `100%`).
- `shouldDiscardDedupPoint(prevPt, nextPt, minDist, 0.004)` scarta `nextPt` solo se `hypot(dx, dy) < minDist` **e** `|Δpressure| < 0.004`.
- **Risultato**: nessuna deformazione a `0%`, zero centroidi o interpolazioni nascoste sui punti grezzi e nessuna perdita di dettaglio disegnando in zoom-in.

### 3.2 Telemetria frequenza e predizione hardware/software (`capabilities.js`, `delegated-ink.js`, `prediction.js`)
`createPenCapabilityTracker` misura su finestre mobili da `64` campioni:
- **Frequenza penna (`pointerMedianDtMs`)** e **Frequenza schermo (`frameMedianDtMs`)**, classificando **`promotion`** (`<= 11.5 ms`, `120/240 Hz`) vs **`standard`** (`~60 Hz`).
- **`DelegatedInkTrailPresenter` (`navigator.ink`)**: su Windows / Edge / WebView2 (`desktopProfile`), `warmDelegatedInkPresenter` pre-inizializza il presenter sulla pagina al `pointerdown` e `presentDelegatedInkPoint` invia subito al compositore OS colore, opacità e diametro scalato allo zoom per ogni evento trusted (`pointerrawupdate` / `pointermove`).
- **`computeDynamicPredictionHorizonMs` *(fallback software)***: se `navigator.ink` non è disponibile o non è ancora pronto, adatta l'orizzonte della predizione su `predictionCanvas` (`{ desynchronized: true }`) tra `6.5 ms` (`120 Hz`) e `14.7 ms` (`60 Hz`), usando `getPredictedEvents()` o estrapolazione cinematica anti-overshoot (`dot < -0.25`) + bridge dei punti coalesced in coda rAF.

---

## 4. «Stabilizzazione live» (`0–100%`, default `30`): One Euro Filter 2D isotropico

Lo slider **Stabilizzazione live** (`#stabilizationSlider`, salvato per singolo strumento) applica mentre si scrive il **One Euro Filter 2D isotropico** O(1) con discretizzazione continua esatta **First-Order Hold (FOH)** su rampa lineare `[prevRaw, currRaw]` (`e = exp(-a)`, `φ = (1 - e)/a`, combinazione convessa `e·y_prev + (1-φ)·x_curr + (φ-e)·x_prev`), totalmente invariante rispetto alla frequenza del digitalizzatore (`60 / 120 / 240 Hz` con identico ritardo continuo $v \cdot \tau$):

$$\vec{v}_{\text{raw}} = \frac{(x - x_{\text{prev}},\ y - y_{\text{prev}})}{\Delta t}, \quad \vec{v}_{\text{filt}} = \operatorname{EMA}(\vec{v}_{\text{raw}},\ d_{\text{cutoff}})$$
$$f_c = f_{\min} + \beta \cdot \|\vec{v}_{\text{filt}}\|_2 + k_{\text{fast}} \cdot \max\bigl(0,\ \|\vec{v}_{\text{filt}}\|_2 - 140\bigr)$$

### Perché elimina le linee oblique ondulate e preserva la «L» maiuscola
- A differenza dei filtri a media mobile/gaussiana causale separati o con blocco tangenziale, il **One Euro 2D isotropico** usa un unico guadagno scalare guidato dalla norma euclidea della velocità filtrata $\|\vec{v}_{\text{filt}}\|_2$:
  - **Quando si scrive piano** (es. tracciando lentamente una linea obliqua su **Surface Go 1 / MPP**, dove le ondulazioni a bassa frequenza sono più marcate), $\|\vec{v}_{\text{filt}}\|$ resta sotto `140 px/s` $\Rightarrow f_c \approx f_{\min}$ smorza subito i micro-tremolii laterali;
  - **Quando si accelera o si affronta una cuspide veloce** (`> 140 px/s`), $f_c$ sale istantaneamente con $(\beta + k_{\text{fast}}) \cdot v$, mantenendo il lag sub-pixel (`< 1 px`) senza tagliare gli angoli;
  - **Discretizzazione FOH e isotropia 2D**: nessuna differenza di risposta tra `60 Hz` (Surface) e `120/240 Hz` (iPadOS/Android) e nessuna asimmetria tra X, Y e diagonali a 45°; la cuspide di una `L` resta nitida.

| Valore slider | Modalità (`mode`) | $f_{\min}$ base (`minCutoff`) | $\beta$ base | $k_{\text{fast}}$ (`>140 px/s`) | $d_{\text{cutoff}}$ | Cordino (`lazyRadius`) | Note comportamentali |
|---|---|---|---|---|---|---|---|
| **0%** (`< 0.5%`) | `bypass` | $\infty$ | `0` | `0` | `1.0 Hz` | `0` | **Bypass puro 1:1**: zero filtro One Euro, zero cordino, zero landing adjust, zero lag. |
| **1–100%** *(default off)* | `one-euro` | `56.0 → 1.65 Hz` *(curva graduale $C^\infty$)* | `1.65 → 0.022` | `0.55 → 0.014` | `7.0 → 2.8 Hz` | `0` | Rampa dolce sull'intero arco `1..100%`: molto trasparente nella fascia bassa (`1..20%`, ~56 Hz iniziale) e tetto leggibile fino al `100%`. |
| **1–100%** *(con **Effetto cordino** attivo)* | `lazy-string` | `56.0 → 1.65 Hz` | `1.65 → 0.022` | `0.55 → 0.014` | `7.0 → 2.8 Hz` | `0.05..13.5 px / zoom` | Modalità tavoletta grafica O(1): blocca i tremolii dentro il raggio `R` modulato dallo slider live e completa dolcemente la coda al rilascio (`flushTail`) in base alla velocità (`> 35 px/s`). |

*(Su `iosProfile`, $f_{\min}$, $\beta$ e $k_{\text{fast}}$ sono moltiplicati per `cutoffScale = 1.35` per la reattività Apple Pencil sul vetro 120/240 Hz; `androidProfile` usa `1.08`; `desktopProfile` usa `1.0`.)*

### Protezione micro-occhielli e punta ferma
- La deadzone di movimento (`0 .. 0.28 px`, scalata con lo zoom) evita accumulo di punti indistinguibili senza alterare `live = 1..10`.
- A punta praticamente ferma (es. *Hold-to-snap*), `restDeadzone` sale con curva Hill dolce (`k = 0.15`) da `~0.001 px` a `1%` fino a `1.38–1.85 px` nella fascia medio-alta, mentre `isProgressiveCurve` disattiva subito il blocco se su 16 slot i campioni avanzano in curva coerente (`dot > 0`), preservando gli occhielli stretti (*e*, *a*, *s*).
- Durante la scrittura live (`drawIncrementalBatch`), non viene eseguita alcuna suddivisione Catmull-Rom né nastro poligonale ridisegnato ad ogni frame: la traccia in tempo reale disegna direttamente segmenti lineari incrementali O(1) ed è identica nel metodo su Windows, iPadOS e Android.

---

## 5. «Arrotondamento post-tratto» (`0–100%`, default Fase 1 `0`) e «Metodo post-tratto»

Nel popover degli strumenti di scrittura, l'utente controlla separatamente **intensità (`0–100`, default `0` in Fase 1)** e **algoritmo (`#smoothingAlgoSelect`, salvato per singolo strumento e sincronizzato in Cloud Sync)**. I punti grezzi originali dello stroke (`stroke.points`) **non vengono mai sovrascritti**: la curva trasformata è memorizzata nella cache non-enumerabile `_postSmoothCache`.

### 5.1 Comportamento a `0%`: bypass geometrico puro 1:1
Quando **Arrotondamento post-tratto = `0%`** (`smoothness <= 0.005`):
- **Nessun filtro post-tratto** viene eseguito (`computePostSmoothedPoints` ritorna direttamente `stroke.points`).
- **`computeCurveWeight(0) === 0`** e **`computeSegmentSteps(segLen, 0) === 1`**: vengono disattivate anche le suddivisioni *Centripetal Catmull-Rom*, disegnando esattamente la poligonale grezza/live per la massima fedeltà e zero deviazioni al sollevamento della penna.
- Solo quando l'utente alza lo slider oltre `0%`, entra in gioco nel render definitivo/post-tratto sia l'algoritmo selezionato sia il raccordo continuo *Centripetal Catmull-Rom* ($\alpha = 0.5$) con peso graduale da `0.04` fino a `1.00`.

### 5.2 I 3 filtri post-tratto (`src/notebook/tools/filters/post-smoothing.js`)

Tutte le curve dei parametri lungo lo slider `0..100` sono **continue e scalate da vicino a zero** e normalizzano la **velocità reale su `captureScale`** (`_effectiveSpeed` compensato per zoom-in / zoom-out al momento della cattura):
- I segmenti **veloci e radi** (`_effectiveSpeed > 1.8`, tipici a `60 Hz`) vengono densificati con raccordo curvo **Centripetal Catmull-Rom** anziché corde rette;
- I tratti **lenti** con micro-tremorio ricevono una leggera pre-pulizia gaussiana con range contenuto (`sigmaArc 0.90..8.50 px`, `maxShift 0.02..2.50 px`, `blend <= 0.82` e guardia cuspidi su corda `8 px`) così da non deformare i caratteri nemmeno ai valori alti;
- Tutte le **forme riconosciute, frecce e simboli** (`shapes.js`) salvano esplicitamente `smoothing: 0`, bypassando completamente il post-smoothing per preservare cerchi (`96–128` punti adattivi), spigoli retti e allineamento preciso della punta freccia sulla curva visibile (`_postSmoothCache`).

| Valore / Voce UI | Strategia matematica | Comportamento su scrittura vs disegno |
|---|---|---|
| **`auto`** — **Automatico (Ibrido)** *(default)* | **Classificatore geometrico O(n) su corda `>= 11.0 px` (`classifyStrokeIntent`) + routing adattivo** | La corda estesa a `>= 11.0 px` resiste al micro-jitter `120/240 Hz` evitando false svolte sugli archi puliti: i tratti brevi o articolati (`'writing'`) vengono instradati al filtro morbido **Scrittura**, mentre gli archi e le linee ampie e sinuose (`'drawing'`) ricevono l'interpolazione fluida **Disegno**. |
| **`hybrid`** — **Scrittura** | **Pre-pulizia gaussiana contenuta (`<= 0.28`) + Corner detection (`5 px`, `cos >= 0.06`) + Cubiche di Bézier (`0.025 .. 1.20 px`)** | Calibrato su appunti, corsivo e simboli minuti: sensibilità allargata ai bassi valori e tetto massimo controllato fino al `100%`, proteggendo cuspidi e occhielli stretti senza deformare le lettere. I valori legacy salvati come `'gaussian'` vengono migrati automaticamente a `'hybrid'` in toolbar mantenendo compatibilità di lettura. |
| **`polynomial`** — **Disegno (Fluido)** | **Densificazione Catmull-Rom + Polinomi ortogonali di Chebyshev (`deg 3..5`, tolleranza `0.06 .. 9.0 px`)** | Pensato per disegno a mano libera, schemi e tavoletta grafica: parte fedele al tratto e sale gradualmente fino allo stile vettoriale, con guardia anti-Runge sugli span corti (`m <= floor((n-3)/2)`), split ricorsivo sugli spigoli e compensazione `captureScale` in zoom-out. |

### 5.3 Elaborazione off-thread in Web Worker (`render.worker.js`, `stroke-bitmap-core.js`)
Per garantire che algoritmi più costosi (Bézier iterativi o Chebyshev ad alta intensità) non introducano mai micro-scatti durante il sollevamento rapido della penna:
1. Al `pointerup`, `endInkStroke` calcola pulizia code / eventuale auto-shape e disegna immediatamente il tratto con `_postSmoothPending = true` sul canvas di pagina per **zero latenza percettiva**.
2. Se `smoothing > 0` ed è disponibile un Web Worker (`isSmoothWorkerAvailable()`, anche senza `OffscreenCanvas`), `schedulePostSmoothStrokeInWorker(stroke)` esegue `computePostSmoothedPoints` nel thread separato di `render.worker.js`.
3. `serializeStrokeForRenderWorker` e `renderStrokeOntoSurface` (`stroke-bitmap-core.js`) preservano e ripristinano anche `_postSmoothCache` sul Worker per evitare ricalcoli duplicati nella rasterizzazione delle bitmap cache.
4. Al rientro del risultato (verificata l'identità e posizione dello stroke), il main thread salva `_postSmoothCache`, invalida la bitmap cache e aggiorna silenziosamente il solo **dirty-bbox** tramite `redrawPageCanvas(..., { dirtyRect })`.

---

## 6. Gestione della pressione e checkbox «Auto-range pressione stilo»

### 6.1 Normalizzazione della pressione grezza (`normalizePenPressure`)
Ogni campione `pen` con `pressure > 0` passa attraverso:
1. **Gain utente**: $\text{userGain} = 2.2^{(\text{sensitivity} - 50) / 50}$ (`~0.45x` a `0`, `1.0x` a `50`, `2.2x` a `100`).
2. **Stilo capacitivo / pressione costante**: se `hasDynamicPressure === false` (`>= 14` campioni con `pMin >= 0.20` e `spread < 0.0025`, es. Apple Pencil USB-C), il valore costante `0.5` viene mappato a un livello neutro controllato (`0.16..0.72`).
3. **Auto-range pressione stilo (`#adaptivePressureToggle`)** — *vedi § 6.2*.
4. **Gain e gamma di piattaforma**: moltiplicato per `profile.pressure.baseGain`, *soft-knee* dolce sopra `0.80`, eventuale `responseGamma` (`0.94` su iOS), clamp in `[0.005 .. 1.0]`.

### 6.2 Cosa cambia spuntando o deselezionando «Auto-range pressione stilo»
La checkbox **Auto-range pressione stilo** (rinominata da *Adattamento pressione* per chiarezza) modifica `settings.adaptivePressure` (`localStorage`, attivo di default):

- **Spuntata (`true`, default — consigliato su iPad / Apple Pencil)**:
  - Quando lo stilo è dinamico, usa minimo (`pressureMin`) e massimo (`pressureMax`) osservati nella sessione per sottrarre un eventuale pavimento hardware residuo (`minObs` in `0.045..0.24`) ed espandere la dinamica su driver che saturano sotto `1.0` (es. Safari/iPadOS che si ferma attorno a `0.58`).
- **Deselezionata (`false` — consigliato su Surface / PC per controllo rigoroso)**:
  - Disattiva completamente lo stretching min/max a runtime: `effectiveFloor = 0` e `platformBaseGain` resta fisso (`1.0` Desktop/Surface, `1.12` Android, `1.54` iOS).
  - Su **Surface / Windows** con penne MPP/HID già calibrate `0..1`, assicura una risposta **1:1 costante e prevedibile** fin dal primissimo tratto della sessione.

### 6.3 Filtro pressione per quantizzazione stilo (`getAdaptivePressureTauMs`)
- **`high` (`1024–4096+` livelli)**: su Desktop/Android usa `pressureTauMs = 0` (**zero ritardo** sulla pressione); su iOS riduce `tau` a `~20 ms`.
- **`medium` (`~512` livelli)**: `10 ms` su Desktop/Android (`28 ms` su iOS).
- **`low` (`<= 256` livelli)**: `18 ms` su Desktop/Android (`30 ms` su iOS) per ammorbidire i gradini discreti.

---

## 7. Differenze per piattaforma e protezioni anti-lag

La piattaforma è rilevata all'avvio in `core/platform.js` (`ios`, `android`, `desktop`). I tre profili condividono lo stesso motore variando i soli parametri dichiarativi:

| Parametro / Funzione | Windows / Desktop / Surface (`desktopProfile`) | iPadOS / iOS + Apple Pencil (`iosProfile`) | Android Tablet + S Pen / USI (`androidProfile`) |
|---|---|---|---|
| **Gain base pressione / Gamma** | `1.0` / nessuna (`1:1`) | `1.54` / gamma `0.94` *(compensa range `0.06..0.58` iPadOS)* | `1.12` / nessuna |
| **Spessore min render (`minRenderWidthPx`)** | `0.22 px` | `0.30 px` | `0.25 px` |
| **Deduplica pura in distanza (zoom-aware)** | `0.12 .. 0.68 px` | `0.12 .. 0.68 px` | `0.12 .. 0.68 px` |
| **Scale cutoff One Euro live** | `1.00x` | `1.35x` | `1.08x` |
| **Stabilizzazione atterraggio** | Disattiva (`0`) | `2.6 px` *(solo con filtro `>= 0.5%`)* | `2.0 px` *(solo con filtro `>= 0.5%`)* |
| **Rendering live su overlay** | Incrementale lineare (`drawIncrementalBatch`) | Incrementale lineare (`drawIncrementalBatch`) | Incrementale lineare (`drawIncrementalBatch`) |
| **Post-smoothing Worker** | Attivo se `> 0` (`auto` / `hybrid` / `polynomial`, default Fase 1 = `0`) | Attivo se `> 0` (`auto` / `hybrid` / `polynomial`, default Fase 1 = `0`) | Attivo se `> 0` (`auto` / `hybrid` / `polynomial`, default Fase 1 = `0`) |
| **DPR massimo Overlay / Zoom / Prediction** | Overlay `2.0x`, Zoom `1.5x`, Pred `2.0x` | Overlay `3.0x`, Zoom `1.85x` (cap `3.8x`), Pred `2.0x` | Overlay `2.5x`, Zoom `1.65x` (cap `3.6x`), Pred `1x/2x` |

### Protezioni anti-lag integrate
1. **Rendering live incrementale unificato (`drawIncrementalBatch`)**: su Desktop, iPadOS e Android durante la scrittura si disegnano esclusivamente i segmenti appena aggiunti con poligonali lineari O(1), senza ridisegnare lo stroke intero né applicare curve post-smoothing ad ogni frame.
2. **Thread separato post-tratto (`render.worker.js`, `stroke-bitmap-core.js`)**: il fitting Bézier/Chebyshev o Gaussiano gira nel Web Worker su copia strutturale leggera, senza mai bloccare UI o tratti successivi, preservando `_postSmoothCache` anche per la rasterizzazione delle bitmap cache.
3. **Buffer tipizzati riutilizzabili**: `Float64Array` / `Float32Array` in `ink-ribbon.js`, `stroke-geometry.js` e `post-smoothing.js` riducono al minimo i picchi Garbage Collector su tablet leggeri come Surface Go 1.
4. **Sospensione rasterizzazioni secondarie (`setRenderWorkerDrawingPaused`)**: durante la scrittura attiva vengono messe in pausa le bitmap delle pagine fuori vista, ridando priorità assoluta al tratto corrente.
