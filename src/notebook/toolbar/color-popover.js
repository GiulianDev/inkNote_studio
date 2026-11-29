/**
 * @module features/toolbar/color-popover
 *
 * Controller del popover di selezione colore & opacità (#colorPickerPopover):
 * area SV 2D, slider Hue, input Hex, anteprima dinamica e swatch recenti.
 */

import { hexToRgbA } from '../../shared/core/canvas-helpers.js';
import { computeFloatingMenuPosition, getVisualViewportRect } from '../../shared/ui-components/floating-menu-position.js';
import {
  normalizeHexColor,
  colorsEqual,
  hsvToHex,
  hexToHsv,
  getReadableContrastColor
} from './color-palette.js';

export function createColorPopoverController({
  getWritingToolForPalette,
  getWritingToolConfigForPalette,
  getRecentColors,
  selectColor,
  updateOpacity,
  saveRecentColor,
  closeAllEditorMenus
}) {
  let _popoverHsv = { h: 0, s: 0, v: 0 };
  let _popoverInitialColor = null;
  let _pendingRecentColor = null;
  let _pendingRecentTool = null;
  let _colorPopoverTrigger = null;

  function renderRecentSwatches(recent = getRecentColors()) {
    const section = document.getElementById('popoverRecentSection');
    const container = document.getElementById('popoverRecentSwatches');
    if (!section || !container) return;

    if (!Array.isArray(recent) || recent.length === 0) {
      section.classList.add('hidden');
      container.innerHTML = '';
      return;
    }

    section.classList.remove('hidden');
    container.innerHTML = '';
    const activeHex = normalizeHexColor(getWritingToolConfigForPalette().color, '#000000');

    recent.forEach((color) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.popoverColor = color;
      btn.className = 'ui-cp-swatch w-6 h-6 rounded-full border-2 border-white dark:border-slate-800 shrink-0';
      btn.style.backgroundColor = color;
      btn.title = color.toUpperCase();
      btn.setAttribute('aria-label', `Colore recente ${color.toUpperCase()}`);
      if (colorsEqual(color, activeHex)) {
        btn.classList.add('is-active');
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        _pendingRecentColor = null;
        _pendingRecentTool = null;
        selectColor(color, null, { commitRecent: false });
      });
      container.appendChild(btn);
    });
  }

  function syncSwatchHighlights(activeHex) {
    const popover = document.getElementById('colorPickerPopover');
    if (!popover) return;
    popover.querySelectorAll('[data-popover-color]').forEach((btn) => {
      const match = colorsEqual(btn.dataset.popoverColor, activeHex);
      btn.classList.toggle('is-active', match);
    });
  }

  function refreshPreview() {
    const preview = document.getElementById('colorPickerPreview');
    if (!preview) return;
    const conf = getWritingToolConfigForPalette();
    const hex = normalizeHexColor(conf.color, '#000000');
    const opacity = conf.opacity != null ? conf.opacity : 1.0;
    const rgba = hexToRgbA(hex, opacity);
    preview.style.backgroundColor = rgba;
    preview.style.color = getReadableContrastColor(hex, opacity);
    preview.textContent = `${hex.toUpperCase()} · ${Math.round(opacity * 100)}%`;
  }

  function syncControlsFromHsv(explicitHex = null) {
    const hex = normalizeHexColor(explicitHex, hsvToHex(_popoverHsv.h, _popoverHsv.s, _popoverHsv.v));
    const svArea = document.getElementById('popoverSvArea');
    const svThumb = document.getElementById('popoverSvThumb');
    const hueSlider = document.getElementById('popoverHueSlider');
    const hexInput = document.getElementById('popoverHexInput');

    if (svArea) {
      svArea.style.backgroundColor = hsvToHex(_popoverHsv.h, 1, 1);
    }
    if (svThumb) {
      const leftPct = Math.max(0, Math.min(100, _popoverHsv.s * 100));
      const topPct = Math.max(0, Math.min(100, (1 - _popoverHsv.v) * 100));
      svThumb.style.left = `${leftPct}%`;
      svThumb.style.top = `${topPct}%`;
      svThumb.style.backgroundColor = hex;
    }
    if (hueSlider) {
      hueSlider.value = String(Math.round(_popoverHsv.h));
    }
    if (hexInput && document.activeElement !== hexInput) {
      hexInput.value = hex.toUpperCase();
    }

    refreshPreview();
    syncSwatchHighlights(hex);
  }

  function syncFromExternalHex(hex) {
    _popoverHsv = hexToHsv(hex);
    syncControlsFromHsv(hex);
  }

  function _commitPendingRecentColor() {
    if (!_pendingRecentColor) return;
    const colorToCommit = _pendingRecentColor;
    const toolToCommit = _pendingRecentTool || getWritingToolForPalette();
    _pendingRecentColor = null;
    _pendingRecentTool = null;
    if (_popoverInitialColor && colorsEqual(colorToCommit, _popoverInitialColor)) {
      return;
    }
    saveRecentColor(colorToCommit, toolToCommit);
  }

  function _populateForActiveTool() {
    const conf = getWritingToolConfigForPalette();
    const hex = normalizeHexColor(conf.color, '#000000');
    const opacitySlider = document.getElementById('popoverOpacitySlider');
    const opacityLabel = document.getElementById('popoverOpacityValue');
    const writingSwatches = document.getElementById('popoverWritingSwatches');
    const hlSwatches = document.getElementById('popoverHighlighterSwatches');

    _popoverHsv = hexToHsv(hex);

    if (opacitySlider) opacitySlider.value = String(Math.round((conf.opacity ?? 1.0) * 100));
    if (opacityLabel) opacityLabel.innerText = `${Math.round((conf.opacity ?? 1.0) * 100)}%`;

    const isHL = getWritingToolForPalette() === 'highlighter';
    if (writingSwatches) {
      writingSwatches.classList.toggle('hidden', isHL);
      writingSwatches.classList.toggle('flex', !isHL);
    }
    if (hlSwatches) {
      hlSwatches.classList.toggle('hidden', !isHL);
      hlSwatches.classList.toggle('flex', isHL);
    }

    renderRecentSwatches();
    syncControlsFromHsv(hex);
  }

  function reposition() {
    const popover = document.getElementById('colorPickerPopover');
    if (!popover || popover.classList.contains('hidden')) return;
    const trigger = _colorPopoverTrigger || document.getElementById('customColorPicker');
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    if (!r || (r.width === 0 && r.height === 0)) return;
    const pos = computeFloatingMenuPosition({
      triggerRect: r,
      menuWidth: popover.offsetWidth || 256,
      menuHeight: popover.offsetHeight || 340,
      viewportRect: getVisualViewportRect(),
      align: 'center',
      gap: 8,
      margin: 8
    });
    popover.style.left = `${pos.left}px`;
    popover.style.top = `${pos.top}px`;
  }

  function show(triggerEl = null) {
    const popover = document.getElementById('colorPickerPopover');
    const trigger = triggerEl || document.getElementById('customColorPicker');
    if (!popover || !trigger) return;

    const wasOpen = !popover.classList.contains('hidden');
    closeAllEditorMenus({ keep: 'colorPopover' });

    if (!wasOpen) {
      const conf = getWritingToolConfigForPalette();
      _popoverInitialColor = normalizeHexColor(conf.color, '#000000');
      _pendingRecentColor = null;
      _pendingRecentTool = null;
      _populateForActiveTool();
    }

    _colorPopoverTrigger = trigger;
    popover.classList.remove('hidden');
    document.getElementById('customColorPicker')?.setAttribute(
      'aria-expanded',
      trigger.id === 'customColorPicker' ? 'true' : 'false'
    );
    document.getElementById('opacityBtn')?.setAttribute(
      'aria-expanded',
      trigger.id === 'opacityBtn' ? 'true' : 'false'
    );

    reposition();
  }

  function hide() {
    const popover = document.getElementById('colorPickerPopover');
    const wasOpen = popover && !popover.classList.contains('hidden');
    if (popover) popover.classList.add('hidden');
    _colorPopoverTrigger = null;
    document.getElementById('customColorPicker')?.setAttribute('aria-expanded', 'false');
    document.getElementById('opacityBtn')?.setAttribute('aria-expanded', 'false');
    if (wasOpen) {
      _commitPendingRecentColor();
    }
    _popoverInitialColor = null;
  }

  function isOpenFor(triggerEl) {
    const popover = document.getElementById('colorPickerPopover');
    return Boolean(popover && !popover.classList.contains('hidden') && _colorPopoverTrigger === triggerEl);
  }

  function setup() {
    const trigger = document.getElementById('customColorPicker');
    const opacityBtn = document.getElementById('opacityBtn');
    const popover = document.getElementById('colorPickerPopover');
    if (!trigger || !popover) return;

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isOpenFor(trigger)) {
        hide();
      } else {
        show(trigger);
      }
    });

    document.getElementById('closeColorPickerPopoverBtn')
      ?.addEventListener('click', hide);

    const svArea = document.getElementById('popoverSvArea');
    const hueSlider = document.getElementById('popoverHueSlider');
    const hexInput = document.getElementById('popoverHexInput');

    const applyCustomHsvChange = () => {
      const hex = hsvToHex(_popoverHsv.h, _popoverHsv.s, _popoverHsv.v);
      _pendingRecentColor = hex;
      _pendingRecentTool = getWritingToolForPalette();
      selectColor(hex, null, { commitRecent: false, syncHsv: false });
      syncControlsFromHsv(hex);
    };

    if (svArea) {
      let draggingSv = false;
      const updateSvFromClient = (clientX, clientY) => {
        const rect = svArea.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const s = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
        _popoverHsv = { h: _popoverHsv.h, s, v };
        applyCustomHsvChange();
      };

      svArea.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        draggingSv = true;
        svArea.setPointerCapture?.(e.pointerId);
        updateSvFromClient(e.clientX, e.clientY);
      });
      svArea.addEventListener('pointermove', (e) => {
        if (!draggingSv) return;
        e.preventDefault();
        updateSvFromClient(e.clientX, e.clientY);
      });
      const stopSv = (e) => {
        if (!draggingSv) return;
        draggingSv = false;
        svArea.releasePointerCapture?.(e.pointerId);
      };
      svArea.addEventListener('pointerup', stopSv);
      svArea.addEventListener('pointercancel', stopSv);
    }

    hueSlider?.addEventListener('input', (e) => {
      const h = Math.max(0, Math.min(360, Number(e.target.value) || 0));
      _popoverHsv = { ..._popoverHsv, h };
      if (_popoverHsv.s === 0 && _popoverHsv.v === 0) {
        _popoverHsv.s = 1;
        _popoverHsv.v = 1;
      }
      applyCustomHsvChange();
    });

    hexInput?.addEventListener('input', (e) => {
      const raw = String(e.target.value || '').trim();
      const withHash = raw.startsWith('#') ? raw : `#${raw}`;
      if (/^#[0-9a-fA-F]{6}$/.test(withHash)) {
        const norm = withHash.toLowerCase();
        _popoverHsv = hexToHsv(norm);
        _pendingRecentColor = norm;
        _pendingRecentTool = getWritingToolForPalette();
        selectColor(norm, null, { commitRecent: false, syncHsv: false });
        syncControlsFromHsv(norm);
      }
    });
    hexInput?.addEventListener('blur', () => {
      const currentHex = normalizeHexColor(getWritingToolConfigForPalette().color, '#000000');
      hexInput.value = currentHex.toUpperCase();
    });

    const opacitySlider = document.getElementById('popoverOpacitySlider');
    const opacityLabel = document.getElementById('popoverOpacityValue');
    opacitySlider?.addEventListener('input', (e) => {
      const v = parseInt(e.target.value, 10);
      if (opacityLabel) opacityLabel.innerText = `${v}%`;
      updateOpacity(v);
    });

    popover.querySelectorAll('[data-popover-color]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        _pendingRecentColor = null;
        _pendingRecentTool = null;
        selectColor(btn.dataset.popoverColor, null, { commitRecent: false });
      });
    });

    document.addEventListener('pointerdown', (e) => {
      if (popover.classList.contains('hidden')) return;
      if (popover.contains(e.target) || trigger.contains(e.target) || opacityBtn?.contains(e.target)) return;
      hide();
    });
  }

  function clearPendingRecent(matchingColor = null) {
    if (matchingColor != null) {
      if (!_pendingRecentColor || !colorsEqual(_pendingRecentColor, matchingColor)) {
        return;
      }
    }
    _pendingRecentColor = null;
    _pendingRecentTool = null;
  }

  return {
    setup,
    show,
    hide,
    reposition,
    isOpenFor,
    clearPendingRecent,
    renderRecentSwatches,
    syncSwatchHighlights,
    syncFromExternalHex,
    refreshPreview
  };
}
