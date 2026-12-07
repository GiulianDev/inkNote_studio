/**
 * @module features/toolbar/toolbar
 *
 * FEATURE TOOLBAR v2.3 — mainbar + dock contestuali + colori foglio
 *                          + drag&drop mainbar (long-press)
 *                          + stile tratto (solid/dashed/dotted/dash-dot).
 *
 * Interazione mainbar:
 *   - Long-press (450ms) su un .main-menu-btn → drag mode
 *   - Trascina orizzontale → riordina
 *   - Trascina giù (sotto la mainbar) → nasconde (con regole min 3 + no attivo)
 *   - Le modalità nascoste appaiono nel menu ⋯ con bottoni "Mostra X"
 *
 * NOTA drag: i listener pointermove/up sono su document (non sul bottone)
 * e NON usiamo setPointerCapture. Motivo: durante il drag, per riordinare
 * chiamiamo insertBefore(), che rimuove e reinserisce il nodo nel DOM.
 * La spec Pointer Events dice che rimuovere un elemento con pointer capture
 * attivo lo rilascia automaticamente → i pointermove successivi non
 * arriverebbero più al bottone e il drag si bloccherebbe dopo il primo move.
 * Con i listener su document il capture non serve e il drag resta stabile.
 */

import './toolbar.css';
import toolbarHtml from './toolbar.html?raw';

import { state, authState } from '../../shared/core/state.js';
import { on, emit } from '../../shared/core/events.js';
import { showToast } from '../../shared/ui-components/toast.js';
import {
  updateSettings, getSettings, onSettingsChanged, MAIN_MENU_IDS, WRITING_TOOL_IDS
} from '../../shared/core/app-settings.js';
import {
  getToolbarSettings, getActiveTool, getActiveToolConfig,
  updateToolbarSettings, STROKE_STYLES, normalizeSmoothingAlgorithm,
  onToolbarSettingsChanged
} from './toolbar-settings.js';
import {
  RECENT_COLORS_MAX,
  normalizeHexColor,
  pushRecentColor,
  colorsEqual
} from './color-palette.js';
import { createColorPopoverController } from './color-popover.js';
import { changeBackgroundPattern } from '../editor/pages.js';
import { pushHistory } from '../history/history.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import { redrawPageCanvas } from '../render/render.js';
import { getDefaultPaperColors } from '../render/paper-pattern-spec.js';
import {
  clearSelection, hasLassoSelection, hasLassoClipboard,
  copySelection, cutSelection, pasteSelection, duplicateSelection, deleteSelection
} from '../tools/selection/lazo.js';
import {
  getActiveTextStyle, getActiveTextBox, applyTextStylePatch,
  editSelectedTextBox, deleteSelectedTextBox, clearTextBoxSelection,
  refocusActiveTextEditorIfEditing, refreshActiveTextEditorTheme
} from '../tools/text.js';
import {
  createDockAutoHideController,
  DEFAULT_WRITING_INACTIVITY_MS,
  resolveSecondaryToolbarMenuAction,
  shouldKeepSecondaryToolbarCollapsedOnAutoHide
} from './dock-autohide.js';
import {
  createHoverPreviewChannel,
  isHoverPreviewPointerEvent,
  shouldAllowHoverPreviewAfterStroke,
  resolveConfigPopoverTargetTool,
  resolveToolToActivateOnPopoverEdit,
  canAutoCloseHoverPopover
} from './toolbar-hover-preview.js';
import { getDefaultCanvasCursorForTool } from '../tools/pen-cursor-helpers.js';
import { syncBodyInkCursorClass } from '../tools/pen-cursor.js';
import {
  initAppFullscreenSync,
  toggleAppFullscreen,
  onAppFullscreenChange
} from '../../shared/core/fullscreen.js';
import {
  createFloatingMenu,
  closeAllFloatingMenus,
  registerExternalMenuCloser,
  isFloatingMenuOpen
} from '../../shared/ui-components/floating-menu.js';
import {
  computeFloatingMenuPosition,
  getVisualViewportRect
} from '../../shared/ui-components/floating-menu-position.js';
import { createHorizontalLongPressReorder } from '../../shared/ui-components/horizontal-drag-reorder.js';
import './tool-dock.js';

let _mounted = false;
let _hintShownThisSession = false;

// ============================================================
// MENU CONTESTUALE (runtime-only)
// ============================================================

/** @type {'writing'|'text'|'selection'} */
let _mainMenu = 'writing';
let _secondaryCollapsed = false;
let _toolConfigOpenFor = null;
let _previewMainMenu = null;
let _previewToolConfigFor = null;
let _previewQuickPopover = null;
let _lastHoverPointerType = 'mouse';
let _toolPopoverPointerDown = false;
let _toolPopoverSelectOpen = false;
let _quickPopoverPointerDown = false;
let _modeHoverRestoreState = null;
let _hoverWindowListenersAttached = false;
let _lastCanvasPenUpAt = 0;

function _shouldPinOnClick() {
  if (!state.settings?.autoHideDock) return true;
  return _lastHoverPointerType !== 'mouse' && _lastHoverPointerType !== 'pen';
}

function _shouldDefaultCollapseAutoHide() {
  return shouldKeepSecondaryToolbarCollapsedOnAutoHide({
    autoHideDock: !!state.settings?.autoHideDock,
    fingerWriting: !!state.fingerWriting
  });
}

function _hasActiveColorInputInQuickPopover() {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active || active.tagName !== 'INPUT' || active.type !== 'color') return false;
  const pagePop = document.getElementById('pagePopover');
  return Boolean(pagePop && pagePop.contains(active));
}

function _syncHoverPreviewBodyClasses() {
  if (typeof document === 'undefined' || !document.body) return;
  document.body.classList.toggle('dock-hover-preview', Boolean(_previewMainMenu));
  document.body.classList.toggle(
    'dock-popover-hover-preview',
    Boolean(_previewToolConfigFor || _previewQuickPopover)
  );
}

const _dockAutoHide = createDockAutoHideController({
  inactivityDelayMs: DEFAULT_WRITING_INACTIVITY_MS,
  enabled: false,
  onVisibilityChange: (hidden) => {
    if (hidden) {
      _cancelAllHoverPreviews();
      closeAllEditorMenus();
    }
    document.body.classList.toggle('dock-auto-hidden', hidden);
    _syncMainMenuButtonsUI();
    emit('toolbar:menu-changed', { menu: _mainMenu, collapsed: _secondaryCollapsed || hidden });
  }
});

const WRITING_TOOLS = ['pen', 'pencil', 'marker', 'highlighter'];
const STATIONERY_TOOLS = ['marker', 'pencil', 'pen', 'highlighter', 'eraser'];
const STYLE_CAPABLE_TOOLS = ['pen', 'pencil', 'marker'];
const SECONDARY_MODES = ['writing', 'text', 'selection'];
const TOOL_LABELS = {
  marker: 'Penna',
  pencil: 'Matita',
  pen: 'Stilografica',
  highlighter: 'Evidenziatore',
  eraser: 'Gomma'
};
let _lastWritingTool = 'marker';

const MENU_TO_DEFAULT_TOOL = {
  writing:   null,
  text:      'text',
  selection: 'lasso',
  shapes:    null,
  page:      null
};

const MENU_META = {
  writing: {
    label: 'Scrittura',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></svg>'
  },
  text: {
    label: 'Testo',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" x2="15" y1="20" y2="20"/><line x1="12" x2="12" y1="4" y2="20"/></svg>'
  },
  selection: {
    label: 'Selezione',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 22a5 5 0 0 1-2-4"/><path d="M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1"/><path d="M5 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/></svg>'
  },
  shapes: {
    label: 'Forme',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z"/><rect x="3" y="14" width="7" height="7" rx="1"/><circle cx="17.5" cy="17.5" r="3.5"/></svg>'
  },
  page: {
    label: 'Foglio',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>'
  }
};

// ============================================================
// MOUNT
// ============================================================

export function mountToolbar() {
  if (_mounted || document.getElementById('mainHeader')) {
    _mounted = true;
    return;
  }
  const mount = document.getElementById('toolbarMount');
  if (!mount) return;
  mount.insertAdjacentHTML('beforebegin', toolbarHtml);
  mount.remove();
  _setupColorPopover();
  _setupMenuOverflow();
  _setupToolConfigPopover();
  _setupShapesPopover();
  _setupPagePopover();
  registerExternalMenuCloser('colorPopover', hideColorPickerPopover);
  registerExternalMenuCloser('toolConfigPopover', hideToolConfigPopover);
  registerExternalMenuCloser('shapesPopover', hideShapesPopover);
  registerExternalMenuCloser('pagePopover', hidePagePopover);
  _setupDockButtons();
  _setupHoverPreview();
  _setupMainMenuDrag();
  _setupWritingToolsDrag();
  _setMainMenu('writing', { silent: true });
  applyMainMenuOrderToUI();
  applyWritingToolsOrderToUI();
  _syncToolColorDots();
  _dockAutoHide.setEnabled(!!getSettings().autoHideDock && !_shouldDefaultCollapseAutoHide());
  if (_shouldDefaultCollapseAutoHide()) {
    _secondaryCollapsed = true;
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  }

  onSettingsChanged(({ changed }) => {
    if (changed.includes('mainMenuOrder') || changed.includes('mainMenuHidden')) {
      applyMainMenuOrderToUI();
      if (_toolbarMenuCtrl?.isOpen()) _renderOverflowMenu();
    }
    if (changed.includes('writingToolsOrder')) {
      applyWritingToolsOrderToUI();
    }
    if (changed.includes('theme') || changed.includes('theme.effective')) {
      applyPageColorsToUI();
      refreshActiveTextEditorTheme();
    }
    if (changed.includes('autoHideDock') || changed.includes('palmRejection')) {
      _cancelAllHoverPreviews();
      _secondaryCollapsed = _shouldDefaultCollapseAutoHide();
      setDockDrawingHidden(false, { immediate: true });
      _applyMenuToDOM();
      _syncMainMenuButtonsUI();
    }
    if (changed.includes('adaptivePressure')) {
      applyAdaptivePressureToUI();
    }
  });

  onToolbarSettingsChanged(({ changed }) => {
    if (changed.includes('init') || changed.includes('reset')) {
      _syncToolbarModeToActiveTool();
      return;
    }
    if (changed.includes('text')) {
      applyTextControlsToUI();
    }
    if (changed.includes('lassoMode') || changed.includes('lassoSelectInk') || changed.includes('lassoSelectText')) {
      applyLassoControlsToUI();
    }
    if (changed.includes('snapLines') || changed.includes('lineAngleOrigin')) {
      applySnapTogglesToUI();
    }
    if (changed.includes('showMargins')) {
      applyPageMarginsToUI();
    }
  });

  window.addEventListener('inknote:text-selection-changed', () => {
    applyTextControlsToUI();
  });

  window.addEventListener('inknote:selection-changed', (e) => {
    if (e.detail && e.detail.activateLasso && state.activeTool !== 'lasso') {
      _activateLassoKeepingSelection();
    } else {
      applyLassoControlsToUI();
    }
  });

  window.addEventListener('blur', () => {
    _cancelAllHoverPreviews();
    _secondaryCollapsed = _shouldDefaultCollapseAutoHide();
    setDockDrawingHidden(false, { immediate: true });
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  });

  on('history:restore', (detail) => {
    if (detail && ('paperColor' in detail || 'patternColor' in detail || 'showMargins' in detail)) {
      const patch = {};
      if ('paperColor' in detail) patch.paperColor = detail.paperColor ?? null;
      if ('patternColor' in detail) patch.patternColor = detail.patternColor ?? null;
      if ('showMargins' in detail) patch.showMargins = detail.showMargins !== false;
      updateToolbarSettings(patch, { silent: true });
    }
    applyBgPatternToUI();
    applyPageColorsToUI();
    applyPageMarginsToUI();
    refreshActiveTextEditorTheme();
  });

  on('ink:color-used', ({ color, tool }) => {
    if (!color) return;
    _colorPopover.clearPendingRecent(color);
    saveRecentColor(color, tool);
  });

  on('auth:changed', () => {
    syncSendMenuAuthState();
  });

  on('editor:page-count-changed', () => {
    refreshPageCounter();
  });

  on('editor:dock-drawing-hidden', ({ hidden, immediate } = {}) => {
    setDockDrawingHidden(!!hidden, { immediate: !!immediate });
  });

  _mounted = true;
}

