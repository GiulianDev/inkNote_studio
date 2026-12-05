/**
 * @module notebook/render/hd-zoom
 *
 * Gestore DOM/Canvas della regione HD ritagliata (stile OneNote) per zoom > 150%.
 * Mantiene il canvas HD della sola porzione inquadrata (+ buffer pan) e una
 * superficie live transitoria solo durante la scrittura attiva ad alto zoom.
 */

import { state, viewport } from '../../shared/core/state.js';
import { getDeviceProfile } from '../platform/profiles/index.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import {
  DEFAULT_HD_MAX_DPR,
  DEFAULT_HD_MAX_PIXELS,
  computeVisiblePageRect,
  computeHdZoomSpec,
  shouldReuseHdRegion
} from './hd-zoom-helpers.js';
import { redrawPageRegion } from './render.js';

function _getHdCaps() {
  const profile = getDeviceProfile(state.platform?.family);
  const maxDim = profile.rendering?.scratchMaxDim || 2800;
  const maxPixels = state.platform?.family === 'ios' ? 6_000_000 : DEFAULT_HD_MAX_PIXELS;
  return { maxDim, maxPixels };
}

function _applyCornerRadii(canvas, region) {
  const tl = (region.x <= 1 && region.y <= 1) ? '3px' : '0';
  const tr = (region.x + region.w >= PAGE_WIDTH - 1 && region.y <= 1) ? '3px' : '0';
  const br = (region.x + region.w >= PAGE_WIDTH - 1 && region.y + region.h >= PAGE_HEIGHT - 1) ? '3px' : '0';
  const bl = (region.x <= 1 && region.y + region.h >= PAGE_HEIGHT - 1) ? '3px' : '0';
  canvas.style.borderRadius = `${tl} ${tr} ${br} ${bl}`;
}

export function createHdZoomCanvasElement(className) {
  const c = document.createElement('canvas');
  c.className = className;
  c.style.display = 'none';
  c.width = 0;
  c.height = 0;
  return c;
}

export function clearHdZoomRegion(slot, page) {
  if (slot && slot.hdCanvas) {
    if (slot.hdCtx && slot.hdCanvas.width > 0 && slot.hdCanvas.height > 0) {
      slot.hdCtx.save();
      slot.hdCtx.setTransform(1, 0, 0, 1, 0, 0);
      slot.hdCtx.clearRect(0, 0, slot.hdCanvas.width, slot.hdCanvas.height);
      slot.hdCtx.restore();
    }
    slot.hdCanvas.style.display = 'none';
    slot.hdCanvas.width = 0;
    slot.hdCanvas.height = 0;
    delete slot.hdCanvas.dataset.hdActive;
    delete slot.hdCanvas.dataset.hdDpr;
    delete slot.hdCanvas.dataset.hdRegion;
    slot.hdRegion = null;
  }
  if (page) {
    page._hdCanvas = null;
    page._hdCtx = null;
    page._hdRegion = null;
  }
}

export function releaseHdLiveSurface(page) {
  if (!page) return;
  const c = page._hdLiveCanvas;
  if (c) {
    const ctx = page._hdLiveCtx;
    if (ctx && c.width > 0 && c.height > 0) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.restore();
    }
    c.style.opacity = '';
    c.style.mixBlendMode = '';
    c.style.display = 'none';
    c.width = 0;
    c.height = 0;
    delete c.dataset.hdLiveActive;
  }
  page._hdLiveActive = false;
}

export function acquireHdLiveSurface(page) {
  if (!page || !page._hdRegion || !page.wrapper) return null;
  const region = page._hdRegion;

  let c = page._hdLiveCanvas;
  if (!c) {
    c = createHdZoomCanvasElement('hd-live-canvas');
    const pred = page.wrapper.querySelector('.prediction-canvas');
    if (pred) {
      page.wrapper.insertBefore(c, pred);
    } else {
      page.wrapper.appendChild(c);
    }
    page._hdLiveCanvas = c;
    page._hdLiveCtx = c.getContext('2d');
  } else if (c.parentNode !== page.wrapper) {
    const pred = page.wrapper.querySelector('.prediction-canvas');
    if (pred) {
      page.wrapper.insertBefore(c, pred);
    } else {
      page.wrapper.appendChild(c);
    }
  }

  if (c.width !== region.pxW || c.height !== region.pxH) {
    c.width = region.pxW;
    c.height = region.pxH;
    page._hdLiveCtx = c.getContext('2d');
  } else if (page._hdLiveCtx) {
    page._hdLiveCtx.save();
    page._hdLiveCtx.setTransform(1, 0, 0, 1, 0, 0);
    page._hdLiveCtx.clearRect(0, 0, c.width, c.height);
    page._hdLiveCtx.restore();
  }

  c.style.left = `${region.x}px`;
  c.style.top = `${region.y}px`;
  c.style.width = `${region.w}px`;
  c.style.height = `${region.h}px`;
  c.style.opacity = '';
  c.style.mixBlendMode = '';
  c.style.display = 'block';
  c.dataset.hdLiveActive = 'true';
  page._hdLiveActive = true;

  return { canvas: c, ctx: page._hdLiveCtx, region };
}

