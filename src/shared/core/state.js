/**
 * @module core/state
 *
 * STATO GLOBALE mutabile (plain object, no Proxy/reactive).
 *
 * Due oggetti esportati:
 *   - `state`    → stato applicativo (pagine, tool, selezione, cache runtime)
 *   - `viewport` → stato pan/zoom (scale, x, y, gesture in corso)
 *
 * IMPORTANTE — ownership:
 *   Alcuni campi di `state` sono CACHE scritte SOLO dai rispettivi store:
 *     - activeTool, currentColor, strokeWidth, eraserSize, eraserMode,
 *       snapLines, snapShapes, smoothing, compactMode,
 *       paperColor, patternColor, showMargins
 *       ← scritti da features/toolbar/toolbar-settings.js
 *     - isDarkMode, palmRejection, fingerWriting, settings
 *       ← scritti da core/app-settings.js
 *   NON scriverli direttamente da altri moduli: usare gli store.
 *
 *   Tutti gli altri campi (pages, activePageIndex, selectedStrokes,
 *   lassoPath, currentStroke, pendingShape, …) sono stato runtime
 *   dell'editor e vengono scritti dai tool e dalle gesture.
 *
 * @see core/types.js  — typedef di Point, Stroke, PageData, Snapshot
 * @see core/platform.js — state.platform (rilevamento e input runtime)
 * @see core/app-settings.js
 * @see features/toolbar/toolbar-settings.js
 */

import { createInitialPlatformState } from './platform.js';

/**
 * @typedef {Object} Point
 * @property {number} x            Posizione X in coordinate canvas (0..PAGE_WIDTH)
 * @property {number} y            Posizione Y in coordinate canvas (0..PAGE_HEIGHT)
 * @property {number} [pressure]   0..1 (0.5 se non pen)
 * @property {number} [tiltX]      Gradi di inclinazione X
 * @property {number} [tiltY]      Gradi di inclinazione Y
 * @property {number} [speed]      Distanza dall'ultimo punto (px)
 * @property {string} [pointerType] 'pen' | 'touch' | 'mouse'
 */

/**
 * @typedef {Object} Stroke
 * @property {'pen'|'pencil'|'marker'|'highlighter'} tool
 * @property {string} color        Hex (#rrggbb)
 * @property {number} size         Valore slider 1..25
 * @property {Point[]} points
 * @property {number} [startTime]  performance.now() al pointerdown
 * @property {Object} [_styleCache] Cache rendering (invalicata da cambio tema)
 * @property {number} [_pathLen]   Lunghezza cumulativa del path (cache forme)
*/

/**
 * @typedef {Object} PageData
 * @property {number} index
 * @property {HTMLDivElement} wrapper
 * @property {HTMLCanvasElement} canvas
 * @property {CanvasRenderingContext2D} ctx
 * @property {HTMLCanvasElement} overlayCanvas
 * @property {CanvasRenderingContext2D} overlayCtx
 * @property {Stroke[]} strokes
 * @property {Array} textBoxes
 * @property {number} [dpr]
 * @property {boolean} [_wasVisible]
 * @property {number} [overlayDpr]  DPR usata per l'overlay (limitato a 2)
 */

/**
 * @typedef {Object} Snapshot
 * @property {number} pageIndex
 * @property {Stroke[]} strokes
 * @property {Array} [textBoxes]
 * @property {string} bgPattern
 */