export function refreshPageCounter() {
  const el = document.getElementById('pageCounterText');
  if (el) el.innerText = `Pagina ${state.activePageIndex + 1} di ${state.pages.length}`;
}

// ============================================================
// PERSONALIZZAZIONE MAINBAR (ordine + nascosti)
// ============================================================

export function applyMainMenuOrderToUI() {
  const mainBar = document.getElementById('mainMenuBar');
  if (!mainBar) return;

  const s = getSettings();
  const order  = s.mainMenuOrder  || MAIN_MENU_IDS;
  const hidden = new Set(s.mainMenuHidden || []);

  order.forEach(menu => {
    const btn = document.getElementById(`menuBtn-${menu}`);
    if (!btn) return;
    const shouldShow = !hidden.has(menu) || menu === _mainMenu;
    btn.style.display = shouldShow ? '' : 'none';
    mainBar.appendChild(btn);
  });
}

export function applyWritingToolsOrderToUI() {
  const group = document.getElementById('writingToolsGroup');
  if (!group) return;

  const s = getSettings();
  const order = s.writingToolsOrder || WRITING_TOOL_IDS;
  order.forEach(tool => {
    const btn = document.getElementById(`btnTool-${tool}`);
    if (btn) group.appendChild(btn);
  });
}

// --- Drag & drop su mainbar e strumenti scrittura (unificati) ---

const DRAG_LONG_PRESS_MS = 450;
const DRAG_MOVE_CANCEL_PX = 10;
const DRAG_HIDE_THRESHOLD_PX = 40;

let _toolHintShownThisSession = false;

function _setupMainMenuDrag() {
  const mainBar = document.getElementById('mainMenuBar');
  if (!mainBar) return;

  createHorizontalLongPressReorder({
    container: mainBar,
    itemSelector: '.main-menu-btn',
    bodyDragClass: 'menu-dragging',
    longPressMs: DRAG_LONG_PRESS_MS,
    moveCancelPx: DRAG_MOVE_CANCEL_PX,
    dropOutsideThresholdPx: DRAG_HIDE_THRESHOLD_PX,
    capturePointer: false,
    onDragStart: () => {
      _cancelAllHoverPreviews();
      closeAllEditorMenus();
      if (!_hintShownThisSession) {
        _hintShownThisSession = true;
        showToast('Trascina per riordinare, giù per nascondere', '↔️');
      }
    },
    onCommit: (orderedEls) => {
      const newOrder = orderedEls.map(b => b.dataset.menu).filter(Boolean);
      const current = getSettings().mainMenuOrder || [];
      if (newOrder.join('|') === current.join('|')) return;
      updateSettings({ mainMenuOrder: newOrder }, { persist: true });
    },
    onDropOutside: (btn) => {
      _tryHideMenu(btn.dataset.menu);
    }
  });
}

function _setupWritingToolsDrag() {
  const group = document.getElementById('writingToolsGroup');
  if (!group) return;

  createHorizontalLongPressReorder({
    container: group,
    itemSelector: '.dock-tool-btn',
    bodyDragClass: 'tool-dragging',
    longPressMs: DRAG_LONG_PRESS_MS,
    moveCancelPx: DRAG_MOVE_CANCEL_PX,
    capturePointer: false,
    canDragItem: (btn) => !!btn.dataset.tool,
    onDragStart: () => {
      _cancelAllHoverPreviews();
      hideToolConfigPopover();
      if (!_toolHintShownThisSession) {
        _toolHintShownThisSession = true;
        showToast('Trascina orizzontalmente per riordinare gli strumenti', '↔️');
      }
    },
    onCommit: (orderedEls) => {
      const newOrder = orderedEls.map(b => b.dataset.tool).filter(Boolean);
      const current = getSettings().writingToolsOrder || [];
      if (newOrder.join('|') === current.join('|')) return;
      updateSettings({ writingToolsOrder: newOrder }, { persist: true });
    }
  });
}

function _tryHideMenu(menu) {
  if (!MENU_META[menu]) return;
  const s = getSettings();
  const order = s.mainMenuOrder || MAIN_MENU_IDS;
  const hidden = new Set(s.mainMenuHidden || []);

  if (menu === _mainMenu) {
    showToast('La modalità attiva non può essere nascosta', '🔒');
    return;
  }
  if (hidden.has(menu)) return;

  const visibleCount = order.filter(m => !hidden.has(m)).length;
  if (visibleCount <= 3) {
    showToast('Devi tenere almeno 3 modalità visibili', '⚠️');
    return;
  }

  hidden.add(menu);
  updateSettings({ mainMenuHidden: [...hidden] }, { persist: true });
}

// ============================================================
// MENU CONTESTUALE
// ============================================================

export function getMainMenu() { return _mainMenu; }

export function setMainMenu(menu, opts = {}) {
  _setMainMenu(menu, opts);
}

/**
 * Gestisce la visibilità del dock durante la scrittura (autoHideDock) tramite
 * buffer a stati (`idle` → `writing` → `buffering` → `idle`).
 * Il dock riappare solo se l'attività di scrittura resta inattiva in modo
 * continuativo, oppure subito passando `{ immediate: true }`.
 */
export function setDockDrawingHidden(hidden, { immediate = false } = {}) {
  const autoHideEnabled = !!state.settings?.autoHideDock;
  const strictHoverOnly = _shouldDefaultCollapseAutoHide();
  _dockAutoHide.setEnabled(autoHideEnabled && !strictHoverOnly);

  if (strictHoverOnly) {
    if (hidden) {
      _cancelAllHoverPreviews();
      closeAllEditorMenus();
      if (!_secondaryCollapsed) {
        _secondaryCollapsed = true;
        _applyMenuToDOM();
        _syncMainMenuButtonsUI();
      }
    }
    _dockAutoHide.revealNow();
    return;
  }

  if (hidden && autoHideEnabled) {
    _dockAutoHide.beginWriting();
    return;
  }

  if (immediate || !autoHideEnabled) {
    _dockAutoHide.revealNow();
    return;
  }

  _dockAutoHide.endWriting();
}

const TOOL_TO_MENU = {
  pen: 'writing',
  pencil: 'writing',
  marker: 'writing',
  highlighter: 'writing',
  eraser: 'writing',
  text: 'text',
  lasso: 'selection'
};

function _syncPageCursorsForActiveTool() {
  const nextCursor = getDefaultCanvasCursorForTool(state.activeTool, {
    penEraserActive: !!state._penEraserActive
  });
  syncBodyInkCursorClass();
  state.pages.forEach(p => {
    if (p && p.canvas) p.canvas.style.cursor = nextCursor;
  });
}

