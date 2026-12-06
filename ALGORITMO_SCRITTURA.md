# Algoritmo di scrittura in InkNote Studio (`v0.5.0`)

Questo documento descrive in dettaglio come funziona l'intera pipeline di scrittura a mano libera in InkNote Studio: dalla cattura dell'evento grezzo del puntatore fino al rendering finale su pagina, passando per l'adattamento dinamico a **densità di pixel (DPR × zoom)**, **frequenza della penna e dello schermo (Hz)**, i controlli **Stabilizzazione live**, **Arrotondamento post-tratto**, **Adattamento pressione** e le calibrazioni specifiche per **Windows/Surface**, **iPadOS/iOS** e **Android**.

---

## 1. Panoramica della pipeline end-to-end

Ogni tratto passa attraverso 4 fasi ordinate e 3 livelli grafici separati:

1. **Cattura & normalizzazione input** (`dispatcher.js`, `pointer-utils.js`, `ink.js`)
   - Listener `pointerdown` / `pointermove` / `pointerup` / `pointercancel` agganciati al wrapper pagina.
   - Rilevamento piattaforma, palm rejection, gomma posteriore/tasto laterale (`isPenEraser`) ed estrazione dei sub-campioni `getCoalescedEvents()`.
   - Conversione in coordinate logiche pagina (`794 × 1123`) su oggetti preallocati (object pool zero-GC).
2. **Telemetria hardware & deduplica su pixel fisici** (`capabilities.js`, `ink.js`)
   - Aggiornamento del tracker hardware (`createPenCapabilityTracker`) su tempi penna, frame rate reale schermo, pressione min/max e quantizzazione.
   - Scarto dei punti ridondanti che ricadrebbero nello stesso pixel fisico (`getAdaptiveDedupMinDistPx`).
3. **Preview istantanea (Predizione) + Batching `rAF` + Stabilizzazione live** (`prediction.js`, `tool-shared.js`, `ink-calibration.js`)
   - Disegno immediato su `predictionCanvas` (solo per `pointerType === 'pen'`) usando `getPredictedEvents()` o estrapolazione cinematica adattata agli Hz del monitor.
   - Al tick di `requestAnimationFrame`, i punti accumulati vengono filtrati uno a uno dallo stabilizzatore causale O(1) (`createStrokeStabilizer`) e disegnati sull'`overlayCanvas` (o su `.hd-live-canvas` oltre il `150%` di zoom).
4. **Rilascio, arrotondamento post-tratto e commit finale** (`ink.js`, `stroke-cleaners.js`, `stroke-geometry.js`, `stroke-renderer.js`, `ink-ribbon.js`)
   - Eventuale pulizia conservativa delle code di stacco, riconoscimento opzionale di linee/forme geometriche e passaggio dei punti nel filtro gaussiano post-tratto (`buildGaussianSmoothedPoints`).
   - Rendering vettoriale definitivo a nastro continuo con curve *Centripetal Catmull-Rom* ($\alpha = 0.5$) sul canvas principale della pagina (e sul layer HD se attivo).

---

## 2. Cosa succede ai punti grezzi rilevati

### 2.1 Ricezione eventi e filtraggio iniziale (`dispatcher.js`)
- I listener sono collegati al container della pagina (`.page-wrapper`) così il Pool pagine può assegnare dinamicamente i `<canvas>` senza perdere l'inizio del tratto.
- **Palm rejection e tool guard**: se `palmRejection` è attivo e lo strumento non è Testo o Lazo su selezione attiva, gli input `touch` vengono ignorati e vengono accettati solo stilo (`pen` / `eraser`) o mouse.
- **Scarto dell'hover involontario**: durante `pointermove`, il profilo dispositivo (`shouldIgnoreUnpressedPenMove`) scarta eventi penna con `buttons === 0 && pressure <= 0`:
  - su **Desktop/Android** sempre;
  - su **iOS/Apple Pencil Pro** appena nello stroke è già arrivata una pressione reale (`_hasSeenRealPressure`), evitando sbavature quando la punta si solleva entrando in hover.
