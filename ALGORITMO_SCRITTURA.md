# Algoritmo di scrittura in InkNote Studio (`v0.5.9`)

Questo documento descrive in dettaglio l'intera pipeline di scrittura a mano libera in InkNote Studio: dalla cattura dell'evento grezzo del puntatore fino al rendering finale su pagina e all'offload in Web Worker, passando per la **deduplica a centroide indipendente dallo zoom**, il filtro live continuo **One Euro Filter 2D isotropico** con **Effetto cordino (Lazy String) opzionale**, i **3 filtri post-tratto separati per scopo** (**Automatico (Ibrido)**, **Scrittura**, **Disegno (Fluido)**) con adattamento alla velocità, la **protezione geometrica totale di forme e frecce (`smoothing: 0`)**, la modalità **bypass puro a `0%`**, l'opzione **Auto-range pressione stilo** e i profili dedicati per **Windows/Surface**, **iPadOS/iOS** e **Android**.

---

## 1. Panoramica della pipeline end-to-end

Ogni tratto attraversa 4 fasi ordinate e 3 livelli grafici separati:

1. **Cattura & normalizzazione input** (`dispatcher.js`, `raw-pointer-helpers.js`, `pointer-utils.js`, `ink.js`)
   - Listener `pointerdown` / `pointermove` / `pointerrawupdate` *(passivo su `desktopProfile`)* / `pointerup` / `pointercancel` agganciati al wrapper pagina (`.page-wrapper`), con deduplicazione temporale automatica tra `pointerrawupdate` e `pointermove`.
   - Rilevamento piattaforma, palm rejection, gomma posteriore/tasto laterale (`isPenEraser`) ed estrazione dei sub-campioni hardware `getCoalescedEvents()`.
   - Conversione in coordinate logiche pagina (`794 × 1123`) su oggetti preallocati (object pool zero-GC con reset `_clusterCount = 1`).
2. **Telemetria hardware & riduzione a centroide locale** (`capabilities.js`, `ink.js`)
   - Aggiornamento del tracker hardware (`createPenCapabilityTracker`) su tempi penna, frame rate reale schermo, pressione min/max e quantizzazione stilo.
   - Compattazione locale a centroide (`getAdaptiveDedupMinDistPx` + `mergeLocalCentroidPoint`) indipendente da `viewport.scale`, così lo zoom-out non cancella dettagli reali visibili facendo poi zoom-in.
3. **Preview istantanea (`DelegatedInkTrailPresenter` + Predizione) + Batching `rAF` + One Euro Filter 2D live** (`delegated-ink.js`, `prediction.js`, `tool-shared.js`, `ink-calibration.js`)
   - Su Edge / Chrome / WebView2 (`desktopProfile`), i movimenti penna aggiornano direttamente il compositore Windows Ink via `navigator.ink.requestPresenter()` (`updateInkTrailStartPoint`); su tutti gli altri runtime (o finché il presenter è in inizializzazione) subentra in automatico la predizione software su `predictionCanvas` (`getPredictedEvents()` o estrapolazione cinematica adattata agli Hz del monitor).
   - Al tick di `requestAnimationFrame`, i punti accumulati passano nello stabilizzatore causale O(1) (`createStrokeStabilizer` — **One Euro Filter 2D isotropico**) e vengono disegnati sull'`overlayCanvas` (o su `.hd-live-canvas` oltre il `150%` di zoom).
4. **Rilascio, fitting post-tratto off-thread e commit finale** (`ink.js`, `post-smoothing.js`, `render.worker.js`, `stroke-renderer.js`, `ink-ribbon.js`, `highlighter-layer.js`, `render.js`)
   - Pulizia conservativa delle code di stacco e riconoscimento opzionale di linee/forme/frecce/simboli (le forme riconosciute salvano `smoothing: 0` esplicito e mantengono geometria matematica esatta).
   - Disegno immediato a bassa latenza (`_postSmoothPending`) + invio non bloccante al Web Worker (`render.worker.js`, azione `smoothStroke`) per il fitting non distruttivo (`auto`, `hybrid` o `polynomial`) e aggiornamento silenzioso sul dirty-bbox (e layer HD se attivo).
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
- **Stabilizzazione d'atterraggio (`landingStabilizePx`)**: su **iOS** (`2.6 px`) e **Android** (`2.0 px`), corregge eventuali micro-uncini di appoggio nei primi 3 punti se formano un angolo brusco (`dot < 0.35`).