function _syncMainMenuButtonsUI() {
  const shapesOpen = isShapesPopoverOpen();
  const pageOpen = isPagePopoverOpen();
  const highlightedMenu = shapesOpen ? 'shapes' : (pageOpen ? 'page' : _mainMenu);
  const row2Open = Boolean(_previewMainMenu) || (!_secondaryCollapsed && !_dockAutoHide.isHidden());

  document.querySelectorAll('.main-menu-btn').forEach(btn => {
    const menu = btn.dataset.menu;
    btn.classList.toggle('active', menu === highlightedMenu);
    btn.classList.toggle('hover-preview', menu === _previewMainMenu || menu === _previewQuickPopover);
    if (SECONDARY_MODES.includes(menu)) {
      const expanded = (_previewMainMenu ? menu === _previewMainMenu : menu === _mainMenu) && row2Open;
      btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
  });
  document.getElementById('menuBtn-shapes')?.setAttribute('aria-expanded', shapesOpen ? 'true' : 'false');
  document.getElementById('menuBtn-page')?.setAttribute('aria-expanded', pageOpen ? 'true' : 'false');
}

function _syncToolButtonsPreviewUI() {
  document.querySelectorAll('.tool-btn--stationery').forEach(btn => {
    btn.classList.toggle('hover-preview', btn.dataset.tool === _previewToolConfigFor);
  });
}

function _isHoverPreviewEligible(e) {
  const isDragging =
    typeof document !== 'undefined' &&
    document.body &&
    (document.body.classList.contains('menu-dragging') ||
     document.body.classList.contains('tool-dragging'));
  if (!isHoverPreviewPointerEvent(e, {
    enabled: !!state.settings?.autoHideDock,
    isDragging
  })) {
    return false;
  }
  return shouldAllowHoverPreviewAfterStroke({
    pointerType: e.pointerType,
    nowMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    lastStrokeEndMs: _lastCanvasPenUpAt
  });
}

const _modeHoverPreview = createHoverPreviewChannel({
  closeAfterCommitOnLeave: true,
  canAutoClose: () =>
    _toolHoverPreview.getPointerZone() === 'none' &&
    !isToolConfigPopoverOpen() &&
    !isAnyEditorPopoverOpen(),
  onPreview: (menu) => {
    if (!SECONDARY_MODES.includes(menu)) return;
    if (_modeHoverRestoreState === null) {
      _modeHoverRestoreState = {
        collapsed: _secondaryCollapsed,
        autoHidden: _dockAutoHide.isHidden()
      };
    }
    _quickPopoverHoverPreview.dismissNow();
    _toolHoverPreview.dismissNow();
    closeAllEditorMenus();
    _previewMainMenu = menu;
    _syncHoverPreviewBodyClasses();
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  },
  onCommit: (menu) => {
    _commitMainMenuFromHover(menu);
  },
  onDismiss: () => {
    _modeHoverRestoreState = null;
    _previewMainMenu = null;
    _syncHoverPreviewBodyClasses();
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  },
  onCommitLeave: () => {
    const restore = _modeHoverRestoreState;
    _modeHoverRestoreState = null;
    _previewMainMenu = null;
    _syncHoverPreviewBodyClasses();
    if (restore?.collapsed || state.settings?.autoHideDock) {
      _secondaryCollapsed = true;
    } else if (restore?.autoHidden && state.settings?.autoHideDock) {
      _dockAutoHide.beginWriting();
      _dockAutoHide.endWriting();
    }
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  }
});

const _quickPopoverHoverPreview = createHoverPreviewChannel({
  closeAfterCommitOnLeave: true,
  canAutoClose: () => !_quickPopoverPointerDown && !_hasActiveColorInputInQuickPopover(),
  onPreview: (menu) => {
    _modeHoverPreview.dismissNow();
    _toolHoverPreview.dismissNow();
    _previewQuickPopover = menu;
    _syncHoverPreviewBodyClasses();
    if (menu === 'shapes') showShapesPopover({ preview: true });
    else if (menu === 'page') showPagePopover({ preview: true });
  },
  onCommit: () => {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    setDockDrawingHidden(false, { immediate: true });
    _syncMainMenuButtonsUI();
  },
  onDismiss: (menu) => {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    if (menu === 'shapes') hideShapesPopover();
    else if (menu === 'page') hidePagePopover();
  },
  onCommitLeave: (menu) => {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    if (menu === 'shapes') hideShapesPopover();
    else if (menu === 'page') hidePagePopover();
  }
});

const _toolHoverPreview = createHoverPreviewChannel({
  closeAfterCommitOnLeave: true,
  canAutoClose: () => canAutoCloseHoverPopover({
    pointerDown: _toolPopoverPointerDown,
    selectOpen: _toolPopoverSelectOpen
  }),
  onPreview: (toolName) => {
    if (!STATIONERY_TOOLS.includes(toolName)) return;
    _quickPopoverHoverPreview.dismissNow();
    _previewToolConfigFor = toolName;
    _syncHoverPreviewBodyClasses();
    showToolConfigPopover(toolName, document.getElementById(`btnTool-${toolName}`), { preview: true });
    _syncToolButtonsPreviewUI();
  },
  onCommit: () => {
    _previewToolConfigFor = null;
    _syncHoverPreviewBodyClasses();
    if (_modeHoverPreview.isPreviewing()) {
      const previewMenu = _previewMainMenu || _mainMenu;
      _commitMainMenuFromHover(previewMenu, { keepMenus: 'toolConfigPopover' });
      _modeHoverPreview.markCommitted(previewMenu, { pin: false });
    }
    setDockDrawingHidden(false, { immediate: true });
    if (_secondaryCollapsed) {
      _secondaryCollapsed = false;
    }
    _applyMenuToDOM();
    applyMainMenuOrderToUI();
    _syncMainMenuButtonsUI();
    _syncToolButtonsPreviewUI();
    _repositionToolConfigPopover();
  },
  onDismiss: () => {
    _previewToolConfigFor = null;
    _syncHoverPreviewBodyClasses();
    hideToolConfigPopover();
    _syncToolButtonsPreviewUI();
  },
  onCommitLeave: () => {
    _previewToolConfigFor = null;
    _syncHoverPreviewBodyClasses();
    hideToolConfigPopover();
    _syncToolButtonsPreviewUI();
  }
});

function _cancelAllHoverPreviews() {
  _toolPopoverPointerDown = false;
  _toolPopoverSelectOpen = false;
  _quickPopoverPointerDown = false;
  _modeHoverRestoreState = null;
  _toolHoverPreview.dismissNow();
  _quickPopoverHoverPreview.dismissNow();
  _modeHoverPreview.dismissNow();
  _previewMainMenu = null;
  _previewToolConfigFor = null;
  _previewQuickPopover = null;
  _syncHoverPreviewBodyClasses();
  _syncToolButtonsPreviewUI();
  _syncMainMenuButtonsUI();
}

function _commitMainMenuFromHover(menu, { keepMenus = null } = {}) {
  if (!SECONDARY_MODES.includes(menu)) return;
  const prevPreviewMenu = _previewMainMenu;
  const wasHiddenOrCollapsed = _secondaryCollapsed || _dockAutoHide.isHidden();
  _previewMainMenu = menu;
  _syncHoverPreviewBodyClasses();
  setDockDrawingHidden(false, { immediate: true });
  closeAllEditorMenus({ keep: keepMenus });

  _secondaryCollapsed = false;

  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  if (menu !== prevPreviewMenu || wasHiddenOrCollapsed) {
    applyActiveToolToUI();
    applySnapTogglesToUI();
    applyEraserLevelToUI();
    applyStrokeStyleToUI();
    applyTextControlsToUI();
    applyLassoControlsToUI();
    _syncPageCursorsForActiveTool();
  }
}

function _setupHoverPreview() {
  if (!_hoverWindowListenersAttached && typeof window !== 'undefined' && typeof document !== 'undefined') {
    _hoverWindowListenersAttached = true;
    document.addEventListener('pointerdown', (e) => {
      if (e && e.pointerType) {
        _lastHoverPointerType = e.pointerType;
      }
    }, true);
    const handlePointerRelease = (e) => {
      if (e && (e.pointerType === 'pen' || e.pointerType === 'eraser')) {
        const insideToolbar = e.target?.closest?.(
          '#mainHeader, #secondaryToolbar, #toolConfigPopover, #shapesPopover, #pagePopover, #colorPickerPopover, #toolbarMenuPanel'
        );
        if (!insideToolbar) {
          _lastCanvasPenUpAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        }
      }
      if (_toolPopoverPointerDown) {
        _toolPopoverPointerDown = false;
        _toolHoverPreview.scheduleCloseCheck();
      }
      if (_quickPopoverPointerDown) {
        _quickPopoverPointerDown = false;
        _quickPopoverHoverPreview.scheduleCloseCheck();
      }
    };
    window.addEventListener('pointerup', handlePointerRelease, true);
    window.addEventListener('pointercancel', handlePointerRelease, true);
  }

  const secondaryToolbar = document.getElementById('secondaryToolbar');
  const toolConfigPopover = document.getElementById('toolConfigPopover');
  const shapesPopover = document.getElementById('shapesPopover');
  const pagePopover = document.getElementById('pagePopover');

  document.querySelectorAll('.main-menu-btn').forEach(btn => {
    const menu = btn.dataset.menu;
    if (!menu) return;
    const channel = SECONDARY_MODES.includes(menu)
      ? _modeHoverPreview
      : ((menu === 'shapes' || menu === 'page') ? _quickPopoverHoverPreview : null);
    if (!channel) return;

    const handleEnterOrMove = (e) => {
      if (!_isHoverPreviewEligible(e)) return;
      if (
        channel === _modeHoverPreview &&
        menu === _mainMenu &&
        !_previewMainMenu &&
        !_secondaryCollapsed &&
        !_dockAutoHide.isHidden() &&
        !_modeHoverPreview.isPreviewing()
      ) {
        const shouldPin = _modeHoverRestoreState === null;
        _modeHoverPreview.markCommitted(menu, { inTrigger: true, pin: shouldPin });
        return;
      }
      channel.enterTrigger(menu);
    };
    btn.addEventListener('pointerenter', handleEnterOrMove);
    btn.addEventListener('pointermove', handleEnterOrMove);
    btn.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      channel.leaveTrigger(menu);
    });
  });

  if (secondaryToolbar) {
    const handleRow2EnterOrMove = (e) => {
      if (!_isHoverPreviewEligible(e)) return;
      _modeHoverPreview.enterTarget();
    };
    secondaryToolbar.addEventListener('pointerenter', handleRow2EnterOrMove);
    secondaryToolbar.addEventListener('pointermove', handleRow2EnterOrMove);
    secondaryToolbar.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      _modeHoverPreview.leaveTarget();
    });
    secondaryToolbar.addEventListener('transitionend', (e) => {
      if (e.propertyName === 'transform') {
        repositionEditorPopovers();
      }
    });
  }

  document.querySelectorAll('.tool-btn--stationery').forEach(btn => {
    const toolName = btn.dataset.tool;
    if (!toolName) return;
    const handleToolEnterOrMove = (e) => {
      if (!_isHoverPreviewEligible(e)) return;
      _toolHoverPreview.enterTrigger(toolName);
    };
    btn.addEventListener('pointerenter', handleToolEnterOrMove);
    btn.addEventListener('pointermove', handleToolEnterOrMove);
    btn.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      _toolHoverPreview.leaveTrigger(toolName);
    });
  });

  if (toolConfigPopover) {
    const handleToolPopEnterOrMove = (e) => {
      const isDragReentry = _toolPopoverPointerDown && (e.pointerType === 'mouse' || e.pointerType === 'pen');
      if (!_isHoverPreviewEligible(e) && !isDragReentry) return;
      _toolHoverPreview.enterTarget();
    };
    toolConfigPopover.addEventListener('pointerenter', handleToolPopEnterOrMove);
    toolConfigPopover.addEventListener('pointermove', handleToolPopEnterOrMove);
    toolConfigPopover.addEventListener('pointerdown', (e) => {
      if (e && (e.pointerType === 'mouse' || e.pointerType === 'pen')) {
        _toolPopoverPointerDown = true;
      }
      if (_toolHoverPreview.isPreviewing()) {
        _toolHoverPreview.enterTarget();
      }
    });
    toolConfigPopover.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      _toolHoverPreview.leaveTarget();
    });
  }

  if (shapesPopover) {
    const handleShapesEnterOrMove = (e) => {
      const isDragReentry = _quickPopoverPointerDown && (e.pointerType === 'mouse' || e.pointerType === 'pen');
      if (!_isHoverPreviewEligible(e) && !isDragReentry) return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'shapes') {
        _quickPopoverHoverPreview.enterTarget();
      }
    };
    shapesPopover.addEventListener('pointerenter', handleShapesEnterOrMove);
    shapesPopover.addEventListener('pointermove', handleShapesEnterOrMove);
    shapesPopover.addEventListener('pointerdown', (e) => {
      if (e && (e.pointerType === 'mouse' || e.pointerType === 'pen')) {
        _quickPopoverPointerDown = true;
      }
      if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'shapes') {
        _quickPopoverHoverPreview.enterTarget();
      }
    });
    shapesPopover.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'shapes') {
        _quickPopoverHoverPreview.leaveTarget();
      }
    });
  }

  if (pagePopover) {
    const handlePageEnterOrMove = (e) => {
      const isDragReentry = _quickPopoverPointerDown && (e.pointerType === 'mouse' || e.pointerType === 'pen');
      if (!_isHoverPreviewEligible(e) && !isDragReentry) return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'page') {
        _quickPopoverHoverPreview.enterTarget();
      }
    };
    pagePopover.addEventListener('pointerenter', handlePageEnterOrMove);
    pagePopover.addEventListener('pointermove', handlePageEnterOrMove);
    pagePopover.addEventListener('pointerdown', (e) => {
      if (e && (e.pointerType === 'mouse' || e.pointerType === 'pen')) {
        _quickPopoverPointerDown = true;
      }
      if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'page') {
        _quickPopoverHoverPreview.enterTarget();
      }
    });
    pagePopover.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'page') {
        _quickPopoverHoverPreview.leaveTarget();
      }
    });
  }
}

function _syncToolbarModeToActiveTool() {
  if (WRITING_TOOLS.includes(state.activeTool)) {
    _lastWritingTool = state.activeTool;
  }
  _cancelAllHoverPreviews();
  _mainMenu = TOOL_TO_MENU[state.activeTool] || 'writing';
  _secondaryCollapsed = _shouldDefaultCollapseAutoHide();
  setDockDrawingHidden(false, { immediate: true });
  closeAllEditorMenus();
  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  applyActiveToolToUI();
  applySnapTogglesToUI();
  applyEraserLevelToUI();
  applyStrokeStyleToUI();
  applyTextControlsToUI();
  applyLassoControlsToUI();
  applyPageColorsToUI();
  renderRecentColors();
  _syncPageCursorsForActiveTool();
}