- **Gestione `pointercancel` (`pointer-cancel-helpers.js`)**: se il sistema operativo interrompe il gesto (palmo su iPad, Scribble di sistema, gesto touch), i micro-tocchi o i gesti incompleti vengono scartati senza sporcare la pagina; un tratto di scrittura già consolidato può essere chiuso in sicurezza (`ink-commit`).

### 2.2 Sottocampionamento hardware (`getCoalescedEvents`) e coordinate (`pointer-utils.js`)
In un solo intervallo di refresh del browser (`~16.67 ms` a `60 Hz`, `~8.33 ms` a `120 Hz`), il digitalizzatore della penna può generare più campioni intermedi (es. a `120 Hz`, `240 Hz` o `360 Hz`):
- `moveInkStroke` legge `e.getCoalescedEvents()` e itera tutti i campioni intermedi invece del solo evento finale del frame.
- `getCanvasCoords` proietta `(clientX, clientY)` nel sistema logico del foglio A4 (`PAGE_WIDTH = 794`, `PAGE_HEIGHT = 1123`) usando la cache `_strokeRect` (ricalcolata solo quando cambiano canvas o viewport `scale`/`x`/`y`, evitando `getBoundingClientRect()` ripetuti).
- I punti temporanei riusano un pool preallocato (`_pointPool`, cap `2000` elementi) resettato a fine batch per azzerare le allocazioni Garbage Collector durante la scrittura veloce.
- Se presente, viene estratta anche l'inclinazione (`tiltX`, `tiltY`, oppure conversione trigonometrica da `altitudeAngle`/`azimuthAngle` emessi da Safari iPadOS / WebKit).

### 2.3 Feedback istantaneo al tocco e correzione atterraggio (`ink.js`, `tool-shared.js`)
- **`pointerdown` immediato**: `beginInkStroke` disegna subito il punto iniziale su `overlayCanvas` (o `_hdLiveCanvas`) prima ancora che la penna esca dalla deadzone iniziale.
- **Fix `pressure = 0` iniziale (iPadOS)**: alcuni driver emettono `pressure === 0` sul primissimo `pointerdown` per poi inviare la pressione reale al primo `pointermove`. Viene salvato un flag `_pendingInitialPressure`: non appena arriva la prima pressione reale, i primi campioni sintetici vengono aggiornati retroattivamente e l'overlay viene riallineato (`_needsOverlayRebase`) per evitare il "pallino spesso" in testa ai tratti piuma.
- **Stabilizzazione d'atterraggio (`landingStabilizePx`)**: sui profili **iOS** (`2.6 px`) e **Android** (`2.0 px`), al terzo punto accettato, se il primo passo è stato molto corto e forma un angolo brusco (`dot < 0.35`) rispetto alla direzione reale di scrittura, `p0` viene leggermente riallineato lungo la direzione d'ingresso eliminando micro-uncini di appoggio.

---

## 3. Adattamento a PPI (DPR × zoom) e frequenza (Hz penna e schermo)

I browser web non espongono in modo affidabile il valore fisico di PPI (pixel per pollice) del pannello per motivi di fingerprinting; InkNote Studio utilizza quindi la misura esatta disponibile a runtime della **densità effettiva in pixel fisici sullo schermo rispetto al foglio**:

$$\text{densità reale (px fisici / unità pagina)} = \text{viewport.scale} \times \text{devicePixelRatio}$$

dove `devicePixelRatio` (`state.platform.dpr`) viene rilevato all'avvio e aggiornato su cambi finestra/zoom/orientamento (`core/platform.js`).

### 3.1 Deduplica su pixel fisici (`getAdaptiveDedupMinDistPx`)
Durante il ciclo sui campioni `coalesced`, prima ancora che entrino nel batch di rendering, ogni campione è confrontato con il punto precedente:
- **Regola base**: un campione quasi sovrapposto viene accettato solo se la distanza supera `minDist` **oppure** se la pressione è cambiata di almeno `0.004` (per non perdere sfumature di tocco piuma a punta quasi ferma).
- **Calcolo adattivo di `minDist`** (da `dedupCoalescedMinDistPx` del profilo):
  $$\text{scaled} = \frac{\text{baseMin} \times \text{tierFactor}}{\min(3.6,\ \text{scale} \times \text{dpr})}$$
  con `tierFactor = 0.55` su display `promotion` (`>= 120 Hz`) e `0.85` su display `standard` (`~60 Hz`), limitato nell'intervallo `[0.16 px .. baseMin]` (fino a `1.85 × baseMin` in zoom-out spinto con `scale × dpr < 1`).