---

## 3. Deduplica a centroide locale (indipendente dallo zoom) & frequenza (Hz)

### 3.1 Perché la deduplica è indipendente dallo zoom (`getAdaptiveDedupMinDistPx`, `mergeLocalCentroidPoint`)
I browser non espongono i PPI fisici reali del pannello, e filtrare in base a `viewport.scale × DPR` eliminerebbe punti preziosi quando l'utente scrive in zoom-out (che poi apparirebbero spigolosi o ondulati facendo zoom-in al `200–400%`).

Per questo motivo, `getAdaptiveDedupMinDistPx` calcola una soglia **puramente in coordinate logiche pagina**, calibrata solo su piattaforma, `DPR` nativo del dispositivo e tier di refresh (`promotion` vs `standard`), **senza mai dipendere da `viewport.scale`**:
- Fascia tipica compatta: **`0.28 .. 0.68 px`** pagina (`0.38..0.68` Desktop, `0.42..0.68` Android, `0.28..0.52` iOS).
- Quando due campioni consecutivi distano meno di `minDist` (e la pressione varia meno di `0.004`), il nuovo punto **non viene scartato a secco**, ma fuso nel campione precedente tramite **media pesata a centroide locale** (`mergeLocalCentroidPoint` con contatore `_clusterCount` su `x`, `y`, `pressure`, `tilt`, `speed` e `timeStamp`).
- **Risultato**:
  - Riduce sensibilmente la lunghezza dei vettori nei tratti lenti o statici anche con filtri a `0%`, alleggerendo CPU/memoria su Surface Go 1;
  - Conserva integralmente le curvature reali quando si fa zoom-in anche se il tratto è stato scritto in zoom-out.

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
| **0%** (`< 0.5%`) | `bypass` | $\infty$ | `0` | `0` | `1.0 Hz` | `0` | **Bypass puro 1:1**: zero filtro One Euro, zero cordino, zero lag. |
| **1–100%** *(default off)* | `one-euro` | `50.0 → 1.35 Hz` *(curva graduale $C^\infty$)* | `1.45 → 0.020` | `0.55 → 0.012` | `7.0 → 2.5 Hz` | `0` | Sensibilità ampia nella fascia bassa (`~47 Hz` a `1%`) e tetto massimo contenuto fino al `100%` per evitare impastamento del corsivo. |
| **1–100%** *(con **Effetto cordino** attivo)* | `lazy-string` | `50.0 → 1.35 Hz` | `1.45 → 0.020` | `0.55 → 0.012` | `7.0 → 2.5 Hz` | `0.05..13.5 px / zoom` | Modalità tavoletta grafica O(1): blocca i tremolii dentro il raggio `R` e completa dolcemente la coda al rilascio (`flushTail`) in base alla velocità (`> 35 px/s`), sospendendo la prediction davanti alla punta. |

*(Su `iosProfile`, $f_{\min}$, $\beta$ e $k_{\text{fast}}$ sono moltiplicati per `cutoffScale = 1.35` per la reattività Apple Pencil sul vetro 120/240 Hz; `androidProfile` usa `1.08`; `desktopProfile` usa `1.0`.)*

### Protezione micro-occhielli e punta ferma
- La deadzone di movimento (`0 .. 0.28 px`, scalata con lo zoom) evita accumulo di punti indistinguibili senza alterare `live = 1..10`.
- A punta praticamente ferma (es. *Hold-to-snap*), `restDeadzone` sale con curva Hill dolce (`k = 0.15`) da `~0.001 px` a `1%` fino a `1.38–1.85 px` nella fascia medio-alta, mentre `isProgressiveCurve` disattiva subito il blocco se su 16 slot i campioni avanzano in curva coerente (`dot > 0`), preservando gli occhielli stretti (*e*, *a*, *s*).