function _activateLassoKeepingSelection() {
  if (state.activeTool === 'text') {
    clearTextBoxSelection();
  }
  _cancelAllHoverPreviews();
  closeAllEditorMenus();
  updateToolbarSettings({ activeTool: 'lasso' });
  _mainMenu = 'selection';
  _secondaryCollapsed = _shouldDefaultCollapseAutoHide();
  setDockDrawingHidden(false, { immediate: true });
  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  applyActiveToolToUI();
  applyEraserLevelToUI();
  applyStrokeStyleToUI();
  applyTextControlsToUI();
  applyLassoControlsToUI();
  _syncPageCursorsForActiveTool();

  document.dispatchEvent(new CustomEvent('inknote:tool-changed', { detail: { tool: 'lasso' } }));
}

function _setMainMenu(menu, opts = {}) {
  if (!MAIN_MENU_IDS.includes(menu)) return;

  if (opts.silent) {
    if (SECONDARY_MODES.includes(menu)) {
      _mainMenu = menu;
      _secondaryCollapsed = false;
    }
    _applyMenuToDOM();
    applyMainMenuOrderToUI();
    _syncMainMenuButtonsUI();
    return;
  }

  const action = resolveSecondaryToolbarMenuAction({
    clickedMenu: menu,
    currentMainMenu: _mainMenu,
    isCollapsed: _secondaryCollapsed,
    isAutoHidden: _dockAutoHide.isHidden(),
    hasQuickPopoverOpen: isShapesPopoverOpen() || isPagePopoverOpen()
  });

  if (action.kind === 'popover') {
    _modeHoverPreview.dismissNow();
    _toolHoverPreview.dismissNow();
    if (action.revealAutoHide) {
      setDockDrawingHidden(false, { immediate: true });
    }
    // Forme e Foglio sono popover rapidi a discesa: non alterano Riga 2 né lo strumento attivo
    if (menu === 'shapes') toggleShapesPopover();
    else if (menu === 'page') togglePagePopover();
    return;
  }

  _previewMainMenu = null;
  _quickPopoverHoverPreview.dismissNow();
  _toolHoverPreview.dismissNow();
  _syncHoverPreviewBodyClasses();

  const pinMenu = _shouldPinOnClick();
  if (action.nextCollapsed) {
    _modeHoverRestoreState = null;
    _modeHoverPreview.suppressUntilLeave(menu);
  } else {
    _modeHoverRestoreState = (!pinMenu && _shouldDefaultCollapseAutoHide())
      ? { collapsed: true, autoHidden: false }
      : null;
    _modeHoverPreview.markCommitted(menu, { inTrigger: true, pin: pinMenu });
  }

  if (action.revealAutoHide) {
    setDockDrawingHidden(false, { immediate: true });
  }

  const prevMenu = _mainMenu;
  closeAllEditorMenus();

  _mainMenu = action.nextMainMenu;
  _secondaryCollapsed = action.nextCollapsed;

  if (_mainMenu !== prevMenu) {
    const defaultTool = _mainMenu === 'writing' ? _lastWritingTool : MENU_TO_DEFAULT_TOOL[_mainMenu];
    if (defaultTool && state.activeTool !== defaultTool) {
      if (state.activeTool === 'text' && defaultTool !== 'text') {
        clearTextBoxSelection();
      }
      if (state.activeTool === 'lasso' && defaultTool !== 'lasso') {
        clearSelection({ dismissPinnedPaste: true });
      }
      updateToolbarSettings({ activeTool: defaultTool });
    }
  }

  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  applyActiveToolToUI();
  applySnapTogglesToUI();
  applyEraserLevelToUI();
  applyStrokeStyleToUI();
  applyTextControlsToUI();
  applyLassoControlsToUI();
  _syncPageCursorsForActiveTool();
}

function _applyMenuToDOM() {
  const displayMenu = _previewMainMenu || _mainMenu;
  const panels = {
    writing:   document.getElementById('secondaryPanel-writing'),
    text:      document.getElementById('secondaryPanel-text'),
    selection: document.getElementById('secondaryPanel-selection')
  };
  for (const [name, el] of Object.entries(panels)) {
    if (!el) continue;
    el.classList.toggle('hidden', name !== displayMenu);
  }
  document.body.classList.toggle('secondary-toolbar-collapsed', _secondaryCollapsed);
  emit('toolbar:menu-changed', {
    menu: displayMenu,
    collapsed: !_previewMainMenu && (_secondaryCollapsed || _dockAutoHide.isHidden())
  });
}

// ============================================================
// TOOL
// ============================================================

export function setTool(toolName, opts = {}) {
  const keepMenus = opts?.keepMenus || null;
  if (state.activeTool === 'text' && toolName !== 'text') {
    clearTextBoxSelection();
  }
  if (keepMenus !== 'toolConfigPopover') {
    if (opts?.suppressToolHover) {
      _toolHoverPreview.suppressUntilLeave(toolName);
    } else {
      _toolHoverPreview.resetIdle();
    }
    _previewToolConfigFor = null;
  }
  _quickPopoverHoverPreview.dismissNow();
  _previewMainMenu = null;
  _syncHoverPreviewBodyClasses();

  closeAllEditorMenus({ keep: keepMenus });
  updateToolbarSettings({ activeTool: toolName });
  clearSelection({ dismissPinnedPaste: toolName !== 'lasso' });

  let nextMenu = _mainMenu;
  if (WRITING_TOOLS.includes(toolName) || toolName === 'eraser') {
    if (WRITING_TOOLS.includes(toolName)) {
      _lastWritingTool = toolName;
    }
    nextMenu = 'writing';
  } else if (toolName === 'text') {
    nextMenu = 'text';
  } else if (toolName === 'lasso') {
    nextMenu = 'selection';
  }

  const hasActiveModeHover = _modeHoverRestoreState !== null;
  if (keepMenus === 'toolConfigPopover' && hasActiveModeHover) {
    _modeHoverPreview.markCommitted(nextMenu, { pin: false });
  } else if (hasActiveModeHover && _modeHoverPreview.isCommitted()) {
    _modeHoverPreview.markCommitted(nextMenu, { pin: _modeHoverPreview.isPinned() });
  } else {
    _modeHoverRestoreState = null;
    _modeHoverPreview.resetIdle({ keepSuppressed: true });
  }

  if (keepMenus === 'toolConfigPopover' || hasActiveModeHover) {
    _secondaryCollapsed = false;
  } else if (nextMenu !== _mainMenu && !_shouldDefaultCollapseAutoHide()) {
    _secondaryCollapsed = false;
  }
  _mainMenu = nextMenu;

  setDockDrawingHidden(false, { immediate: true });
  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  applyActiveToolToUI();
  applyEraserLevelToUI();
  applyStrokeStyleToUI();
  applyTextControlsToUI();
  applyLassoControlsToUI();
  _syncPageCursorsForActiveTool();

  document.dispatchEvent(new CustomEvent('inknote:tool-changed', { detail: { tool: toolName } }));
}

function _syncToolColorDots() {
  const settings = getToolbarSettings();
  WRITING_TOOLS.forEach(name => {
    const btn = document.getElementById(`btnTool-${name}`);
    if (!btn) return;
    const hex = normalizeHexColor(settings.tools?.[name]?.color, '#000000');
    btn.style.setProperty('--tool-ink-color', hex);
  });
}

function _syncToolConfigPopoverControls(toolName) {
  if (!WRITING_TOOLS.includes(toolName)) return;
  const settings = getToolbarSettings();
  const conf = settings.tools?.[toolName] || getActiveToolConfig();

  const widthSlider = document.getElementById('strokeWidthSlider');
  const widthLabel  = document.getElementById('strokeWidthValue');
  if (widthSlider) widthSlider.value = conf.width;
  if (widthLabel)  widthLabel.innerText = conf.width;

  const opacityVal = conf.opacity != null ? conf.opacity : 1.0;
  const opacityPct = Math.round(opacityVal * 100);
  const toolOpacitySlider = document.getElementById('toolOpacitySlider');
  const opacityEl = document.getElementById('opacityValue');
  if (toolOpacitySlider) toolOpacitySlider.value = String(opacityPct);
  if (opacityEl) opacityEl.innerText = `${opacityPct}%`;

  const stabilizationVal = typeof conf.stabilization === 'number'
    ? conf.stabilization
    : (settings.stabilization ?? 30);
  const stabilizationSlider = document.getElementById('stabilizationSlider');
  const stabilizationLabel  = document.getElementById('stabilizationValue');
  if (stabilizationSlider) stabilizationSlider.value = String(stabilizationVal);
  if (stabilizationLabel)  stabilizationLabel.innerText = String(stabilizationVal);

  const lazyVal = typeof conf.lazyString === 'boolean' ? conf.lazyString : !!settings.lazyString;
  const lazyToggle = document.getElementById('lazyStringToggle');
  if (lazyToggle) lazyToggle.checked = !!lazyVal;

  const pressureSmoothingVal = typeof conf.pressureSmoothing === 'number'
    ? conf.pressureSmoothing
    : (settings.pressureSmoothing ?? 0);
  const pressureSmoothingSlider = document.getElementById('pressureSmoothingSlider');
  const pressureSmoothingLabel  = document.getElementById('pressureSmoothingValue');
  if (pressureSmoothingSlider) pressureSmoothingSlider.value = String(pressureSmoothingVal);
  if (pressureSmoothingLabel)  pressureSmoothingLabel.innerText = String(pressureSmoothingVal);

  const smoothingVal = typeof conf.smoothing === 'number'
    ? conf.smoothing
    : (settings.smoothing ?? 50);
  const smoothingSlider = document.getElementById('smoothingSlider');
  const smoothingLabel  = document.getElementById('smoothingValue');
  if (smoothingSlider) smoothingSlider.value = String(smoothingVal);
  if (smoothingLabel)  smoothingLabel.innerText = String(smoothingVal);

  const smoothingAlgo = normalizeSmoothingAlgorithm(conf.smoothingAlgorithm ?? settings.smoothingAlgorithm);
  const smoothingAlgoSelect = document.getElementById('smoothingAlgoSelect');
  if (smoothingAlgoSelect) smoothingAlgoSelect.value = smoothingAlgo;

  applyStrokeStyleToUI(toolName);
  applyAdaptivePressureToUI();
}

export function applyActiveToolToUI() {
  if (WRITING_TOOLS.includes(state.activeTool)) {
    _lastWritingTool = state.activeTool;
  }
  document.querySelectorAll('.tool-btn').forEach(btn => {
    btn.classList.remove('active', 'bg-white', 'dark:bg-slate-700', 'text-indigo-600', 'dark:text-indigo-300', 'shadow-sm');
  });
  const activeBtn = document.getElementById(`btnTool-${state.activeTool}`);
  if (activeBtn) {
    activeBtn.classList.add('active');
  }

  _syncToolColorDots();
  _syncWritingColorPaletteUI();

  if (state.activeTool === 'eraser' || state.activeTool === 'lasso' || state.activeTool === 'text') {
    if (_toolConfigOpenFor && WRITING_TOOLS.includes(_toolConfigOpenFor)) {
      _syncToolConfigPopoverControls(_toolConfigOpenFor);
    }
    return;
  }

  const conf = getActiveToolConfig();
  const opacityVal = conf.opacity != null ? conf.opacity : 1.0;
  const opacityPct = Math.round(opacityVal * 100);
  const popOpacitySlider = document.getElementById('popoverOpacitySlider');
  const popOpacityEl = document.getElementById('popoverOpacityValue');
  if (popOpacitySlider) popOpacitySlider.value = String(opacityPct);
  if (popOpacityEl) popOpacityEl.innerText = `${opacityPct}%`;

  const popoverTool = (_toolConfigOpenFor && WRITING_TOOLS.includes(_toolConfigOpenFor))
    ? _toolConfigOpenFor
    : state.activeTool;
  _syncToolConfigPopoverControls(popoverTool);
}