- **Effetto pratico**:
  - Su dispositivi più datati / bassa densità (`DPR 1–1.5`, es. Surface Go 1) o in **zoom-out**, punti che cadrebbero sullo stesso pixel fisico dello schermo non vengono accumulati inutilmente: meno punti da filtrare, meno poligoni da disegnare, minore carico CPU/GPU.
  - In **zoom-in**, su display **HiDPI / Retina** (`DPR 2–3`) e pannelli **120/240 Hz**, la soglia scende fino a `0.16 px` pagina preservando curve strette e micro-calligrafia.

### 3.2 Telemetria frequenza penna e schermo (`createPenCapabilityTracker`)
Il tracker lavora in memoria su finestre mobili da `64` campioni con snapshot lazy O(1) (zero costo nei loop caldi):
- **Frequenza penna (`pointerMedianDtMs`)**: calcola la mediana dei $\Delta t$ tra campioni penna (inclusi i `coalesced`, filtrati nel range `1.5–45 ms`).
- **Frequenza schermo (`frameMedianDtMs`)**: misura l'intervallo reale tra callback `requestAnimationFrame` (`2–45 ms`) durante il disegno (`_doFlush` in `tool-shared.js`).
- **Classificazione `refreshTier`**:
  - **`promotion`**: `frameMedianDtMs <= 11.5 ms` (~`120 Hz` / `240 Hz`, es. iPad Pro, tablet Android 120 Hz, monitor desktop ad alto refresh).
  - **`standard`**: `frameMedianDtMs > 11.5 ms` (~`60 Hz`, es. Surface Go 1, iPad standard).

### 3.3 Come vengono gestiti i punti tra un frame e l'altro e la predizione
Tra un aggiornamento schermo e il successivo accade quanto segue:
1. I campioni arrivati nei `pointermove` (e `coalesced`) vengono validati, deduplicati su pixel fisici e accodati nel buffer condiviso (`pushPointsToBatch`). Un flush `requestAnimationFrame` viene schedulato al frame successivo (o eseguito subito se si raggiungono `MAX_BATCH_POINTS = 16`).
2. Nel frattempo, per colmare il ritardo visivo fino al prossimo refresh dello schermo, `drawPredictions` disegna sul `predictionCanvas` separato (contesto `{ desynchronized: true }` per bypassare quando possibile il compositore):
   - **Ponte reale (`bridgePoints`)**: tutti i punti reali già arrivati in coda nel batch ma non ancora svuotati su `overlayCanvas`, evitando il distacco visivo tra tratto e punta quando ci sono diversi punti tra un frame e l'altro;
   - **Predizione nativa** (`PointerEvent.getPredictedEvents()`), se supportata dal browser/driver e non vuota;
   - **Predizione cinematica adattiva di fallback** (`computeKinematicPredictionPoints`): proietta `1` frame in avanti usando velocità e leggera accelerazione (`0.22`), annullando automaticamente l'estrapolazione su curve brusche (`dot < -0.25`) o smorzandola (`0.45x`) nelle svolte strette.
3. **Orizzonte predittivo dinamico (`computeDynamicPredictionHorizonMs`)**:
   $$\text{horizonMs} = \operatorname{clamp}(\text{frameMedianDtMs} \times 0.88,\ 6.5,\ 20)$$
   - A **`60 Hz`** (`~16.67 ms`), proietta `~14.7 ms` in avanti.
   - A **`120 Hz`** (`~8.33 ms`), scende automaticamente a `~7.3 ms` evitando overshoot della punta predittiva.
   - Se **Stabilizzazione live > `65%`**, aggiunge un piccolo extra (fino a `min(5 ms, frameDt * 0.28)`) per mascherare il ritardo intenzionale della fascia calligrafica.
