// ============================================================
// PEN CURSOR — puntino proporzionale stile OneNote per strumenti di scrittura
// ============================================================

import { state, viewport } from '../../shared/core/state.js';
import { on } from '../../shared/core/events.js';
import { PAGE_WIDTH } from '../render/canvas-helpers.js';
import { getCanvasRect, isPenEraser } from './pointer-utils.js';
import {
  isInkCursorTool,
  shouldShowPenCursorForInput,
  computePenCursorDiameterPx,
  computePenCursorAppearance
} from './pen-cursor-helpers.js';

let _penCursorEl = null;
let _penCursorRaf = null;
let _penCursorLastX = 0;
let _penCursorLastY = 0;
let _penCursorPageData = null;

function _ensurePenCursor() {
  if (_penCursorEl) return _penCursorEl;
  let el = document.getElementById('penCursor');
  if (!el) {
    el = document.createElement('div');
    el.id = 'penCursor';
    el.className = 'pen-cursor';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
  }
  _penCursorEl = el;
  return el;
}

export function syncBodyInkCursorClass() {
  if (typeof document === 'undefined' || !document.body) return;
  const active = isInkCursorTool(state.activeTool) && !state._penEraserActive;
  document.body.classList.toggle('ink-cursor-active', active);
}

function _applyPenCursorFrame() {
  _penCursorRaf = null;
  const el = _penCursorEl;
  const pageData = _penCursorPageData;
  if (!el || !pageData || !pageData.canvas) return;
  if (state.isDrawing || !isInkCursorTool(state.activeTool) || state._penEraserActive || state.scribbleMode) {
    el.classList.remove('visible');
    return;
  }

  const rect = getCanvasRect(pageData.canvas);
  if (!rect || rect.width <= 0) {
    el.classList.remove('visible');
    return;
  }

  const diameter = computePenCursorDiameterPx({
    tool: state.activeTool,
    strokeWidth: state.strokeWidth,
    canvasRectWidth: rect.width,
    pageWidth: PAGE_WIDTH
  });
  const appearance = computePenCursorAppearance({
    tool: state.activeTool,
    color: state.currentColor,
    opacity: state.currentOpacity,
    isDarkMode: state.isDarkMode,
    paperColor: state.paperColor
  });

  el.style.width = `${diameter}px`;
  el.style.height = `${diameter}px`;
  el.style.left = `${_penCursorLastX}px`;
  el.style.top = `${_penCursorLastY}px`;
  el.style.backgroundColor = appearance.background;
  el.style.borderColor = appearance.borderColor;
  el.style.boxShadow = appearance.boxShadow;
  el.classList.add('visible');
}

export function updatePenCursor(e, pageData) {
  if (!e || !pageData || !pageData.canvas) return;
  _ensurePenCursor();
  _penCursorLastX = e.clientX;
  _penCursorLastY = e.clientY;
  _penCursorPageData = pageData;
  syncBodyInkCursorClass();
  if (_penCursorRaf === null) {
    _penCursorRaf = requestAnimationFrame(_applyPenCursorFrame);
  }
}

export function hidePenCursor() {
  if (_penCursorRaf !== null) {
    cancelAnimationFrame(_penCursorRaf);
    _penCursorRaf = null;
  }
  if (_penCursorEl) _penCursorEl.classList.remove('visible');
}

export function shouldShowPenCursor(e) {
  const isPressed = Boolean(
    e && (
      e.type === 'pointerdown' ||
      (typeof e.buttons === 'number' && (e.buttons & 1) !== 0) ||
      (e.pointerType === 'pen' && Number.isFinite(e.pressure) && e.pressure > 0)
    )
  );
  return shouldShowPenCursorForInput({
    activeTool: state.activeTool,
    pointerType: e?.pointerType || 'mouse',
    penEraserActive: !!state._penEraserActive,
    eventIsPenEraser: isPenEraser(e),
    scribbleMode: !!state.scribbleMode,
    isPanning: !!viewport.isPanning,
    isPinching: !!viewport.isPinching,
    isDrawing: !!state.isDrawing,
    isPressed,
    activePointerCount: viewport.activePointers?.size || 0
  });
}

function _refreshIfVisible() {
  syncBodyInkCursorClass();
  if (!isInkCursorTool(state.activeTool) || state._penEraserActive) {
    hidePenCursor();
    return;
  }
  if (_penCursorEl && _penCursorEl.classList.contains('visible') && _penCursorPageData?.canvas) {
    if (_penCursorRaf === null) {
      _penCursorRaf = requestAnimationFrame(_applyPenCursorFrame);
    }
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('inknote:tool-changed', _refreshIfVisible);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hidePenCursor();
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('inknote:notebook-closed', hidePenCursor);
  window.addEventListener('blur', hidePenCursor);
}

on('toolbar-settings:changed', _refreshIfVisible);
on('settings:changed', _refreshIfVisible);
