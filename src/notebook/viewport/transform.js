// ============================================================
// VIEWPORT TRANSFORM + CLAMP RIGOROSO + PINCH
// Fix 1: cache clamp bounds a scale=1 per evitare reflow ad ogni
// frame di pinch.
// ============================================================

import { viewport, state } from '../../shared/core/state.js';
import { computeHorizontalBounds } from './viewport-bounds.js';

let _viewportChangeHandler = null;
export function setViewportChangeHandler(fn) { _viewportChangeHandler = fn; }

// ------------------------------------------------------------
// CLAMP RIGOROSO + CENTRAMENTO STILE GOODNOTES
// ------------------------------------------------------------
// Quando horizontalScrollLock è attivo (default):
//   - Se il foglio scalato rientra nello schermo, X è centrata.
//   - Se il foglio scalato supera la larghezza del viewport (zoom-in
//     o schermo stretto), X può scorrere in orizzontale fino ai bordi.
// Quando horizontalScrollLock è disattivo:
//   - Comportamento libero originale [min(0, vw - contentW), max(0, vw - contentW)].
// ------------------------------------------------------------

let _clampCache = null;
export function invalidateClampCache() { _clampCache = null; }

function _computeClampBounds() {
  const vpEl = document.getElementById('viewport');
  const container = document.getElementById('canvasContainer');
  if (!vpEl || !container) return null;

  // Cache key SENZA viewport.scale: la base (viewport size + content
  // size a scale 1) cambia solo al resize o al cambio pagine.
  const cacheKey = `${state.pages.length}|${window.innerWidth}|${window.innerHeight}`;

  let base;
  if (_clampCache && _clampCache.key === cacheKey) {
    base = _clampCache;
  } else {
    const vw = vpEl.clientWidth;
    const vh = vpEl.clientHeight;
    const contentW1 = container.offsetWidth;
    const contentH1 = container.offsetHeight;
    if (contentW1 <= 0 || contentH1 <= 0) return null;
    const firstPage = state.pages[0]?.wrapper || container.querySelector('.page-wrapper');
    const pageW1 = (firstPage && firstPage.offsetWidth > 0) ? firstPage.offsetWidth : contentW1;
    base = { key: cacheKey, vw, vh, contentW1, contentH1, pageW1 };
    _clampCache = base;
  }

  // Scala al volo, senza reflow
  const vw = base.vw;
  const vh = base.vh;
  const contentW = base.contentW1 * viewport.scale;
  const contentH = base.contentH1 * viewport.scale;
  const pageW = base.pageW1 * viewport.scale;

  const TOP_OVERSCROLL_PX = 160;
  const BOTTOM_OVERSCROLL_PX = 80;

  const hBounds = computeHorizontalBounds({
    vw,
    contentW,
    pageW,
    horizontalScrollLock: state.horizontalScrollLock !== false
  });
  const deltaY = vh - contentH;
  const bounds = {
    minX: hBounds.minX,
    maxX: hBounds.maxX,
    centeredX: hBounds.centeredX,
    isLockedCentered: hBounds.isLockedCentered,
    minY: Math.min(0, deltaY - BOTTOM_OVERSCROLL_PX),
    maxY: Math.max(TOP_OVERSCROLL_PX, deltaY)
  };
  return bounds;
}

/**
 * Applica il clamp rigoroso a una posizione grezza.
 * @returns {{x:number, y:number, clampX:number, clampY:number, bounds:object|null}}
 */
export function clampViewport(rawX, rawY) {
  const b = _computeClampBounds();
  if (!b) return { x: rawX, y: rawY, clampX: 0, clampY: 0, bounds: null };

  let x = rawX, y = rawY;
  let clampX = 0, clampY = 0;

  if (rawX > b.maxX) {
    x = b.maxX;
    clampX = rawX - x;
  } else if (rawX < b.minX) {
    x = b.minX;
    clampX = rawX - x;
  }

  if (rawY > b.maxY) {
    y = b.maxY;
    clampY = rawY - y;
  } else if (rawY < b.minY) {
    y = b.minY;
    clampY = rawY - y;
  }

  return { x, y, clampX, clampY, bounds: b };
}

// ------------------------------------------------------------
// APPLY TRANSFORM
// ------------------------------------------------------------

export function applyTransform(animate = false) {
  const container = document.getElementById('canvasContainer');
  if (!container) return;
  clearTimeout(container._transTimer);
  clearTimeout(container._willChangeTimer);
  const scale = viewport.scale || 1;
  if (scale >= 0.7) {
    container.classList.add('is-transforming');
    container._willChangeTimer = setTimeout(() => {
      container.classList.remove('is-transforming');
    }, animate ? 380 : 180);
  } else {
    container.classList.remove('is-transforming');
  }
  if (animate) {
    container.classList.add('with-transition');
    container._transTimer = setTimeout(() => {
      container.classList.remove('with-transition');
    }, 350);
  } else {
    container.classList.remove('with-transition');
  }
  container.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`;
  const zoomText = document.getElementById('zoomText');
  if (zoomText) zoomText.innerText = `${Math.round(viewport.scale * 100)}%`;
  if (_viewportChangeHandler) _viewportChangeHandler();
}

// ------------------------------------------------------------
// APPLY PINCH TRANSFORM
// Dopo lo zoom, clampo la posizione per evitare che il foglio
// fuori esca dai bordi del viewport.
// ------------------------------------------------------------

export function applyPinchTransform(startCenter, startTransform, newCenter, targetScale) {
  const contentX = (startCenter.x - startTransform.x) / startTransform.scale;
  const contentY = (startCenter.y - startTransform.y) / startTransform.scale;
  viewport.x = newCenter.x - contentX * targetScale;
  viewport.y = newCenter.y - contentY * targetScale;
  viewport.scale = targetScale;

  const c = clampViewport(viewport.x, viewport.y);
  viewport.x = c.x;
  viewport.y = c.y;

  applyTransform();
}