// ------------------------------------------------------------
// Stato applicativo principale
// ------------------------------------------------------------
export const state = {
  // --- Editor ---
  /** @type {PageData[]} */
  pages: [],
  /** @type {number} */
  activePageIndex: 0,

  // --- Piattaforma e input runtime (vedi core/platform.js) ---
  /** @type {ReturnType<typeof createInitialPlatformState>} */
  platform: createInitialPlatformState(),

  // --- Impostazioni globali (snapshot read-only, vedi core/app-settings.js) ---
  /** @type {import('./app-settings.js').DEFAULT_SETTINGS|null} */
  settings: null,

  // --- Tool corrente (cache, vedi features/toolbar/toolbar-settings.js) ---
  /** @type {'pen'|'pencil'|'marker'|'highlighter'|'text'|'lasso'|'eraser'} */
  activeTool: 'pen',
  /** @type {{fontFamily:string, fontSize:number, bold:boolean, italic:boolean, align:string, color:string}} */
  textStyle: {
    fontFamily: 'sans',
    fontSize: 18,
    bold: false,
    italic: false,
    align: 'left',
    color: '#000000'
  },
  /** @type {string} hex */
  currentColor: '#000000',
  /** @type {number} 1..25 */
  strokeWidth: 3,
  /** @type {number} 0.1..1.0 (opacità del tool corrente) */
  currentOpacity: 1.0,
  /** @type {'solid'|'dashed'|'dotted'|'dash-dot'} stile del tratto corrente */
  currentStyle: 'solid',
  /** @type {number} 1..5 livello dimensione gomma (1=piccola, 5=grande) */
  eraserSize: 3,
  /** @type {'stroke'|'point'} modalità gomma */
  eraserMode: 'stroke',
  /** @type {'freehand'|'rect'} modalità selezione lazo */
  lassoMode: 'freehand',
  /** @type {boolean} seleziona tratti inchiostro col lazo */
  lassoSelectInk: true,
  /** @type {boolean} seleziona caselle di testo col lazo */
  lassoSelectText: true,
  /** @type {boolean} riconoscimento linee dritte (auto-shape) */
  snapLines: true,
  /** @type {'x'|'y'} origine 0° per linee dritte ('x' = destra, 'y' = alto/topografico) */
  lineAngleOrigin: 'x',
  /** @type {boolean} riconoscimento cerchi */
  snapCircles: true,
  /** @type {boolean} riconoscimento rettangoli */
  snapRectangles: true,
  /** @type {boolean} riconoscimento triangoli */
  snapTriangles: true,
  /** @type {boolean} riconoscimento frecce (1 tratto e punta a V su linea) */
  snapArrows: true,
  /** @type {boolean} riconoscimento simboli matematici (parentesi, ∑, ⇒) */
  snapMathSymbols: true,
  /** @type {boolean} riconoscimento lettere greche */
  snapGreekLetters: true,
  /** @type {boolean} riconoscimento forme/simboli (true se almeno una categoria è attiva) */
  snapShapes: true,
  /** @type {number} 0..1 (frazione dello slider 0..100 stabilizzazione live anti-tremolio) */
  stabilization: 0.30,
  /** @type {boolean} effetto cordino / lazy string opzionale sullo stabilizzatore live */
  lazyString: false,
  /** @type {number} 0..1 (frazione dello slider 0..100 smorzamento temporale pressione) */
  pressureSmoothing: 0,
  /** @type {number} 0..1 (frazione dello slider 0..100 arrotondamento post-tratto) */
  smoothing: 0,
  /** @type {'auto'|'hybrid'|'polynomial'} algoritmo di arrotondamento post-tratto */
  smoothingAlgorithm: 'auto',
  /** @type {'ruled'|'grid'|'dots'|'blank'} */
  bgPattern: 'ruled',
  /**
   * Colore custom del foglio.
   * - null = usa il default del tema (bianco in light, slate-800 in dark)
   * - '#rrggbb' = override dell'utente
   * @type {string|null}
   */
  paperColor: null,
  /**
   * Colore custom di linee/quadretti/punti.
   * - null = usa il default del tema
   * - '#rrggbb' = override dell'utente
   * @type {string|null}
   */
  patternColor: null,
  /**
   * Mostra/nascondi i margini interni del foglio.
   * @type {boolean}
   */
  showMargins: true,
  /** @type {boolean} */
  isDarkMode: false,
  /**
   * Palm rejection (solo penna disegna, dito fa pan/pinch).
   * Derivato dallo store: vedi core/app-settings.js.
   * @type {boolean}
   */
  palmRejection: true,
  /**
   * Scrittura con il dito (derivato da `!palmRejection`).
   * - true  → 1 dito disegna, 2 dita fanno pan/zoom
   * - false → 1 dito fa pan, 2 dita fanno pinch, penna disegna
   * @type {boolean}
   */
  fingerWriting: false,
  /**
   * Blocco scorrimento orizzontale (centra il foglio finché entra nello schermo,
   * consente lo spostamento laterale quando lo zoom supera la larghezza viewport).
   * @type {boolean}
   */
  horizontalScrollLock: true,

  // --- Disegno in corso (hot path) ---
  /** @type {boolean} */
  isDrawing: false,
  /** @type {boolean} true quando l'utente preme il tasto eraser della penna */
  _penEraserActive: false,
  /** @type {Stroke|null} */
  currentStroke: null,
  /** @type {number|null} */
  currentPointerId: null,
  /** @type {PageData|null} */
  currentPageForPointer: null,

  // --- Lasso / selezione ---
  /** @type {Point[]} */
  lassoPath: [],
  /** @type {Stroke[]} */
  selectedStrokes: [],
  /** @type {Array<object>} */
  selectedTextBoxes: [],
  /** @type {boolean} */
  isDraggingSelection: false,
  /** @type {Point|null} */
  dragStartPoint: null,
  /** @type {boolean} */
  selectionMoved: false,

  // --- Resize / rotazione / editing vertici selezione ---
  /** @type {boolean} */
  isResizingSelection: false,
  /** @type {'nw'|'ne'|'sw'|'se'|'rotate'|string|null} */
  resizeHandle: null,
  /** @type {'corner'|'rotate'|'vertex'|null} */
  resizeMode: null,
  /** @type {Point|null} */
  resizePivot: null,
  /** @type {Point|null} */
  resizeAnchor: null,
  /** @type {Point|null} */
  resizeOffset: null,
  /** @type {number} */
  resizeBaseAngle: 0,
  /** @type {number} */
  resizeBaseDist: 0,
  /** @type {number} */
  resizeCurrentAngle: 0,
  /** @type {string|null} */
  vertexEditKind: null,
  /** @type {number} */
  vertexEditIndex: -1,
  /** @type {Point[]|null} */
  vertexEditBaseVertices: null,
  /** @type {Point[]|null} */
  vertexEditCurrentVertices: null,
  /** @type {'h'|'v'|null} */
  vertexEditSnapAxis: null,
  /** @type {Array<{color:string, size:number, tool:string, points:Point[]}>|null} */
  initialStrokesSnapshot: null,
  /** @type {Array<{x:number, y:number, width:number, fontSize:number, height:number}>|null} */
  initialTextBoxesSnapshot: null,

  // --- Scribble-to-erase ---
  /** @type {boolean} */
  scribbleMode: false,
  /** @type {Stroke[]} */
  scribbleTargets: [],

  // --- Varie ---
  /** @type {number} */
  pullOverscrollY: 0,
  /**
   * @type {{start:Point, end:Point, tool:string, color:string, size:number, activeHandle:'start'|'end'}|null}
   */
  pendingShape: null,

  // --- Caselle di testo ---
  /** @type {string|null} */
  selectedTextBoxId: null,
  /** @type {string|null} */
  editingTextBoxId: null,
  /** @type {string|null} */
  _draggingTextBoxId: null,

  // --- UI flags globali ---
  /** @type {boolean} */
  compactMode: false
};