---

## 5. «Arrotondamento post-tratto» (`0–100%`) e «Metodo post-tratto»

Nel popover degli strumenti di scrittura, l'utente controlla separatamente **intensità (`0–100`, default `50`)** e **algoritmo (`#smoothingAlgoSelect`, salvato per singolo strumento e sincronizzato in Cloud Sync)**. I punti grezzi originali dello stroke (`stroke.points`) **non vengono mai sovrascritti**: la curva trasformata è memorizzata nella cache non-enumerabile `_postSmoothCache`.

### 5.1 Comportamento a `0%`: bypass geometrico puro 1:1
Quando **Arrotondamento post-tratto = `0%`** (`smoothness <= 0.005`):
- **Nessun filtro post-tratto** viene eseguito (`computePostSmoothedPoints` ritorna direttamente `stroke.points`).
- **`computeCurveWeight(0) === 0`** e **`computeSegmentSteps(segLen, 0) === 1`**: vengono disattivate anche le suddivisioni *Centripetal Catmull-Rom*, disegnando esattamente la poligonale del segnale grezzo (al netto della sola compattazione a centroide in cattura) per il minimo costo computazionale e massima fedeltà diagnostica.
- Con qualsiasi valore `> 0%`, torna attiva la continuità *Centripetal Catmull-Rom* ($\alpha = 0.5$) con peso graduale da `0.04` (`post = 1%`) fino a `1.00` (`2..8` step per segmento) sopra il nastro continuo `fillContinuousInkRibbon`.

### 5.2 I 3 filtri separati per scopo (`src/notebook/render/post-smoothing.js`)

Tutte le curve dei parametri lungo lo slider `0..100` sono **continue e scalate da vicino a zero** (nessuno scaglione artificiale né pavimento fisso a `post = 1..15`) e integrano il segnale di **velocità reale (`pt.speed`)**:
- I segmenti **veloci e radi** (`speed > 1.8`, tipici a `60 Hz`) vengono densificati con raccordo curvo **Centripetal Catmull-Rom** anziché corde rette;
- I tratti **lenti** con micro-tremorio ricevono una leggera pre-pulizia gaussiana con range contenuto (`sigmaArc 0.90..8.50 px`, `maxShift 0.02..2.50 px`, `blend <= 0.82` e guardia cuspidi su corda `8 px`) così da non deformare i caratteri nemmeno ai valori alti;
- Tutte le **forme riconosciute, frecce e simboli** (`shapes.js`) salvano esplicitamente `smoothing: 0`, bypassando completamente il post-smoothing per preservare cerchi (`96–128` punti adattivi), spigoli retti e allineamento preciso della punta freccia sulla curva visibile (`_postSmoothCache`).

| Valore / Voce UI | Strategia matematica | Comportamento su scrittura vs disegno |
|---|---|---|
| **`auto`** — **Automatico (Ibrido)** *(default)* | **Classificatore geometrico O(n) (`classifyStrokeIntent`) + routing adattivo** | Analizza lunghezza d'arco, diagonale del riquadro, tortuosità e cambi di direzione con zero allocazioni (`< 0.02 ms`): i tratti brevi o articolati (`'writing'`) vengono instradati al filtro morbido **Scrittura**, mentre gli archi e le linee ampie e sinuose (`'drawing'`) ricevono l'interpolazione fluida **Disegno**. |
| **`hybrid`** — **Scrittura** | **Pre-pulizia gaussiana contenuta (`<= 0.28`) + Corner detection (`5 px`, `cos >= 0.06`) + Cubiche di Bézier (`0.025 .. 1.20 px`)** | Calibrato su appunti, corsivo e simboli minuti: sensibilità allargata ai bassi valori (`~0.036 px` a `post = 5%`) e tetto massimo controllato fino al `100%`, proteggendo cuspidi e occhielli stretti senza deformare le lettere. I valori legacy salvati come `'gaussian'` vengono migrati automaticamente a `'hybrid'` in toolbar mantenendo compatibilità di lettura. |
| **`polynomial`** — **Disegno (Fluido)** | **Densificazione Catmull-Rom + Polinomi ortogonali di Chebyshev (`deg 3..5`, tolleranza `0.06 .. 9.0 px`)** | Pensato per disegno a mano libera, schemi e tavoletta grafica: parte fedele al tratto (`~0.15 px` a `post = 5%`) e sale gradualmente fino allo stile vettoriale, con guardia anti-Runge sugli span corti (`m <= floor((n-3)/2)`), split ricorsivo sugli spigoli e compensazione `captureScale` in zoom-out. |