/**
 * Allinea la geometria del canvas HD della slot allo zoom/viewport corrente.
 * Ritorna `{ active: boolean, changed: boolean }`.
 */
export function syncHdZoomSlotGeometry(slot, page, vpRect, { visible, dpr, force = false } = {}) {
  if (!force && state.isDrawing && page?._hdLiveActive && page === state.currentPageForPointer && slot?.hdRegion) {
    return { active: true, changed: false };
  }

  if (!slot || !page || !slot.hdCanvas || !visible || !vpRect || !page.wrapper) {
    const hadRegion = Boolean(slot?.hdRegion || page?._hdRegion);
    clearHdZoomRegion(slot, page);
    return { active: false, changed: hadRegion };
  }

  const deviceDpr = state.platform?.dpr || window.devicePixelRatio || 1;
  const scale = viewport?.scale || 1;
  const idealDpr = deviceDpr * scale;
  const pageRect = page.wrapper.getBoundingClientRect();

  if (!force && slot.hdRegion) {
    const vis = computeVisiblePageRect({
      pageRect,
      vpRect,
      pageWidth: PAGE_WIDTH,
      pageHeight: PAGE_HEIGHT
    });
    if (vis && shouldReuseHdRegion(slot.hdRegion, vis, { idealDpr, maxHdDpr: DEFAULT_HD_MAX_DPR })) {
      page._hdCanvas = slot.hdCanvas;
      page._hdCtx = slot.hdCtx;
      page._hdRegion = slot.hdRegion;
      return { active: true, changed: false };
    }
  }

  const { maxDim, maxPixels } = _getHdCaps();
  const spec = computeHdZoomSpec({
    pageRect,
    vpRect,
    pageWidth: PAGE_WIDTH,
    pageHeight: PAGE_HEIGHT,
    scale,
    deviceDpr,
    basePageDpr: dpr,
    maxHdDpr: DEFAULT_HD_MAX_DPR,
    maxPixels,
    maxDim
  });

  if (!spec) {
    const hadRegion = Boolean(slot.hdRegion || page._hdRegion);
    clearHdZoomRegion(slot, page);
    return { active: false, changed: hadRegion };
  }

  const prev = slot.hdRegion;
  const sameGeometry = !force && prev &&
    prev.x === spec.x &&
    prev.y === spec.y &&
    prev.w === spec.w &&
    prev.h === spec.h &&
    prev.pxW === spec.pxW &&
    prev.pxH === spec.pxH &&
    prev.dpr === spec.dpr &&
    slot.hdCanvas.width === spec.pxW &&
    slot.hdCanvas.height === spec.pxH &&
    slot.hdCanvas.style.display === 'block';

  if (sameGeometry) {
    page._hdCanvas = slot.hdCanvas;
    page._hdCtx = slot.hdCtx;
    page._hdRegion = spec;
    return { active: true, changed: false };
  }

  if (slot.hdCanvas.width !== spec.pxW || slot.hdCanvas.height !== spec.pxH) {
    slot.hdCanvas.width = spec.pxW;
    slot.hdCanvas.height = spec.pxH;
    slot.hdCtx = slot.hdCanvas.getContext('2d');
  }

  slot.hdCanvas.style.left = `${spec.x}px`;
  slot.hdCanvas.style.top = `${spec.y}px`;
  slot.hdCanvas.style.width = `${spec.w}px`;
  slot.hdCanvas.style.height = `${spec.h}px`;
  _applyCornerRadii(slot.hdCanvas, spec);
  slot.hdCanvas.style.display = 'block';
  slot.hdCanvas.dataset.hdActive = 'true';
  slot.hdCanvas.dataset.hdDpr = String(spec.dpr);
  slot.hdCanvas.dataset.hdRegion = `${spec.x},${spec.y},${spec.w},${spec.h}`;

  slot.hdRegion = spec;
  page._hdCanvas = slot.hdCanvas;
  page._hdCtx = slot.hdCtx;
  page._hdRegion = spec;

  return { active: true, changed: true };
}

/**
 * Aggiorna geometria e contenuto HD della slot (usato quando la pagina base non cambia DPR).
 */
export function updateHdZoomRegion(slot, page, vpRect, opts = {}) {
  const res = syncHdZoomSlotGeometry(slot, page, vpRect, opts);
  if (res.active && res.changed && slot.hdCtx && slot.hdRegion) {
    redrawPageRegion(slot.hdCtx, page, slot.hdRegion, slot.hdRegion.dpr, state.isDarkMode);
  }
  return res;
}