// ============================================================
// STILE TRATTO (solid/dashed/dotted/dash-dot)
// ============================================================

function _getToolForConfigUpdate() {
  return resolveConfigPopoverTargetTool({
    openForTool: _toolConfigOpenFor,
    activeTool: getActiveTool(),
    writingTools: WRITING_TOOLS
  });
}

function _activateToolFromConfigPopover() {
  const nextTool = resolveToolToActivateOnPopoverEdit({
    openForTool: _toolConfigOpenFor,
    activeTool: getActiveTool(),
    stationeryTools: STATIONERY_TOOLS
  });
  if (nextTool) {
    setTool(nextTool, { keepMenus: 'toolConfigPopover' });
  }
}

export function updateStrokeStyle(style) {
  if (!STROKE_STYLES.includes(style)) return;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools[toolName];
  if (!tool) return;
  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, style } }
  });
  _activateToolFromConfigPopover();
  applyStrokeStyleToUI(toolName);
}

export function applyStrokeStyleToUI(targetTool = null) {
  const toolName = targetTool || (
    _toolConfigOpenFor && WRITING_TOOLS.includes(_toolConfigOpenFor)
      ? _toolConfigOpenFor
      : state.activeTool
  );
  const row = document.getElementById('strokeStyleRow');
  const isStyleCapable = STYLE_CAPABLE_TOOLS.includes(toolName);

  // Highlighter, eraser, lasso: niente stile tratto
  if (row) row.style.display = isStyleCapable ? '' : 'none';
  if (!isStyleCapable) return;

  const settings = getToolbarSettings();
  const conf = settings.tools?.[toolName] || getActiveToolConfig();
  const style = conf.style || 'solid';
  document.querySelectorAll('.stroke-style-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.style === style);
  });
}

// ============================================================
// COLORS
// ============================================================

function _getWritingToolForPalette() {
  if (WRITING_TOOLS.includes(state.activeTool)) return state.activeTool;
  return WRITING_TOOLS.includes(_lastWritingTool) ? _lastWritingTool : 'marker';
}

function _getWritingToolConfigForPalette() {
  const settings = getToolbarSettings();
  const toolName = _getWritingToolForPalette();
  return settings.tools?.[toolName] || getActiveToolConfig();
}

function _syncWritingColorPaletteUI() {
  const isEraser = state.activeTool === 'eraser';
  const palette = document.getElementById('colorPalette');
  if (palette) {
    palette.classList.toggle('is-eraser-inert', isEraser);
    palette.setAttribute('aria-disabled', isEraser ? 'true' : 'false');
  }

  const conf = _getWritingToolConfigForPalette();
  const activeHex = normalizeHexColor(conf.color, '#000000');

  let matchedPresetOrRecent = false;
  document.querySelectorAll('#colorPalette .color-swatch').forEach(el => {
    const match = !isEraser && colorsEqual(el.dataset.color, activeHex);
    el.classList.toggle('ring-2', match);
    el.classList.toggle('ring-indigo-600', match);
    el.classList.toggle('ring-offset-1', match);
    el.classList.toggle('ring-offset-white', match);
    el.classList.toggle('dark:ring-offset-slate-900', match);
    if (match) matchedPresetOrRecent = true;
  });

  document.querySelectorAll('#recentColorsContainer .recent-color-swatch').forEach(el => {
    const match = !isEraser && colorsEqual(el.dataset.color, activeHex);
    el.classList.toggle('ring-2', match);
    el.classList.toggle('ring-indigo-600', match);
    el.classList.toggle('ring-offset-1', match);
    el.classList.toggle('ring-offset-white', match);
    el.classList.toggle('dark:ring-offset-slate-900', match);
    if (match) matchedPresetOrRecent = true;
  });

  const trigger = document.getElementById('customColorPicker');
  const inner = document.getElementById('customColorPickerInner');
  if (inner) {
    inner.style.backgroundColor = activeHex;
  }
  if (trigger) {
    trigger.style.setProperty('--custom-color-value', activeHex);
    const highlightCustom = !isEraser && !matchedPresetOrRecent;
    trigger.classList.toggle('ring-2', highlightCustom);
    trigger.classList.toggle('ring-indigo-600', highlightCustom);
    trigger.classList.toggle('ring-offset-1', highlightCustom);
    trigger.classList.toggle('ring-offset-white', highlightCustom);
    trigger.classList.toggle('dark:ring-offset-slate-900', highlightCustom);
    trigger.disabled = isEraser;
  }
}

export function saveRecentColor(colorHex, toolName = null) {
  const current = getToolbarSettings();
  const tool = toolName || _getWritingToolForPalette();
  const nextRecent = pushRecentColor(current.recentColors, colorHex, {
    max: RECENT_COLORS_MAX,
    toolName: tool
  });
  const prevRecent = Array.isArray(current.recentColors) ? current.recentColors : [];
  const same =
    nextRecent.length === prevRecent.length &&
    nextRecent.every((c, idx) => colorsEqual(c, prevRecent[idx]));
  if (same) return;

  updateToolbarSettings({ recentColors: nextRecent });
  renderRecentColors();
}

export function renderRecentColors() {
  const recent = getToolbarSettings().recentColors || [];

  const container = document.getElementById('recentColorsContainer');
  if (container) {
    if (recent.length === 0) {
      container.classList.add('hidden');
      container.classList.remove('flex');
      container.innerHTML = '';
    } else {
      container.classList.remove('hidden');
      container.classList.add('flex');
      container.innerHTML = '';
      const sep = document.createElement('div');
      sep.className = 'w-px h-4 bg-slate-300 dark:bg-slate-600 mx-0.5 shrink-0';
      container.appendChild(sep);
      recent.forEach(color => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.color = color;
        btn.className = 'recent-color-swatch ui-dock-swatch rounded-full border-2 border-white dark:border-slate-800 cursor-pointer transition hover:scale-110 shrink-0';
        btn.style.backgroundColor = color;
        btn.title = color.toUpperCase();
        btn.setAttribute('aria-label', `Colore recente ${color.toUpperCase()}`);
        btn.addEventListener('click', () => {
          if (state.activeTool === 'eraser') return;
          _colorPopover.clearPendingRecent();
          selectColor(color, btn, { commitRecent: false });
        });
        container.appendChild(btn);
      });
    }
  }

  _colorPopover.renderRecentSwatches(recent);
  _syncWritingColorPaletteUI();
}

export function selectColor(colorHex, _element = null, opts = {}) {
  const norm = normalizeHexColor(colorHex);
  if (!norm) return;

  if (state.activeTool === 'eraser' || state.activeTool === 'lasso' || state.activeTool === 'text') {
    setTool(_getWritingToolForPalette());
  }
  const current = getToolbarSettings();
  const toolName = getActiveTool();
  const tool = current.tools[toolName];
  if (!tool) return;

  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, color: norm } }
  });

  _syncToolColorDots();

  if (opts.commitRecent === true) {
    saveRecentColor(norm, toolName);
  } else {
    _syncWritingColorPaletteUI();
  }

  if (opts.syncHsv !== false) {
    _colorPopover.syncFromExternalHex(norm);
  } else {
    _colorPopover.refreshPreview();
    _colorPopover.syncSwatchHighlights(norm);
  }
}

export function updateStrokeWidth(val) {
  const width = parseInt(val, 10);
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools[toolName];
  if (!tool) return;
  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, width } }
  });
  _activateToolFromConfigPopover();
  const label = document.getElementById('strokeWidthValue');
  if (label) label.innerText = width;
}

export function updateOpacity(val) {
  const raw = parseInt(val, 10);
  const opacity = Math.max(0.1, Math.min(1.0, raw / 100));
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools[toolName];
  if (!tool) return;
  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, opacity } }
  });
  _activateToolFromConfigPopover();
  _colorPopover.refreshPreview();
  const pct = Math.round(opacity * 100);
  const opacityEl = document.getElementById('opacityValue');
  const toolOpacitySlider = document.getElementById('toolOpacitySlider');
  const popOpacityEl = document.getElementById('popoverOpacityValue');
  const popOpacitySlider = document.getElementById('popoverOpacitySlider');
  if (opacityEl) opacityEl.innerText = `${pct}%`;
  if (toolOpacitySlider) toolOpacitySlider.value = String(pct);
  if (popOpacityEl) popOpacityEl.innerText = `${pct}%`;
  if (popOpacitySlider) popOpacitySlider.value = String(pct);
}

// ============================================================
// SNAP TOGGLES
// ============================================================

export function toggleSnapLines() {
  const next = !getToolbarSettings().snapLines;
  updateToolbarSettings({ snapLines: next });
  applySnapTogglesToUI();
}

export function toggleSnapCircles() {
  const next = !getToolbarSettings().snapCircles;
  updateToolbarSettings({ snapCircles: next });
  applySnapTogglesToUI();
}

export function toggleSnapRectangles() {
  const next = !getToolbarSettings().snapRectangles;
  updateToolbarSettings({ snapRectangles: next });
  applySnapTogglesToUI();
}

export function toggleSnapTriangles() {
  const next = !getToolbarSettings().snapTriangles;
  updateToolbarSettings({ snapTriangles: next });
  applySnapTogglesToUI();
}

export function toggleSnapArrows() {
  const next = !getToolbarSettings().snapArrows;
  updateToolbarSettings({ snapArrows: next });
  applySnapTogglesToUI();
}

export function toggleSnapMathSymbols() {
  const next = !getToolbarSettings().snapMathSymbols;
  updateToolbarSettings({ snapMathSymbols: next });
  applySnapTogglesToUI();
}

export function toggleSnapGreekLetters() {
  const next = !getToolbarSettings().snapGreekLetters;
  updateToolbarSettings({ snapGreekLetters: next });
  applySnapTogglesToUI();
}

export function toggleSnapShapes() {
  const s = getToolbarSettings();
  const next = !(
    s.snapCircles ||
    s.snapRectangles ||
    s.snapTriangles ||
    s.snapArrows ||
    s.snapMathSymbols ||
    s.snapGreekLetters
  );
  updateToolbarSettings({
    snapShapes: next,
    snapCircles: next,
    snapRectangles: next,
    snapTriangles: next,
    snapArrows: next,
    snapMathSymbols: next,
    snapGreekLetters: next
  });
  applySnapTogglesToUI();
}

export function setLineAngleOrigin(origin) {
  const next = origin === 'y' ? 'y' : 'x';
  if (getToolbarSettings().lineAngleOrigin === next) return;
  updateToolbarSettings({ lineAngleOrigin: next });
  applySnapTogglesToUI();
}