4. La predizione è disegnata con raccordi quadratici rastremati (`computeTaperedPredictionSegments`, `PREDICTION_ALPHA = 0.80`) e cancellata in O(1) sul solo `_lastPredBBox` al `rAF` successivo.

### 3.4 Invarianza agli Hz nello stabilizzatore e nello smoothing
Sia il filtro live sia quello post-tratto non pesano mai "a numero fisso di indici" (che taglierebbe poco a `240 Hz` e troppo a `60 Hz`), ma su coordinate spazio-temporali fisiche normalizzate:
- Nel filtro live: $u = \sqrt{(\Delta s / \sigma_s)^2 + (\Delta t / \sigma_t)^2}$ campionato su un ring buffer causale preallocato da 16 slot.
- Nel filtro post-tratto: convoluzione su lunghezza d'arco fisica $\Delta s$ (e $\Delta t$ se disponibile) con quadratura trapezoidale su celle di ampiezza fisica effettiva.

---

## 4. Effetto dello slider «Stabilizzazione live» (`0–100%`, default `30`)

Lo slider **Stabilizzazione live** (`#stabilizationSlider`, salvato per singolo strumento) controlla il filtro causale in tempo reale mentre la penna si muove (`getStabilizerParams` + `createStrokeStabilizer`), suddiviso in **4 scaglioni O(1)**:

| Fascia | Valore slider | Modalità (`mode`) | `sigmaSpacePx` (base) | `sigmaTimeMs` (base) | `liveBlend` (base) | `maxLiveShift` (base) | `emaPull` |
|---|---|---|---|---|---|---|---|
| **0%** | `0` (`< 0.5%`) | `bypass` | `0` | `0` | `0` | `0` | `0` |
| **1–30%** | `1..30` | `precision` | `3.0 → 6.8 px` | `9 → 14 ms` | `0.04 → 0.22` | `0.24 → 0.66 px` | `0` |
| **31–65%** | `31..65` | `balanced` | `6.8 → 11.5 px` | `14 → 20 ms` | `0.22 → 0.46` | `0.66 → 1.35 px` | `0` |
| **66–100%** | `66..100` | `calligraphic` | `11.5 → 20.0 px` | `20 → 34 ms` | `0.46 → 0.72` | `1.35 → 4.20 px` | `0.08 → 0.46` |

*(Tutti i parametri spaziali vengono scalati inversamente a `viewport.scale` e modulati da `gaussianBlendScale`/`gaussianShiftScale` del profilo dispositivo.)*

### Dettaglio del comportamento nei 4 scaglioni
1. **`0%` (`bypass`) — reattività massima + anti-tremolio lento**:
   - A velocità normale (`emaSpeedPxMs >= 0.14 px/ms`, cioè **$\ge 140\text{ px/s}$** su schermo), i punti passano **1:1** senza alcun ritardo né media gaussiana (`deadzone = 0.01 px`).
   - Quando invece si scrive **molto piano** (`< 140 px/s`), dove il digitalizzatore emette molti punti ravvicinati amplificando i micro-tremolii della mano, entra un leggero smorzamento esponenziale tempo-normalizzato (`tauSlowMs = 4..20 ms`, shift max `0.85 px / scale`) che elimina il tremolio fine senza introdurre trascinamento appena si accelera.
