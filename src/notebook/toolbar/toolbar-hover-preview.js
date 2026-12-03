/**
 * @module features/toolbar/toolbar-hover-preview
 *
 * Logica pura per la gestione delle anteprime hover / prossimità penna:
 *   - Prima riga (#mainMenuBar) → Seconda riga (#secondaryToolbar) o popover rapidi (Forme / Foglio)
 *   - Strumenti singoli (.tool-btn--stationery) → Popover configurazione (#toolConfigPopover)
 *
 * Attivo solo quando `autoHideDock` è abilitato e per puntatori `mouse` o `pen`
 * non premuti (`buttons === 0`), lasciando invariati i tocchi (`touch`) e il drag&drop.
 */

export const DEFAULT_HOVER_PREVIEW_BRIDGE_MS = 300;
export const DEFAULT_PEN_HOVER_COOLDOWN_MS = 320;

export const HOVER_PREVIEW_PHASES = Object.freeze({
  IDLE: 'idle',
  PREVIEW: 'preview',
  COMMITTED: 'committed'
});

/**
 * Evita che l'hover/prossimità della penna apra accidentalmente la seconda riga
 * o i popover nei primi millisecondi dopo aver sollevato la stilo da un tratto
 * vicino al bordo superiore (soprattutto in schermo intero).
 *
 * @param {{ pointerType?: string, nowMs?: number, lastStrokeEndMs?: number, cooldownMs?: number }} [opts]
 * @returns {boolean}
 */
export function shouldAllowHoverPreviewAfterStroke({
  pointerType = '',
  nowMs = 0,
  lastStrokeEndMs = 0,
  cooldownMs = DEFAULT_PEN_HOVER_COOLDOWN_MS
} = {}) {
  if (pointerType !== 'pen') return true;
  if (!lastStrokeEndMs || lastStrokeEndMs <= 0) return true;
  return (nowMs - lastStrokeEndMs) >= Math.max(0, Number(cooldownMs) || 0);
}

/**
 * Verifica se un evento PointerEvent è idoneo ad attivare/mantenere l'anteprima
 * hover o prossimità penna.
 *
 * @param {{ pointerType?: string, buttons?: number } | null | undefined} event
 * @param {{ enabled?: boolean, isDragging?: boolean }} [opts]
 * @returns {boolean}
 */
export function isHoverPreviewPointerEvent(
  event,
  { enabled = false, isDragging = false } = {}
) {
  if (!enabled || isDragging) return false;
  if (!event || typeof event !== 'object') return false;
  const pType = event.pointerType;
  if (pType !== 'mouse' && pType !== 'pen') return false;
  if (typeof event.buttons === 'number' && event.buttons !== 0) return false;
  return true;
}

/**
 * Controller a due zone (`trigger` → `target`) per un canale di anteprima hover.
 *
 * Stati:
 *   - `idle`: nessuna anteprima attiva
 *   - `preview`: mostrato temporaneamente finché il puntatore resta su `trigger`
 *     o attraversa il ponte verso `target` (entro `bridgeDelayMs`)
 *   - `committed`: il puntatore è entrato in `target` (o l'utente ha cliccato),
 *     consolidando l'apertura come un click esplicito
 */