export function applySnapTogglesToUI() {
  const s = getToolbarSettings();
  const linesEl = document.getElementById('snapLinesToggle');
  const circlesEl = document.getElementById('snapCirclesToggle');
  const rectsEl = document.getElementById('snapRectanglesToggle');
  const trianglesEl = document.getElementById('snapTrianglesToggle');
  const arrowsEl = document.getElementById('snapArrowsToggle');
  const mathEl = document.getElementById('snapMathSymbolsToggle');
  const greekEl = document.getElementById('snapGreekLettersToggle');
  if (linesEl)     linesEl.checked     = s.snapLines !== false;
  if (circlesEl)   circlesEl.checked   = s.snapCircles !== false;
  if (rectsEl)     rectsEl.checked     = s.snapRectangles !== false;
  if (trianglesEl) trianglesEl.checked = s.snapTriangles !== false;
  if (arrowsEl)    arrowsEl.checked    = s.snapArrows !== false;
  if (mathEl)      mathEl.checked      = s.snapMathSymbols !== false;
  if (greekEl)     greekEl.checked     = s.snapGreekLetters !== false;

  const angleOrigin = s.lineAngleOrigin === 'y' ? 'y' : 'x';
  document.querySelectorAll('.line-angle-origin-btn').forEach(btn => {
    const isActive = btn.dataset.angleOrigin === angleOrigin;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });
}

// ============================================================
// STABILIZATION & SMOOTHING (indipendenti per strumento di scrittura)
// ============================================================

export function updateStabilization(val) {
  const parsed = parseInt(val, 10);
  const intVal = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 30;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      stabilization: intVal,
      tools: { ...current.tools, [toolName]: { ...tool, stabilization: intVal } }
    });
  } else {
    updateToolbarSettings({ stabilization: intVal });
  }
  _activateToolFromConfigPopover();
  const label = document.getElementById('stabilizationValue');
  if (label) label.innerText = intVal;
}

export function updateLazyString(enabled) {
  const nextLazy = !!enabled;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      lazyString: nextLazy,
      tools: { ...current.tools, [toolName]: { ...tool, lazyString: nextLazy } }
    });
  } else {
    updateToolbarSettings({ lazyString: nextLazy });
  }
  _activateToolFromConfigPopover();
  const toggle = document.getElementById('lazyStringToggle');
  if (toggle) toggle.checked = nextLazy;
}

export function updatePressureSmoothing(val) {
  const parsed = parseInt(val, 10);
  const intVal = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      pressureSmoothing: intVal,
      tools: { ...current.tools, [toolName]: { ...tool, pressureSmoothing: intVal } }
    });
  } else {
    updateToolbarSettings({ pressureSmoothing: intVal });
  }
  _activateToolFromConfigPopover();
  const label = document.getElementById('pressureSmoothingValue');
  if (label) label.innerText = intVal;
}

export function updateSmoothing(val) {
  const parsed = parseInt(val, 10);
  const intVal = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 50;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      smoothing: intVal,
      tools: { ...current.tools, [toolName]: { ...tool, smoothing: intVal } }
    });
  } else {
    updateToolbarSettings({ smoothing: intVal });
  }
  _activateToolFromConfigPopover();
  const label = document.getElementById('smoothingValue');
  if (label) label.innerText = intVal;
}

export function updateSmoothingAlgorithm(algo) {
  const nextAlgo = normalizeSmoothingAlgorithm(algo);
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      smoothingAlgorithm: nextAlgo,
      tools: { ...current.tools, [toolName]: { ...tool, smoothingAlgorithm: nextAlgo } }
    });
  } else {
    updateToolbarSettings({ smoothingAlgorithm: nextAlgo });
  }
  _activateToolFromConfigPopover();
  const select = document.getElementById('smoothingAlgoSelect');
  if (select) select.value = nextAlgo;
}

export function applyAdaptivePressureToUI() {
  const el = document.getElementById('adaptivePressureToggle');
  if (!el) return;
  el.checked = getSettings().adaptivePressure !== false;
}

export function updateAdaptivePressure(enabled) {
  updateSettings({ adaptivePressure: !!enabled }, { persist: true });
  applyAdaptivePressureToUI();
}

// ============================================================
// ERASER
// ============================================================

export function applyEraserLevelToUI() {
  const lvl = state.eraserSize || 3;
  document.querySelectorAll('.eraser-level-btn').forEach(btn => {
    const isActive = parseInt(btn.dataset.eraserLevel) === lvl;
    btn.classList.toggle('active', isActive);
  });
  const modeEl = document.getElementById('eraserModeSelect');
  if (modeEl) modeEl.value = getToolbarSettings().eraserMode || 'stroke';
}

export function selectEraserLevel(level) {
  const n = Math.max(1, Math.min(5, level));
  updateToolbarSettings({ eraserSize: n });
  _activateToolFromConfigPopover();
  applyEraserLevelToUI();
}

export function updateEraserMode(mode) {
  const next = mode === 'point' ? 'point' : 'stroke';
  updateToolbarSettings({ eraserMode: next });
  _activateToolFromConfigPopover();
  applyEraserLevelToUI();
}

// ============================================================
// POPOVER CONFIGURAZIONE STRUMENTO (#toolConfigPopover)
// ============================================================

function _positionAnchoredPopover(popover, trigger, fallbackWidth, fallbackHeight) {
  if (!popover || !trigger) return;
  const r = trigger.getBoundingClientRect();
  if (!r || (r.width === 0 && r.height === 0)) return;
  const pos = computeFloatingMenuPosition({
    triggerRect: r,
    menuWidth: popover.offsetWidth || fallbackWidth,
    menuHeight: popover.offsetHeight || fallbackHeight,
    viewportRect: getVisualViewportRect(),
    align: 'center',
    gap: 8,
    margin: 8
  });
  popover.style.left = `${pos.left}px`;
  popover.style.top = `${pos.top}px`;
}

function _setupToolConfigPopover() {
  const popover = document.getElementById('toolConfigPopover');
  if (!popover) return;

  document.getElementById('closeToolConfigBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      hideToolConfigPopover();
    });

  const bindHoverSafeSelect = (selectEl) => {
    if (!selectEl) return;
    const markSelectOpen = () => {
      _toolPopoverSelectOpen = true;
    };
    const markSelectClosed = () => {
      if (!_toolPopoverSelectOpen) return;
      _toolPopoverSelectOpen = false;
      _toolHoverPreview.scheduleCloseCheck();
    };
    selectEl.addEventListener('pointerdown', markSelectOpen);
    selectEl.addEventListener('mousedown', markSelectOpen);
    selectEl.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'F4') {
        markSelectOpen();
      } else if (e.key === 'Escape') {
        markSelectClosed();
      }
    });
    selectEl.addEventListener('change', markSelectClosed);
    selectEl.addEventListener('blur', markSelectClosed);
  };
  bindHoverSafeSelect(document.getElementById('eraserModeSelect'));
  bindHoverSafeSelect(document.getElementById('smoothingAlgoSelect'));

  document.addEventListener('pointerdown', (e) => {
    if (!isToolConfigPopoverOpen()) return;
    if (popover.contains(e.target)) return;
    const activeTrigger = _toolConfigOpenFor
      ? document.getElementById(`btnTool-${_toolConfigOpenFor}`)
      : null;
    if (activeTrigger?.contains(e.target)) return;
    hideToolConfigPopover();
  });
}

export function isToolConfigPopoverOpen() {
  const popover = document.getElementById('toolConfigPopover');
  return Boolean(popover && !popover.classList.contains('hidden'));
}

export function showToolConfigPopover(toolName, triggerEl = null, { preview = false } = {}) {
  const popover = document.getElementById('toolConfigPopover');
  const trigger = triggerEl || document.getElementById(`btnTool-${toolName}`);
  if (!popover || !trigger || !STATIONERY_TOOLS.includes(toolName)) return;

  closeAllEditorMenus({ keep: 'toolConfigPopover' });
  _toolConfigOpenFor = toolName;
  if (!preview) {
    _previewToolConfigFor = null;
    _syncHoverPreviewBodyClasses();
    _toolHoverPreview.markCommitted(toolName, { inTrigger: true, pin: _shouldPinOnClick() });
  }

  const titleEl = document.getElementById('toolConfigTitle');
  if (titleEl) titleEl.textContent = TOOL_LABELS[toolName] || 'Strumento';

  const isEraser = toolName === 'eraser';
  document.getElementById('toolConfigStrokeSection')?.classList.toggle('hidden', isEraser);
  document.getElementById('toolConfigEraserSection')?.classList.toggle('hidden', !isEraser);

  if (isEraser) {
    applyEraserLevelToUI();
  } else {
    _syncToolConfigPopoverControls(toolName);
  }

  popover.classList.remove('hidden');
  document.querySelectorAll('.tool-btn--stationery').forEach(btn => {
    btn.setAttribute('aria-expanded', btn.dataset.tool === toolName ? 'true' : 'false');
  });
  _syncToolButtonsPreviewUI();

  _positionAnchoredPopover(popover, trigger, 248, isEraser ? 210 : 356);
}

export function hideToolConfigPopover() {
  const popover = document.getElementById('toolConfigPopover');
  if (popover) popover.classList.add('hidden');
  _toolPopoverPointerDown = false;
  _toolPopoverSelectOpen = false;
  _toolConfigOpenFor = null;
  _previewToolConfigFor = null;
  _toolHoverPreview.resetIdle({ keepSuppressed: true });
  _syncHoverPreviewBodyClasses();
  document.querySelectorAll('.tool-btn--stationery').forEach(btn => {
    btn.setAttribute('aria-expanded', 'false');
  });
  _syncToolButtonsPreviewUI();
  _modeHoverPreview.scheduleCloseCheck();
}

export function toggleToolConfigPopover(toolName, triggerEl = null) {
  if (isToolConfigPopoverOpen() && _toolConfigOpenFor === toolName) {
    hideToolConfigPopover();
  } else {
    showToolConfigPopover(toolName, triggerEl);
  }
}

function _repositionToolConfigPopover() {
  if (!isToolConfigPopoverOpen() || !_toolConfigOpenFor) return;
  const popover = document.getElementById('toolConfigPopover');
  const trigger = document.getElementById(`btnTool-${_toolConfigOpenFor}`);
  _positionAnchoredPopover(popover, trigger, 248, _toolConfigOpenFor === 'eraser' ? 210 : 356);
}

// ============================================================
// POPOVER FORME (#shapesPopover) — dropdown rapido da "Forme"
// ============================================================

function _setupShapesPopover() {
  const popover = document.getElementById('shapesPopover');
  if (!popover) return;

  document.getElementById('closeShapesPopoverBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      hideShapesPopover();
    });

  document.addEventListener('pointerdown', (e) => {
    if (!isShapesPopoverOpen()) return;
    if (popover.contains(e.target)) return;
    const trigger = document.getElementById('menuBtn-shapes');
    if (trigger?.contains(e.target)) return;
    hideShapesPopover();
  });
}

export function isShapesPopoverOpen() {
  const popover = document.getElementById('shapesPopover');
  return Boolean(popover && !popover.classList.contains('hidden'));
}

