/**
 * @module features/tools/pointer-cancel-helpers
 *
 * Logica pura per la gestione sicura di `pointercancel` (evita di salvare tratti
 * involontari da palmo / gesture OS su iOS e Android) e per sopprimere l'apertura
 * accidentale del menu contestuale `#pasteContextMenu` con tasto stilo o durante
 * scrittura/cancellazione.
 */

export const PEN_CONTEXT_MENU_COOLDOWN_MS = 650;
export const POINTER_CANCEL_COMMIT_MIN_MS = 350;
export const POINTER_CANCEL_COMMIT_MIN_POINTS = 13;
export const POINTER_CANCEL_COMMIT_MIN_PATH_PX = 35;

/**
 * Classifica l'azione corretta da eseguire su `pointercancel`.
 *
 * @returns {'ignore' | 'text' | 'eraser' | 'lasso-resize' | 'lasso-drag' | 'pending-shape' | 'scribble' | 'lasso-path' | 'ink-commit' | 'ink-discard'}
 */
export function classifyPointerCancelAction({
  pointerId = null,
  currentPointerId = null,
  pointerType = '',
  isDrawing = false,
  activeTool = 'pen',
  penEraserActive = false,
  gestureUsedEraser = false,
  isResizingSelection = false,
  isDraggingSelection = false,
  hasPendingShape = false,
  scribbleMode = false,
  currentStroke = null,
  now = 0
} = {}) {
  if (currentPointerId !== null && pointerId !== null && pointerId !== currentPointerId) {
    return 'ignore';
  }
  if (
    currentPointerId === null &&
    !isDrawing &&
    !isResizingSelection &&
    !isDraggingSelection &&
    !currentStroke &&
    !hasPendingShape &&
    !scribbleMode
  ) {
    return 'ignore';
  }

  if (activeTool === 'text' && !penEraserActive) return 'text';
  if (gestureUsedEraser || penEraserActive || activeTool === 'eraser') return 'eraser';
  if (isResizingSelection) return 'lasso-resize';
  if (isDraggingSelection) return 'lasso-drag';
  if (hasPendingShape) return 'pending-shape';
  if (scribbleMode) return 'scribble';
  if (activeTool === 'lasso') return 'lasso-path';

  if (currentStroke) {
    const isRealPen = pointerType === 'pen' && Boolean(currentStroke._hasSeenRealPressure);
    if (!isRealPen) return 'ink-discard';

    const startTime = Number.isFinite(currentStroke.startTime) ? currentStroke.startTime : now;
    const elapsed = Math.max(0, now - startTime);
    const ptsLen = Array.isArray(currentStroke.points) ? currentStroke.points.length : 0;
    const pathLen = Number.isFinite(currentStroke._pathLen) ? currentStroke._pathLen : 0;
    if (
      elapsed >= POINTER_CANCEL_COMMIT_MIN_MS &&
      ptsLen >= POINTER_CANCEL_COMMIT_MIN_POINTS &&
      pathLen >= POINTER_CANCEL_COMMIT_MIN_PATH_PX
    ) {
      return 'ink-commit';
    }
    return 'ink-discard';
  }

  return 'ignore';
}

/**
 * Determina se l'evento `contextmenu` deve essere soppresso per evitare aperture
 * accidentali di `#pasteContextMenu` (es. tasto laterale S Pen / Surface, penna attiva
 * o tocco prolungato con strumenti di scrittura su Android/Windows).
 */
export function shouldSuppressPasteContextMenu({
  hasClipboard = false,
  editingTextBoxId = null,
  isDrawing = false,
  penEraserActive = false,
  isPenEraserEvent = false,
  pointerType = '',
  activeTool = 'pen',
  lastPenActivityTs = 0,
  now = 0,
  penCooldownMs = PEN_CONTEXT_MENU_COOLDOWN_MS
} = {}) {
  if (!hasClipboard || editingTextBoxId) return true;
  if (isDrawing || penEraserActive || isPenEraserEvent) return true;
  if (pointerType === 'pen' || pointerType === 'eraser') return true;
  if (pointerType === 'touch' && activeTool !== 'lasso') return true;
  if (lastPenActivityTs > 0 && now >= lastPenActivityTs && (now - lastPenActivityTs) < penCooldownMs) {
    return true;
  }
  return false;
}
