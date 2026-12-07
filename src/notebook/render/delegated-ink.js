/**
 * @module notebook/render/delegated-ink
 *
 * Integrazione W3C Delegated Ink Trail API (`navigator.ink.requestPresenter`)
 * per Edge / Chrome / WebView2 su Windows (Surface Go 1 incluso), con fallback
 * trasparente al canvas di predizione software quando l'API non è disponibile,
 * è ancora in inizializzazione asincrona o fallisce su un evento specifico.
 */

import {
  PAGE_WIDTH,
  getEffectiveColor,
  hexToRgbA,
  parseHexRgb
} from './canvas-helpers.js';

const DELEGATED_INK_TOOLS = new Set(['marker', 'pen']);

function _getDefaultNavigator() {
  return typeof navigator !== 'undefined' ? navigator : null;
}

/**
 * Rileva se il runtime espone `navigator.ink.requestPresenter()`.
 */
export function isDelegatedInkSupported(nav = _getDefaultNavigator()) {
  return Boolean(nav && nav.ink && typeof nav.ink.requestPresenter === 'function');
}

/**
 * Stabilisce se l'evento e lo strumento correnti possono usare il presenter OS
 * invece della predizione software su `.prediction-canvas`.
 */
export function shouldUseDelegatedInk({
  enabled = true,
  stroke = null,
  pointerType = '',
  scribbleMode = false,
  pendingShape = null,
  isPanning = false,
  isPinching = false,
  stabilization = 0,
  lazyString = false,
  profile = null,
  nav = _getDefaultNavigator()
} = {}) {
  if (enabled === false) return false;
  if (!stroke || pointerType !== 'pen') return false;
  if (scribbleMode || pendingShape || isPanning || isPinching) return false;
  if (profile && profile.input && profile.input.useDelegatedInk === false) return false;
  if (profile && profile.input && profile.input.useDelegatedInk == null && profile.family !== 'desktop') {
    return false;
  }
  if (!DELEGATED_INK_TOOLS.has(stroke.tool)) return false;

  const effectiveLazy = stroke.lazyString !== undefined ? Boolean(stroke.lazyString) : Boolean(lazyString);
  const effectiveStab = Number.isFinite(stroke.stabilization)
    ? stroke.stabilization
    : (Number.isFinite(stabilization) ? stabilization : 0);
  if (effectiveLazy && effectiveStab >= 0.005) return false;

  return isDelegatedInkSupported(nav);
}

/**
 * Converte spessore pagina, colore e opacità nello stile CSS richiesto da
 * `DelegatedInkTrailPresenter.updateInkTrailStartPoint(event, style)`.
 */
export function resolveDelegatedInkStyle({
  stroke = null,
  strokeWidthPagePx = 2,
  rect = null,
  paperDark = false
} = {}) {
  const effectiveColor = getEffectiveColor(stroke?.color || '#000000', Boolean(paperDark));
  const rawOpacity = stroke?.opacity != null && Number.isFinite(stroke.opacity) ? stroke.opacity : 1.0;
  const clampedOpacity = Math.max(0.05, Math.min(1.0, rawOpacity));
  const effectiveAlpha = stroke?.tool === 'pencil'
    ? Math.max(0.15, clampedOpacity * 0.55)
    : clampedOpacity;

  let color = effectiveColor;
  if (effectiveAlpha < 0.999) {
    if (parseHexRgb(effectiveColor)) {
      color = hexToRgbA(effectiveColor, Number(effectiveAlpha.toFixed(3)));
    }
  }

  const cssScale = (rect && Number.isFinite(rect.width) && rect.width > 0)
    ? (rect.width / PAGE_WIDTH)
    : 1;
  const safePageW = Number.isFinite(strokeWidthPagePx) && strokeWidthPagePx > 0 ? strokeWidthPagePx : 2;
  const diameter = Math.max(0.5, Math.min(96, safePageW * cssScale));

  return {
    color,
    diameter: Math.round(diameter * 100) / 100
  };
}

/**
 * Invalida l'eventuale presenter memorizzato sulla pagina.
 */
export function invalidateDelegatedInkPresenter(pageData) {
  if (!pageData || typeof pageData !== 'object') return;
  pageData._inkPresenterState = null;
}

/**
 * Acquisisce (o avvia lazy in background senza bloccare il frame) il presenter
 * `DelegatedInkTrailPresenter` associato a `presentationArea` della pagina.
 */
export function acquireDelegatedInkPresenter(pageData, presentationArea, nav = _getDefaultNavigator()) {
  if (!pageData || !presentationArea || presentationArea.isConnected === false) return null;
  if (!isDelegatedInkSupported(nav)) return null;

  const current = pageData._inkPresenterState;
  if (current && current.area === presentationArea && current.area.isConnected !== false) {
    if (current.status === 'ready' && current.presenter &&
        typeof current.presenter.updateInkTrailStartPoint === 'function') {
      return current.presenter;
    }
    return null;
  }

  const entry = {
    area: presentationArea,
    status: 'pending',
    presenter: null,
    promise: null
  };
  pageData._inkPresenterState = entry;

  try {
    const req = nav.ink.requestPresenter({ presentationArea });
    entry.promise = Promise.resolve(req).then((presenter) => {
      if (pageData._inkPresenterState !== entry) return null;
      if (!presenter || typeof presenter.updateInkTrailStartPoint !== 'function') {
        entry.status = 'failed';
        return null;
      }
      entry.status = 'ready';
      entry.presenter = presenter;
      return presenter;
    }).catch(() => {
      if (pageData._inkPresenterState === entry) {
        entry.status = 'failed';
      }
      return null;
    });
  } catch {
    entry.status = 'failed';
  }

  return null;
}

/**
 * Tenta di aggiornare la scia nativa OS per l'evento trusted `nativeEvent`.
 * Ritorna `{ presented: boolean, fallbackToSoftware: boolean, style }`.
 */
export function updateDelegatedInkTrail(pageData, nativeEvent, {
  stroke = null,
  strokeWidthPagePx = 2,
  rect = null,
  paperDark = false,
  presentationArea = null,
  nav = _getDefaultNavigator(),
  requireTrusted = true
} = {}) {
  if (!pageData || !nativeEvent) {
    return { presented: false, fallbackToSoftware: true, style: null };
  }
  if (requireTrusted && nativeEvent.isTrusted === false) {
    return { presented: false, fallbackToSoftware: true, style: null };
  }

  const fallbackArea = (pageData.overlayCanvas && pageData.overlayCanvas.isConnected !== false)
    ? pageData.overlayCanvas
    : (pageData.wrapper || pageData.canvas);
  const area = presentationArea || fallbackArea;
  const presenter = acquireDelegatedInkPresenter(pageData, area, nav);
  if (!presenter) {
    return { presented: false, fallbackToSoftware: true, style: null };
  }

  const style = resolveDelegatedInkStyle({ stroke, strokeWidthPagePx, rect, paperDark });
  try {
    presenter.updateInkTrailStartPoint(nativeEvent, style);
    return { presented: true, fallbackToSoftware: false, style };
  } catch {
    // Se il presenter è stato invalidato dal compositore (es. resize/detach), azzera per ri-acquisire
    // al tratto successivo e degrada immediatamente sulla predizione software per questo frame.
    invalidateDelegatedInkPresenter(pageData);
    return { presented: false, fallbackToSoftware: true, style: null };
  }
}