### 5.3 Elaborazione off-thread in Web Worker (`render.worker.js`)
Per garantire che algoritmi più costosi (Bézier iterativi o Chebyshev ad alta intensità) non introducano mai micro-scatti durante il sollevamento rapido della penna:
1. Al `pointerup`, `endInkStroke` calcola pulizia code / eventuale auto-shape e disegna immediatamente il tratto con `_postSmoothPending = true` sul canvas di pagina per **zero latenza percettiva**.
2. Se disponibile un Web Worker (`isSmoothWorkerAvailable()`, anche senza `OffscreenCanvas`), `schedulePostSmoothStrokeInWorker(stroke)` esegue `computePostSmoothedPoints` nel thread separato di `render.worker.js`.
3. Al rientro del risultato (verificata l'identità e posizione dello stroke), salva `_postSmoothCache`, invalida la bitmap cache dello stroke e aggiorna silenziosamente il solo **dirty-bbox** tramite `redrawPageCanvas(..., { dirtyRect })` (che ri-vettorializza anche la regione HD se lo zoom > `150%`).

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
| **Deduplica a centroide (zoom-free)** | `0.38 .. 0.68 px` | `0.28 .. 0.52 px` | `0.42 .. 0.68 px` |
| **Scale cutoff One Euro live** | `1.00x` | `1.35x` | `1.08x` |
| **Stabilizzazione atterraggio** | Disattiva (`0`) | `2.6 px` | `2.0 px` |
| **Ridisegno intero tratto live su overlay** | Attivo su dirty-bbox (`<= 220 pt` e `<= 1.2M px`) | Attivo su dirty-bbox (`<= 480 pt` e `<= 2.4M px`) | Incrementale puro |
| **Post-smoothing Worker** | Attivo (`auto` / `hybrid` / `polynomial`) | Attivo (`auto` / `hybrid` / `polynomial`) | Attivo (`auto` / `hybrid` / `polynomial`) |
| **DPR massimo Overlay / Zoom / Prediction** | Overlay `2.0x`, Zoom `1.5x`, Pred `2.0x` | Overlay `3.0x`, Zoom `1.85x` (cap `3.8x`), Pred `2.0x` | Overlay `2.5x`, Zoom `1.65x` (cap `3.6x`), Pred `1x/2x` |

### Protezioni anti-lag integrate
1. **Passaggio *sticky* all'incrementale (`shouldRedrawActiveStrokeOverlay`)**: sul profilo `desktop` (`220 pt` / `1.2M px`) e `ios` (`480 pt` / `2.4M px`), oltre la soglia di punti o pixel il tratto live passa permanentemente al disegno incrementale dei soli segmenti nuovi.
2. **Thread separato post-tratto (`render.worker.js`)**: il fitting Bézier/Chebyshev o Gaussiano pesante gira nel Web Worker su copia strutturale leggera, senza mai bloccare UI o tratti successivi.
3. **Buffer tipizzati riutilizzabili**: `Float64Array` / `Float32Array` in `ink-ribbon.js`, `stroke-geometry.js` e `post-smoothing.js` riducono al minimo i picchi Garbage Collector su tablet leggeri come Surface Go 1.
4. **Sospensione rasterizzazioni secondarie (`setRenderWorkerDrawingPaused`)**: durante la scrittura attiva vengono messe in pausa le bitmap delle pagine fuori vista, ridando priorità assoluta al tratto corrente.