// ------------------------------------------------------------
// Stato del viewport (pan/zoom) e gesti multi-touch
// ------------------------------------------------------------
export const viewport = {
  /** @type {number} */
  scale: 1.0,
  /** @type {number} */
  x: 0,
  /** @type {number} */
  y: 0,
  // Limiti di zoom fissi (in stile GoodNotes/OneNote):
  // 25% minimo, 200% massimo.
  /** @type {number} */
  minScale: 0.25,
  /** @type {number} */
  maxScale: 4.0,

  /** @type {Map<number, {x:number, y:number, pointerType:string}>} */
  activePointers: new Map(),
  /** @type {boolean} */
  isPanning: false,
  /** @type {boolean} */
  isPinching: false,
  /** @type {{x:number, y:number}} */
  panStart: { x: 0, y: 0 },
  /** @type {{x:number, y:number}} */
  panStartTransform: { x: 0, y: 0 },
  /** @type {number} */
  pinchStartDist: 0,
  /** @type {{x:number, y:number}} */
  pinchStartCenter: { x: 0, y: 0 },
  /** @type {{x:number, y:number, scale:number}} */
  pinchStartTransform: { x: 0, y: 0, scale: 1 }
};

// ------------------------------------------------------------
// Stato autenticazione (Firebase)
// ------------------------------------------------------------
export const authState = {
  /** @type {import('firebase/auth').User|null} */
  user: null,
  /** @type {boolean} */
  loading: true
};