export function showShapesPopover({ preview = false } = {}) {
  const popover = document.getElementById('shapesPopover');
  const trigger = document.getElementById('menuBtn-shapes');
  if (!popover || !trigger) return;

  closeAllEditorMenus({ keep: 'shapesPopover' });
  if (!preview) {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    _quickPopoverHoverPreview.markCommitted('shapes', { inTrigger: true, pin: _shouldPinOnClick() });
  }
  applySnapTogglesToUI();
  popover.classList.remove('hidden');
  _syncMainMenuButtonsUI();
  _positionAnchoredPopover(popover, trigger, 276, 235);
}

export function hideShapesPopover() {
  const popover = document.getElementById('shapesPopover');
  if (popover) popover.classList.add('hidden');
  if (_quickPopoverHoverPreview.getActiveKey() === 'shapes') {
    _quickPopoverPointerDown = false;
  }
  if (_previewQuickPopover === 'shapes') {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
  }
  if (_quickPopoverHoverPreview.getActiveKey() === 'shapes') {
    _quickPopoverHoverPreview.resetIdle({ keepSuppressed: true });
  }
  _syncMainMenuButtonsUI();
  _modeHoverPreview.scheduleCloseCheck();
}

export function toggleShapesPopover() {
  if (isShapesPopoverOpen()) {
    if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'shapes') {
      _quickPopoverHoverPreview.markCommitted('shapes', { inTrigger: true, pin: _shouldPinOnClick() });
      _previewQuickPopover = null;
      _syncHoverPreviewBodyClasses();
      setDockDrawingHidden(false, { immediate: true });
      _syncMainMenuButtonsUI();
      return;
    }
    _quickPopoverHoverPreview.suppressUntilLeave('shapes');
    hideShapesPopover();
  } else {
    showShapesPopover();
  }
}

function _repositionShapesPopover() {
  if (!isShapesPopoverOpen()) return;
  const popover = document.getElementById('shapesPopover');
  const trigger = document.getElementById('menuBtn-shapes');
  _positionAnchoredPopover(popover, trigger, 276, 235);
}

// ============================================================
// PAGE POPOVER (Foglio) — dropdown rapido ancorato a "Foglio"
// ============================================================

function _setupPagePopover() {
  const popover = document.getElementById('pagePopover');
  if (!popover) return;

  document.getElementById('closePagePopoverBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      hidePagePopover();
    });

  document.querySelectorAll('.page-pattern-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      changeBackgroundPattern(btn.dataset.pattern);
      _setActivePatternButton(btn.dataset.pattern);
      hidePagePopover();
    });
  });

  const paperColorInput = document.getElementById('pagePaperColorInput');
  paperColorInput?.addEventListener('input', (e) => updatePaperColor(e.target.value));
  paperColorInput?.addEventListener('blur', () => _quickPopoverHoverPreview.scheduleCloseCheck());

  const patternColorInput = document.getElementById('pagePatternColorInput');
  patternColorInput?.addEventListener('input', (e) => updatePatternColor(e.target.value));
  patternColorInput?.addEventListener('blur', () => _quickPopoverHoverPreview.scheduleCloseCheck());

  document.getElementById('pageColorsResetBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      resetPageColors();
    });

  const showMarginsInput = document.getElementById('pageShowMarginsInput');
  showMarginsInput?.addEventListener('change', (e) => {
    e.stopPropagation();
    updateShowMargins(!!e.target.checked);
  });

  document.addEventListener('pointerdown', (e) => {
    if (!isPagePopoverOpen()) return;
    if (popover.contains(e.target)) return;
    const trigger = document.getElementById('menuBtn-page');
    if (trigger?.contains(e.target)) return;
    hidePagePopover();
  });
}

export function isPagePopoverOpen() {
  const popover = document.getElementById('pagePopover');
  return Boolean(popover && !popover.classList.contains('hidden'));
}

export function updatePaperColor(hex) {
  const color = (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex)) ? hex.toLowerCase() : null;
  if ((state.paperColor || null) === color) return;
  updateToolbarSettings({ paperColor: color });
  _redrawAllPagesThrottled();
  pushHistory();
  scheduleSave({ markDirty: false });
}

export function updatePatternColor(hex) {
  const color = (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex)) ? hex.toLowerCase() : null;
  if ((state.patternColor || null) === color) return;
  updateToolbarSettings({ patternColor: color });
  _redrawAllPagesThrottled();
  pushHistory();
  scheduleSave({ markDirty: false });
}

export function resetPageColors() {
  const hadCustom = state.paperColor !== null || state.patternColor !== null;
  updateToolbarSettings({ paperColor: null, patternColor: null });
  applyPageColorsToUI();
  _redrawAllPagesThrottled();
  if (hadCustom) {
    pushHistory();
    scheduleSave({ markDirty: false });
  }
}

export function updateShowMargins(visible) {
  const next = !!visible;
  if ((state.showMargins !== false) === next) return;
  updateToolbarSettings({ showMargins: next });
  applyPageMarginsToUI();
  _redrawAllPagesThrottled();
  pushHistory();
  scheduleSave({ markDirty: false });
}

export function applyPageMarginsToUI() {
  const marginsInput = document.getElementById('pageShowMarginsInput');
  if (marginsInput) {
    marginsInput.checked = state.showMargins !== false;
  }
}

export function applyPageColorsToUI() {
  const paperInput   = document.getElementById('pagePaperColorInput');
  const patternInput = document.getElementById('pagePatternColorInput');
  if (!paperInput || !patternInput) return;

  const defaults = getDefaultPaperColors(!!state.isDarkMode);
  paperInput.value   = state.paperColor   || defaults.paper;
  patternInput.value = state.patternColor || defaults.line;
}

let _redrawRaf = null;
function _redrawAllPagesThrottled() {
  if (_redrawRaf !== null) return;
  _redrawRaf = requestAnimationFrame(() => {
    _redrawRaf = null;
    state.pages.forEach(p => {
      if (p.canvas) redrawPageCanvas(p);
    });
  });
}

export function showPagePopover({ preview = false } = {}) {
  const popover = document.getElementById('pagePopover');
  const trigger = document.getElementById('menuBtn-page');
  if (!popover || !trigger) return;
  closeAllEditorMenus({ keep: 'pagePopover' });
  if (!preview) {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    _quickPopoverHoverPreview.markCommitted('page', { inTrigger: true, pin: _shouldPinOnClick() });
  }
  _setActivePatternButton(state.bgPattern);
  applyPageColorsToUI();
  applyPageMarginsToUI();
  popover.classList.remove('hidden');
  _syncMainMenuButtonsUI();
  _positionAnchoredPopover(popover, trigger, 260, 315);
}

export function hidePagePopover() {
  const popover = document.getElementById('pagePopover');
  if (popover) popover.classList.add('hidden');
  if (_quickPopoverHoverPreview.getActiveKey() === 'page') {
    _quickPopoverPointerDown = false;
  }
  if (_previewQuickPopover === 'page') {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
  }
  if (_quickPopoverHoverPreview.getActiveKey() === 'page') {
    _quickPopoverHoverPreview.resetIdle({ keepSuppressed: true });
  }
  _syncMainMenuButtonsUI();
  _modeHoverPreview.scheduleCloseCheck();
}

export function togglePagePopover() {
  if (isPagePopoverOpen()) {
    if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'page') {
      _quickPopoverHoverPreview.markCommitted('page', { inTrigger: true, pin: _shouldPinOnClick() });
      _previewQuickPopover = null;
      _syncHoverPreviewBodyClasses();
      setDockDrawingHidden(false, { immediate: true });
      _syncMainMenuButtonsUI();
      return;
    }
    _quickPopoverHoverPreview.suppressUntilLeave('page');
    hidePagePopover();
  } else {
    showPagePopover();
  }
}

function _repositionPagePopover() {
  if (!isPagePopoverOpen()) return;
  const popover = document.getElementById('pagePopover');
  const trigger = document.getElementById('menuBtn-page');
  _positionAnchoredPopover(popover, trigger, 260, 315);
}

function _setActivePatternButton(pattern) {
  document.querySelectorAll('.page-pattern-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.pattern === pattern);
  });
}

export function applyBgPatternToUI() {
  _setActivePatternButton(state.bgPattern);
}

// ============================================================
// MENU ⋯ (overflow) — delegato al componente globale <ink-menu>
// ============================================================

let _toolbarMenuCtrl = null;

export function syncSendMenuAuthState() {
  const btn = document.getElementById('sendNotebookFromMenu');
  if (!btn) return;
  const hint = document.getElementById('sendNotebookAuthHint');
  const loggedIn = !!authState.user;

  btn.classList.toggle('ui-menu-item--accent', loggedIn);
  btn.classList.toggle('ui-menu-item--auth-locked', !loggedIn);
  btn.title = loggedIn
    ? 'Invia questo quaderno a un amico'
    : 'Accedi con Google per attivare questa voce';
  if (hint) hint.classList.toggle('hidden', loggedIn);
}

function _setupMenuOverflow() {
  const btn = document.getElementById('toolbarMenuBtn');
  const panel = document.getElementById('toolbarMenuPanel');
  if (!btn || !panel) return;

  _toolbarMenuCtrl = createFloatingMenu({
    id: 'toolbarMenu',
    panel,
    trigger: btn,
    align: 'end',
    gap: 6,
    bindTriggerClick: true,
    onOpen: _renderOverflowMenu
  });
  syncSendMenuAuthState();
}

export function closeAllEditorMenus({ keep = null } = {}) {
  closeAllFloatingMenus({ exceptId: keep });
}

export function closeToolbarMenu() {
  _toolbarMenuCtrl?.close();
}

function _renderOverflowMenu() {
  syncSendMenuAuthState();

  const panel = document.getElementById('toolbarMenuPanel');
  if (!panel) return;

  panel.querySelector('#hiddenMenusSection')?.remove();

  const s = getSettings();
  const order  = s.mainMenuOrder  || MAIN_MENU_IDS;
  const hidden = s.mainMenuHidden || [];
  if (hidden.length === 0) return;

  const section = document.createElement('div');
  section.id = 'hiddenMenusSection';
  section.className = 'ui-menu-section';
  section.innerHTML = '<div class="ui-menu-section-title">Modalità nascoste</div>';

  const hiddenOrdered = order.filter(m => hidden.includes(m));
  hiddenOrdered.forEach(menu => {
    const meta = MENU_META[menu];
    if (!meta) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-menu-item';
    btn.setAttribute('role', 'menuitem');
    btn.dataset.menu = menu;
    btn.innerHTML = `${meta.svg}<span>Mostra ${meta.label}</span>`;
    btn.addEventListener('click', () => {
      _tryShowMenu(menu);
      _renderOverflowMenu();
      _toolbarMenuCtrl?.reposition();
      if (getSettings().mainMenuHidden.length === 0) closeToolbarMenu();
    });
    section.appendChild(btn);
  });

  panel.appendChild(section);
}

function _tryShowMenu(menu) {
  const s = getSettings();
  const hidden = new Set(s.mainMenuHidden || []);
  if (!hidden.has(menu)) return;
  hidden.delete(menu);
  updateSettings({ mainMenuHidden: [...hidden] }, { persist: true });
}

// ============================================================
// DOCK BUTTONS
// ============================================================