export function createHoverPreviewChannel({
  bridgeDelayMs = DEFAULT_HOVER_PREVIEW_BRIDGE_MS,
  closeAfterCommitOnLeave = false,
  canAutoClose = () => true,
  onPreview = () => {},
  onCommit = () => {},
  onDismiss = () => {},
  onCommitLeave = null,
  scheduleTimer = (fn, ms) => setTimeout(fn, ms),
  cancelTimer = (id) => clearTimeout(id)
} = {}) {
  const delayMs = Math.max(0, Number(bridgeDelayMs) || 0);

  let _phase = HOVER_PREVIEW_PHASES.IDLE;
  let _activeKey = null;
  let _pointerZone = 'none'; // 'none' | 'trigger' | 'target'
  let _suppressedKey = null;
  let _pinned = false;
  let _closeTimer = null;

  function _clearCloseTimer() {
    if (_closeTimer !== null) {
      cancelTimer(_closeTimer);
      _closeTimer = null;
    }
  }

  function _shouldScheduleLeaveClose() {
    if (_phase === HOVER_PREVIEW_PHASES.PREVIEW) return true;
    if (_phase === HOVER_PREVIEW_PHASES.COMMITTED && closeAfterCommitOnLeave && !_pinned) {
      return true;
    }
    return false;
  }

  function _scheduleDismiss() {
    _clearCloseTimer();
    const runDismiss = () => {
      _closeTimer = null;
      if (!_shouldScheduleLeaveClose()) return;
      if (_pointerZone !== 'none') return;
      let allowed = true;
      try {
        allowed = canAutoClose() !== false;
      } catch {
        allowed = true;
      }
      if (!allowed) return;
      const prevKey = _activeKey;
      const prevPhase = _phase;
      _phase = HOVER_PREVIEW_PHASES.IDLE;
      _activeKey = null;
      _pinned = false;
      if (prevPhase === HOVER_PREVIEW_PHASES.COMMITTED && typeof onCommitLeave === 'function') {
        onCommitLeave(prevKey);
      } else {
        onDismiss(prevKey);
      }
    };
    if (delayMs === 0) {
      runDismiss();
      return;
    }
    _closeTimer = scheduleTimer(runDismiss, delayMs);
  }

  function scheduleCloseCheck() {
    if (_pointerZone === 'none' && _shouldScheduleLeaveClose() && _closeTimer === null) {
      _scheduleDismiss();
    }
  }

  function enterTrigger(key) {
    if (!key) return { changed: false, phase: _phase, activeKey: _activeKey };
    if (_suppressedKey === key) {
      _pointerZone = 'trigger';
      return { changed: false, phase: _phase, activeKey: _activeKey };
    }
    _suppressedKey = null;
    _clearCloseTimer();
    _pointerZone = 'trigger';

    if (_phase === HOVER_PREVIEW_PHASES.COMMITTED && _activeKey === key) {
      return { changed: false, phase: _phase, activeKey: _activeKey };
    }
    if (_phase === HOVER_PREVIEW_PHASES.PREVIEW && _activeKey === key) {
      return { changed: false, phase: _phase, activeKey: _activeKey };
    }

    _pinned = false;
    _phase = HOVER_PREVIEW_PHASES.PREVIEW;
    _activeKey = key;
    onPreview(key);
    return { changed: true, phase: _phase, activeKey: _activeKey };
  }

  function leaveTrigger(key = null) {
    if (!key || _suppressedKey === key) {
      _suppressedKey = null;
    }
    if (_pointerZone === 'trigger') {
      _pointerZone = 'none';
    }
    if ((!key || _activeKey === key) && _shouldScheduleLeaveClose()) {
      _scheduleDismiss();
    }
  }

  function enterTarget() {
    _clearCloseTimer();
    _suppressedKey = null;
    _pointerZone = 'target';
    if (_phase === HOVER_PREVIEW_PHASES.PREVIEW && _activeKey != null) {
      const committedKey = _activeKey;
      _pinned = false;
      _phase = HOVER_PREVIEW_PHASES.COMMITTED;
      onCommit(committedKey);
      return { committed: true, key: committedKey };
    }
    return { committed: false, key: _activeKey };
  }

  function leaveTarget() {
    if (_pointerZone === 'target') {
      _pointerZone = 'none';
    }
    if (_shouldScheduleLeaveClose()) {
      _scheduleDismiss();
    }
  }

  function markCommitted(key = null, { inTrigger = false, pin = true } = {}) {
    _clearCloseTimer();
    _suppressedKey = null;
    _phase = HOVER_PREVIEW_PHASES.COMMITTED;
    _activeKey = key;
    _pinned = !!pin;
    if (inTrigger) {
      _pointerZone = 'trigger';
    }
  }

  function suppressUntilLeave(key = null) {
    _clearCloseTimer();
    _suppressedKey = key;
    _phase = HOVER_PREVIEW_PHASES.IDLE;
    _activeKey = null;
    _pinned = false;
    if (key) {
      _pointerZone = 'trigger';
    }
  }

  function dismissNow() {
    _clearCloseTimer();
    _suppressedKey = null;
    _pointerZone = 'none';
    const wasPreview = _phase === HOVER_PREVIEW_PHASES.PREVIEW;
    const prevKey = _activeKey;
    _phase = HOVER_PREVIEW_PHASES.IDLE;
    _activeKey = null;
    _pinned = false;
    if (wasPreview) {
      onDismiss(prevKey);
    }
    return wasPreview;
  }

  function resetIdle({ keepSuppressed = false } = {}) {
    _clearCloseTimer();
    if (!keepSuppressed) _suppressedKey = null;
    _pointerZone = 'none';
    _phase = HOVER_PREVIEW_PHASES.IDLE;
    _activeKey = null;
    _pinned = false;
  }

  return {
    enterTrigger,
    leaveTrigger,
    enterTarget,
    leaveTarget,
    scheduleCloseCheck,
    markCommitted,
    suppressUntilLeave,
    dismissNow,
    resetIdle,
    isPreviewing: () => _phase === HOVER_PREVIEW_PHASES.PREVIEW,
    isCommitted: () => _phase === HOVER_PREVIEW_PHASES.COMMITTED,
    isPinned: () => _pinned,
    getPhase: () => _phase,
    getActiveKey: () => _activeKey,
    getPointerZone: () => _pointerZone
  };
}