2. **`1–30%` (`precision`) — tremolio ridotto, zero lag percettibile**:
   - Applica la **gaussiana causale spazio-temporale** campionata su 4 nodi fisici adimensionali $\tau = [0.6, 1.2, 1.8, 2.4]$ (con pesi $0.5$ sul punto corrente e $e^{-\tau^2/2}$ sui nodi passati).
   - Lo spostamento è scomposto lungo tangente e normale del tratto e clampato separatamente (**`0.50 × maxLiveShift`** lungo la tangente per evitare ritardo dietro la punta; **`1.05 × maxLiveShift`** lungo la normale per assorbire l'oscillazione laterale).
3. **`31–65%` (`balanced`) — scrittura quotidiana armoniosa**:
   - Amplia finestra spaziale/temporale e `liveBlend` senza ancora introdurre ancora elastica (`emaPull = 0`), mantenendo una buona immediatezza su `60 Hz` e `120 Hz`.
4. **`66–100%` (`calligraphic`) — massima stabilità su linee lunghe e calligrafia**:
   - Oltre a una gaussiana ampia (`tangRatio = 0.65`, `normRatio = 1.15`), attiva lo **smorzamento elastico O(1) tempo-normalizzato** (`tauPullMs = 14 + emaPull × 115`, `alphaPull = 1 - exp(-dt / tauPullMs)`, clampato a `max(maxLiveShift × 1.55, 1.5 / scale)`).
   - Avvicinandosi al `100%`, il tratto scorre in modo molto fermo e morbido anche su diagonali lunghe, accettando un leggero ritardo intenzionale dietro la punta (parzialmente compensato dalla predizione dinamica).

### Protezione delle micro-curve strette e punta ferma (`isResting`)
- Nelle fasce `1–100%`, la deadzone di movimento (`0.02 + s × 0.44`, scalata con lo zoom) evita di salvare punti indistinguibili.
- Quando la punta è quasi ferma (es. durante la pausa per *Hold-to-snap*), entra `restDeadzone` (`1.38–1.85 px` minimi); tuttavia `isProgressiveCurve` verifica sullo span fisico `minLegArc` se i campioni stanno avanzando in curva coerente (`dot > 0`): in quel caso **non** attiva `restDeadzone`, evitando di tagliare occhielli piccoli di lettere come *e*, *a*, *s*.

---

## 5. Effetto dello slider «Arrotondamento post-tratto» (`0–100%`, default `50`)

Lo slider **Arrotondamento post-tratto** (`#smoothingSlider`, salvato per singolo strumento) agisce **al momento del rendering del tratto completo** (e sul ridisegno live di overlay per tratti corti dove attivo). È importante distinguere cosa è sempre attivo da ciò che varia con lo slider:

### 5.1 Continuità geometrica *Centripetal Catmull-Rom* (sempre attiva)
Anche con **Arrotondamento post-tratto a `0%`**, InkNote Studio **non disegna mai segmenti retti spezzati**:
- `computeCurveWeight(smoothness)` resta sempre compreso tra **`0.86`** (`0%`) e **`1.00`** (`100%`).
- `prepareSegmentCurve` calcola le tangenti **Centripetal Catmull-Rom** ($\alpha = 0.5$, formula Barry–Goldman con clamp e blocco anti-inversione), garantite prive di auto-intersezioni o overshoot anche con punti a spaziatura molto irregolare.
- `computeSegmentSteps` suddivide ogni segmento `> 1.2 px` in **`2..8` sub-step** curvi (in funzione di lunghezza e profilo dispositivo) e `fillContinuousInkRibbon` costruisce un **unico contorno poligonale chiuso senza giunti sovrapposti** su buffer `Float64Array` riutilizzabili.

### 5.2 Filtro gaussiano post-tratto (`buildGaussianSmoothedPoints`)
Al rilascio (e su rendering pagina), lo slider controlla la convoluzione gaussiana spazio-temporale non distruttiva sui punti del tratto (i punti grezzi salvati non vengono sovrascritti; vengono trasformati in `renderPts`):

| Valore slider | Passate | $\sigma_{\text{arc}}$ | $\sigma_{\text{time}}$ | `blend` | `maxShift` | Protezione angoli (`cornerCosLimit`) |
|---|---|---|---|---|---|---|
| **`0%`** (`<= 0.005`) | `0` (nessuna) | — | — | `0` | `0` | Bypass totale (zero allocazioni, punti originali intatti + curve Catmull-Rom) |
| **`1–35%`** | `1` *(2 su iOS/Android se $\ge 18\%$)* | `3.2 → 6.4 px` | `10 → 15 ms` | `0.32 → 0.85` | `0.70 → 1.60 px` | `0.08` (angoli netti quasi intatti, factor min `0.06`) |
| **`36–65%`** | `1` *(2 su iOS/Android)* | `6.4 → 9.8 px` | `15 → 21 ms` | `0.85 → 0.95` | `1.60 → 2.25 px` | `-0.05` (mantiene nitidi spigoli reali, factor min `0.10`) |
| **`66–100%`** | `2` sempre | `9.8 → 14.5 px` | `21 → 28 ms` | `0.95` | `2.25 → 6.00 px` | `-0.35` (smussa molto il corsivo preservando solo angoli acuti, min `0.30`) |

**Dettagli chiave**:
- Gli estremi `pts[0]` e `pts[n - 1]` restano sempre ancorati esattamente dov'erano.
- **Protezione angoli su corda fisica (`12 px`)**: per non arrotondare le lettere spigolose (`L`, `V`, `M`, `7`), il controllo di curvatura risale indietro e avanti lungo la lunghezza d'arco di almeno `12 px` (indipendente dagli Hz del digitalizzatore); se entrambi i rami superano `6.5 px` e formano un angolo sotto `cornerCosLimit`, il `blend` locale viene drasticamente attenuato.
- **`smoothPressurePass`**: quando abilitato sul profilo (iOS/Android), la gaussiana smussa anche il profilo di pressione (`0.55–0.72`) per evitare variazioni a gradini sullo spessore.

### 5.3 Pulizia di rilascio al `pointerup`
Prima del riconoscimento forme/linee e del commit definitivo, vengono applicate in modo non distruttivo le funzioni di coda (`trimStationaryTail` su Desktop con raggio `5.5 px`; `cleanIosReleasePoints` / `cleanAndroidReleasePoints` su iOS e Android che rimuovono micro-ganci di stacco `<= 8.2 px` senza intaccare frecce o piccoli simboli matematici).

---

## 6. Gestione della pressione e checkbox «Adattamento pressione»

### 6.1 Normalizzazione della pressione grezza (`normalizePenPressure`)
Ogni campione `pen` con `pressure > 0` passa attraverso questi passaggi:
1. **Gain utente**: $\text{userGain} = 2.2^{(\text{sensitivity} - 50) / 50}$ (`~0.45x` a `0`, `1.0x` a `50`, `2.2x` a `100`).
2. **Stilo capacitivo o pressione costante**: se il tracker ha osservato almeno `14` campioni attivi con `pMin >= 0.20` e variazione totale `spread < 0.0025` (`hasDynamicPressure === false`, es. Apple Pencil USB-C), il valore costante `0.5` non viene amplificato ma mappato a un valore neutro controllato (`0.16..0.72`), evitando tratti troppo spessi.
3. **Adattamento pressione runtime (`#adaptivePressureToggle`)** — *vedi § 6.2*.
4. **Gain e gamma di piattaforma**: moltiplicato per `profile.pressure.baseGain`, passato attraverso un *soft-knee* dolce sopra `0.80` (`0.80 + (x - 0.80) / (1 + (x - 0.80) * 1.4)`), eventuale `responseGamma` (`0.94` su iOS), e infine clampato in `[0.005 .. 1.0]`.
5. **Fallback a `pressure === 0` durante il tratto**: se in un frame intermedio arriva `0` mentre la penna sta scrivendo, viene mantenuta l'ultima pressione valida (non su atterraggio iniziale, dove parte `zeroPressureFallback = 0.28` poi corretto se necessario).

### 6.2 Cosa cambia spuntando o deselezionando «Adattamento pressione»
La checkbox **Adattamento pressione** nel popover degli strumenti di scrittura modifica `settings.adaptivePressure` (salvato in `localStorage` sotto `inknote_settings`, attivo di default):

- **Con «Adattamento pressione» SPUNTATA (`true`, default)**:
  - Quando lo stilo è riconosciuto dinamico (`hasDynamicPressure === true`), il normalizzatore usa il minimo (`pressureMin`) e massimo (`pressureMax`) realmente osservati in sessione:
    - se `minObs` è compreso tra `0.045` e `0.24` (su un range valido `spread >= 0.22`), sottrae progressivamente il pavimento residuo (`effectiveFloor = minObs × 0.75`, limitato a non comprimere oltre `0.65 × raw`);
    - se lo stilo non raggiunge `1.0` nativo (es. Apple Pencil che su Safari/iPadOS satura tipicamente intorno a `0.58`, oppure digitalizzatori Android/MPP con tetto `0.65–0.93`), fonde al `45%` (iOS) o `50%` (Desktop/Android) un `adaptiveGain` calcolato su `effectiveMax` per riaprire tutta la dinamica espressiva fino a `~1.0`.
- **Con «Adattamento pressione» DESELEZIONATA (`false`)**:
  - Disattiva completamente lo stretching min/max a runtime: `effectiveFloor = 0` e `platformBaseGain` resta fisso al valore nominale del profilo (`1.0` Desktop/Surface, `1.12` Android, `1.54` iOS).
  - Su **Surface / Windows** con penne Wintab/HID già calibrate `0..1`, garantisce una risposta **1:1 deterministica** e costante dal primissimo tratto della sessione, utile anche per testare l'azzeramento di ogni elaborazione dinamica della pressione.

### 6.3 Filtro temporale della pressione per quantizzazione stilo (`getAdaptivePressureTauMs`)
Per non appiattire stili precisi ma evitare i gradini su digitalizzatori più grossolani, il tracker stima i livelli di pressione dal passo minimo osservato (`classifyPressureResolution`):
- **`high` (`1024–4096+ livelli`)**: su Desktop/Android usa `pressureTauMs = 0` (**zero filtraggio e zero ritardo** sulla pressione); su iOS accorcia il tau da `28 ms` a `~20 ms`.
- **`medium` (`~512 livelli`)**: introduce un leggero smoothing `10 ms` su Desktop/Android (`28 ms` su iOS).
- **`low` (`<= 256 livelli`)**: applica `18 ms` su Desktop/Android (`30 ms` su iOS) ammorbidendo i gradini discreti senza ritardare le coordinate `(x, y)`.

### 6.4 Calcolo dello spessore per singolo strumento (`computeInkStrokeWidth`)
Dalla dimensione slider `1..25` (`sliderToBaseSize`) e dai parametri globali di pressione (`pressureLight`, `pressureHeavy`, `pressureCurve`, `pressureSpeedWeight`), ogni strumento interpreta `pressure`, `tiltNorm` (deadzone `<= 24°`, rampa fino a `64°`) e `speedNorm` in modo distinto:
- **Penna (`marker`)**: curva delicata con ginocchio morbido `(3.6 * mNorm) / (1 + 2.6 * mNorm)`: sottile allo sfioro, stabile vicino a `~1.0x` a scrittura normale, escursione contenuta fino a `~1.12–1.32x` a spinta decisa, influenza quasi nulla su tilt (`+4%`) e velocità (`<= 10%`).
- **Stilografica (`pen`)**: escursione completa `lightMul .. heavyMul` con esponente `curve`, forte risposta a velocità (fino a `-48%`) e inclinazione (`+82%`), modulazione calligrafica direzionale del pennino (`computeDirectionalNibFactor`, fascia `0.80–1.14x`) e rastremazione dinamica d'uscita (`computeDynamicExitTaper`, guidata da velocità di stacco e calo pressione negli ultimi 3 punti).
- **Matita (`pencil`)**: scala calibrata su grafite/pastello con altissima sensibilità all'inclinazione (`+145%` a `64°`) e grana procedurale in rendering (`pencil-grain.js`).
- **Evidenziatore (`highlighter`)**: larghezza `4 × baseSize` poco variabile con la pressione (`0.85..1.15x`), lieve jitter perpendicolare costante e composizione `multiply` (tema chiaro) / `screen` (tema scuro).

---

## 7. Differenze per piattaforma e protezioni anti-lag

La piattaforma viene rilevata all'avvio in `core/platform.js` (`ios` per iPhone/iPad inclusi iPadOS con UA `MacIntel` + touch; `android`; `desktop` per Windows/Surface/macOS/Linux). Tutti i profili condividono lo stesso motore di calcolo variando solo i parametri dichiarativi:

| Parametro / Funzione | Windows / Desktop / Surface (`desktopProfile`) | iPadOS / iOS + Apple Pencil (`iosProfile`) | Android Tablet + S Pen / USI (`androidProfile`) |
|---|---|---|---|
| **Gain base pressione / Gamma** | `1.0` / nessuna (`1:1`) | `1.54` / gamma `0.94` *(compensa range `0.06..0.58` iPadOS)* | `1.12` / nessuna |
| **Spessore min render (`minRenderWidthPx`)** | `0.22 px` | `0.30 px` | `0.25 px` |
| **Deduplica coalesced base** | `0.65 px` | `1.15 px` | `0.85 px` |
| **Stabilizzazione atterraggio (`landingStabilizePx`)** | Disattiva (`0`) | `2.6 px` | `2.0 px` |
| **Scarto hover durante tratto** | Sempre (`buttons === 0 && pressure <= 0`) | Dopo `_hasSeenRealPressure` | Sempre (`buttons === 0 && pressure <= 0`) |
| **Cattura endpoint `pointerup`** | No | Sì filtrata (`shouldCaptureStylusPointerUpEndpoint`) | Sì filtrata |
| **`pressureTauMs` base** | `0 ms` *(adattivo se penna a bassa ris.)* | `28 ms` *(~`20 ms` se `high`)* | `0 ms` *(adattivo se penna a bassa ris.)* |
| **Nastro continuo (`useContinuousRibbon`)** | Attivo | Attivo | Attivo |
| **`smoothPressurePass` post-tratto** | Leggero (`0.16`) | Completo (`0.55–0.72`) | Completo (`0.55–0.72`) |
| **Ridisegno intero tratto live su overlay** | Attivo su dirty-bbox **con guardia anti-lag** (`<= 220 pt` e `<= 1.2M px`) | Sempre attivo | Disattivo (incrementale puro) |
| **Suddivisione segmenti (`adjustSegmentSteps`)** | Base `1..8` (e `min 4` se `120 Hz` con `smoothing > 0.70`) | Fino a `5` passi (`s > 0.70`, `> 34px`), ridotto a `1` a `0%` | Base, fino a `5` passi oltre `70%` |
| **DPR massimo Overlay / Zoom / Prediction** | Overlay `2.0x`, Zoom boost `1.5x`, Prediction fino a `2.0x` (nativo su `>1x`) | Overlay `3.0x`, Zoom boost `1.85x` (cap `3.8x`), Prediction `2.0x` | Overlay `2.5x`, Zoom boost `1.65x` (cap `3.6x`), Prediction `1x` (`2x` a `120 Hz`) |
| **Riconoscimento forme/linee e pulizia code** | `trimStationaryTail` (`5.5 px`), soglie strette | `cleanIos*` + `ios-istraw-rdp`, tolleranze su vetro `120 Hz` | `cleanAndroid*` + `ios-istraw-rdp`, tolleranze intermedie |

### Protezioni prestazionali anti-lag (Surface Go 1 / dispositivi leggeri)
Oltre alla deduplica su pixel fisici, la pipeline integra quattro protezioni esplicite per mantenere fluidi anche i tablet con GPU integrata debole (es. Surface Go 1 Intel HD):
1. **Passaggio *sticky* all'incrementale (`shouldRedrawActiveStrokeOverlay`)**: sul profilo `desktop`, finché il tratto resta sotto **`220 punti`** e il dirty-bbox resta sotto **`1.200.000 px`** fisici, il tratto live viene ridisegnato come nastro continuo completo sul solo rettangolo sporco; se uno dei due limiti viene superato (tratti lunghi o zoom molto elevato), quel tratto commuta permanentemente (`_useIncrementalLive = true`) al disegno incrementale dei soli segmenti nuovi.
2. **Buffer tipizzati `Float64Array` / `Float32Array` riutilizzabili**: sia `fillContinuousInkRibbon`, sia `createStrokeStabilizer`, sia `buildGaussianSmoothedPoints` usano array tipizzati a crescita geometrica riutilizzati tra frame e tratti, evitando picchi di Garbage Collection.
3. **Clear O(1) per-page della predizione**: `predictionCanvas` cancella solo `_lastPredBBox` della pagina attiva anziché l'intero foglio (`794 × 1123 × dpr²`).
4. **Sospensione Web Worker (`setRenderWorkerDrawingPaused`)**: durante la scrittura attiva vengono messe in pausa le rasterizzazioni in background (`render.worker.js`) delle pagine adiacenti e viene limitata la dimensione massima dei buffer scratch / zoom HD (`scratchMaxDim = 2800`, cap DPR in zoom-out sotto `scale < 0.85`).