function _setupDockButtons() {
  STATIONERY_TOOLS.forEach(name => {
    const btn = document.getElementById(`btnTool-${name}`);
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.activeTool === name) {
        if (_toolHoverPreview.isPreviewing() && _toolHoverPreview.getActiveKey() === name) {
          _toolHoverPreview.markCommitted(name, { inTrigger: true, pin: _shouldPinOnClick() });
          _previewToolConfigFor = null;
          _syncHoverPreviewBodyClasses();
          setDockDrawingHidden(false, { immediate: true });
          _syncToolButtonsPreviewUI();
          return;
        }
        const wasOpenForTool = isToolConfigPopoverOpen() && _toolConfigOpenFor === name;
        toggleToolConfigPopover(name, btn);
        if (wasOpenForTool) {
          _toolHoverPreview.suppressUntilLeave(name);
        }
      } else {
        setTool(name, { suppressToolHover: true });
      }
    });
  });

  document.querySelectorAll('.eraser-level-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const lvl = parseInt(btn.dataset.eraserLevel);
      if (lvl >= 1 && lvl <= 5) selectEraserLevel(lvl);
    });
  });

  document.getElementById('snapLinesToggle')
    ?.addEventListener('change', toggleSnapLines);
  document.getElementById('snapCirclesToggle')
    ?.addEventListener('change', toggleSnapCircles);
  document.getElementById('snapRectanglesToggle')
    ?.addEventListener('change', toggleSnapRectangles);
  document.getElementById('snapTrianglesToggle')
    ?.addEventListener('change', toggleSnapTriangles);
  document.getElementById('snapArrowsToggle')
    ?.addEventListener('change', toggleSnapArrows);
  document.getElementById('snapMathSymbolsToggle')
    ?.addEventListener('change', toggleSnapMathSymbols);
  document.getElementById('snapGreekLettersToggle')
    ?.addEventListener('change', toggleSnapGreekLetters);
  document.querySelectorAll('.line-angle-origin-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setLineAngleOrigin(btn.dataset.angleOrigin);
    });
  });

  // Stile tratto
  document.querySelectorAll('.stroke-style-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      updateStrokeStyle(btn.dataset.style);
    });
  });

  _setupTextDockControls();
  _setupSelectionDockControls();
}

// ============================================================
// DOCK TESTO (#secondaryPanel-text)
// ============================================================

const TEXT_SIZE_PRESETS = [12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60];

function _setupTextDockControls() {
  const dock = document.getElementById('secondaryPanel-text');
  if (!dock) return;

  // Evita che i click sui pulsanti rubino il focus durante la digitazione
  dock.addEventListener('pointerdown', (e) => {
    const tag = e.target && e.target.tagName;
    if (tag !== 'SELECT' && tag !== 'OPTION' && tag !== 'INPUT') {
      e.preventDefault();
    }
  });

  document.getElementById('textFontSelect')?.addEventListener('change', (e) => {
    applyTextStylePatch({ fontFamily: e.target.value });
    refocusActiveTextEditorIfEditing();
  });

  document.getElementById('textSizeSelect')?.addEventListener('change', (e) => {
    const val = parseInt(e.target.value, 10);
    if (!Number.isNaN(val)) applyTextStylePatch({ fontSize: val });
    refocusActiveTextEditorIfEditing();
  });

  document.getElementById('textSizeDecBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle().fontSize || 18;
    const next = Math.max(10, cur - 2);
    applyTextStylePatch({ fontSize: next });
  });

  document.getElementById('textSizeIncBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle().fontSize || 18;
    const next = Math.min(72, cur + 2);
    applyTextStylePatch({ fontSize: next });
  });

  document.getElementById('textBoldBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle();
    applyTextStylePatch({ bold: !cur.bold });
  });

  document.getElementById('textItalicBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle();
    applyTextStylePatch({ italic: !cur.italic });
  });

  dock.querySelectorAll('.text-align-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      applyTextStylePatch({ align: btn.dataset.align });
    });
  });

  dock.querySelectorAll('.text-color-swatch').forEach(swatch => {
    swatch.addEventListener('click', () => {
      applyTextStylePatch({ color: swatch.dataset.color });
    });
  });

  document.getElementById('textCustomColorPicker')?.addEventListener('input', (e) => {
    applyTextStylePatch({ color: e.target.value });
  });

  document.getElementById('textEditBtn')?.addEventListener('click', () => {
    editSelectedTextBox();
  });

  document.getElementById('textDeleteBtn')?.addEventListener('click', () => {
    deleteSelectedTextBox();
  });

  applyTextControlsToUI();
}

export function applyTextControlsToUI() {
  const style = getActiveTextStyle();
  const fontSel = document.getElementById('textFontSelect');
  if (fontSel) fontSel.value = style.fontFamily || 'sans';

  const sizeSel = document.getElementById('textSizeSelect');
  if (sizeSel) {
    const sz = Math.round(style.fontSize || 18);
    if (!TEXT_SIZE_PRESETS.includes(sz)) {
      let customOpt = sizeSel.querySelector('option[data-custom="1"]');
      if (!customOpt) {
        customOpt = document.createElement('option');
        customOpt.dataset.custom = '1';
        sizeSel.appendChild(customOpt);
      }
      customOpt.value = String(sz);
      customOpt.textContent = String(sz);
    }
    sizeSel.value = String(sz);
  }

  document.getElementById('textBoldBtn')?.classList.toggle('active', !!style.bold);
  document.getElementById('textItalicBtn')?.classList.toggle('active', !!style.italic);

  document.querySelectorAll('.text-align-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.align === (style.align || 'left'));
  });

  const colorLower = (style.color || '#000000').toLowerCase();
  document.querySelectorAll('.text-color-swatch').forEach(el => {
    const match = (el.dataset.color || '').toLowerCase() === colorLower;
    el.classList.toggle('ring-2', match);
    el.classList.toggle('ring-indigo-600', match);
    el.classList.toggle('ring-offset-1', match);
    el.classList.toggle('ring-offset-white', match);
    el.classList.toggle('dark:ring-offset-slate-900', match);
    el.classList.remove('ring-indigo-500', 'scale-105');
  });

  const customColor = document.getElementById('textCustomColorPicker');
  if (customColor) customColor.value = style.color || '#000000';

  const activeBox = getActiveTextBox();
  const hasBox = !!(activeBox && activeBox.textBox);
  const editBtn = document.getElementById('textEditBtn');
  const delBtn = document.getElementById('textDeleteBtn');
  if (editBtn) editBtn.disabled = !hasBox || !!state.editingTextBoxId;
  if (delBtn) delBtn.disabled = !hasBox;
}

// ============================================================
// DOCK SELEZIONE (#secondaryPanel-selection)
// ============================================================

function _setupSelectionDockControls() {
  const dock = document.getElementById('secondaryPanel-selection');
  if (!dock) return;

  dock.querySelectorAll('.lasso-mode-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const mode = btn.dataset.lassoMode === 'rect' ? 'rect' : 'freehand';
      updateToolbarSettings({ lassoMode: mode });
      if (state.activeTool !== 'lasso') {
        setTool('lasso');
      } else {
        applyLassoControlsToUI();
      }
    });
  });

  document.getElementById('lassoFilterInk')?.addEventListener('change', (e) => {
    const nextInk = !!e.target.checked;
    if (!nextInk && state.lassoSelectText === false) {
      updateToolbarSettings({ lassoSelectInk: false, lassoSelectText: true });
    } else {
      updateToolbarSettings({ lassoSelectInk: nextInk });
    }
    applyLassoControlsToUI();
  });

  document.getElementById('lassoFilterText')?.addEventListener('change', (e) => {
    const nextText = !!e.target.checked;
    if (!nextText && state.lassoSelectInk === false) {
      updateToolbarSettings({ lassoSelectInk: true, lassoSelectText: false });
    } else {
      updateToolbarSettings({ lassoSelectText: nextText });
    }
    applyLassoControlsToUI();
  });

  document.getElementById('lassoCopyBtn')?.addEventListener('click', () => copySelection());
  document.getElementById('lassoCutBtn')?.addEventListener('click', () => cutSelection());
  document.getElementById('lassoPasteBtn')?.addEventListener('click', () => pasteSelection());
  document.getElementById('lassoDuplicateBtn')?.addEventListener('click', () => duplicateSelection());
  document.getElementById('lassoDeleteBtn')?.addEventListener('click', () => deleteSelection());

  applyLassoControlsToUI();
}

export function applyLassoControlsToUI() {
  const mode = state.lassoMode === 'rect' ? 'rect' : 'freehand';
  document.querySelectorAll('.lasso-mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.lassoMode === mode);
  });

  const inkEl = document.getElementById('lassoFilterInk');
  const textEl = document.getElementById('lassoFilterText');
  if (inkEl) inkEl.checked = state.lassoSelectInk !== false;
  if (textEl) textEl.checked = state.lassoSelectText !== false;

  const hasSel = hasLassoSelection();
  const hasClip = hasLassoClipboard();

  const copyBtn = document.getElementById('lassoCopyBtn');
  const cutBtn = document.getElementById('lassoCutBtn');
  const pasteBtn = document.getElementById('lassoPasteBtn');
  const dupBtn = document.getElementById('lassoDuplicateBtn');
  const delBtn = document.getElementById('lassoDeleteBtn');

  if (copyBtn) copyBtn.disabled = !hasSel;
  if (cutBtn) cutBtn.disabled = !hasSel;
  if (dupBtn) dupBtn.disabled = !hasSel;
  if (delBtn) delBtn.disabled = !hasSel;
  if (pasteBtn) pasteBtn.disabled = !hasClip;
}

// ============================================================
// COLOR PICKER POPOVER (delegato a color-popover.js)
// ============================================================

const _colorPopover = createColorPopoverController({
  getWritingToolForPalette: _getWritingToolForPalette,
  getWritingToolConfigForPalette: _getWritingToolConfigForPalette,
  getRecentColors: () => getToolbarSettings().recentColors || [],
  selectColor,
  updateOpacity,
  saveRecentColor,
  closeAllEditorMenus
});

export function showColorPickerPopover(triggerEl = null) {
  if (state.activeTool === 'eraser') return;
  _colorPopover.show(triggerEl);
}

export function repositionColorPickerPopover() {
  _colorPopover.reposition();
}

export function repositionEditorPopovers() {
  _colorPopover.reposition();
  _repositionToolConfigPopover();
  _repositionShapesPopover();
  _repositionPagePopover();
}

export function isAnyEditorPopoverOpen() {
  const cp = document.getElementById('colorPickerPopover');
  const cpOpen = Boolean(cp && !cp.classList.contains('hidden'));
  return isToolConfigPopoverOpen() || isShapesPopoverOpen() || isPagePopoverOpen() || cpOpen || isFloatingMenuOpen();
}

export function hideColorPickerPopover() {
  _colorPopover.hide();
  _modeHoverPreview.scheduleCloseCheck();
}

function _setupColorPopover() {
  _colorPopover.setup();
}

// ============================================================
// COMPACT / THEME
// ============================================================

export function toggleCompactMode() {
  const next = toggleAppFullscreen();
  if (state.compactMode !== next) {
    updateToolbarSettings({ compactMode: next });
  }
  setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
}

export function initCompactFullscreenSync() {
  initAppFullscreenSync();
  onAppFullscreenChange((active) => {
    if (state.compactMode !== active) {
      updateToolbarSettings({ compactMode: active });
    }
    setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
  });
}

export function toggleTheme() {
  const next = state.isDarkMode ? 'light' : 'dark';
  updateSettings({ theme: next });
}