/**
 * Determina quale strumento deve essere aggiornato dai controlli del popover
 * configurazione: se il popover è aperto per uno specifico strumento di scrittura
 * (anche solo in anteprima hover), aggiorna quello strumento.
 *
 * @param {{ openForTool?: string | null, activeTool?: string, writingTools?: readonly string[] }} [opts]
 * @returns {string}
 */
export function resolveConfigPopoverTargetTool({
  openForTool = null,
  activeTool = 'marker',
  writingTools = []
} = {}) {
  if (openForTool && Array.isArray(writingTools) && writingTools.includes(openForTool)) {
    return openForTool;
  }
  return activeTool;
}

/**
 * Determina se la modifica di un parametro dentro `#toolConfigPopover` debba
 * attivare lo strumento associato al popover (quando diverso dallo strumento attivo).
 *
 * @param {{ openForTool?: string | null, activeTool?: string, stationeryTools?: readonly string[] }} [opts]
 * @returns {string | null}
 */
export function resolveToolToActivateOnPopoverEdit({
  openForTool = null,
  activeTool = 'marker',
  stationeryTools = []
} = {}) {
  if (!openForTool || !Array.isArray(stationeryTools) || !stationeryTools.includes(openForTool)) {
    return null;
  }
  return openForTool !== activeTool ? openForTool : null;
}

/**
 * Determina se il canale hover di un popover possa chiudersi automaticamente
 * all'uscita del puntatore, bloccando la chiusura mentre un controllo nativo
 * (drag su slider, `<select>` aperto o `<input type="color">` attivo) è in corso.
 *
 * @param {{ pointerDown?: boolean, selectOpen?: boolean, activeTagName?: string, activeInputType?: string }} [opts]
 * @returns {boolean}
 */
export function canAutoCloseHoverPopover({
  pointerDown = false,
  selectOpen = false,
  activeTagName = '',
  activeInputType = ''
} = {}) {
  if (pointerDown || selectOpen) return false;
  const tag = String(activeTagName || '').toUpperCase();
  const type = String(activeInputType || '').toLowerCase();
  if (tag === 'INPUT' && type === 'color') return false;
  return true;
}

