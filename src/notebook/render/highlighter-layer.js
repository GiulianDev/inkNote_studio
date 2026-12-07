/**
 * @module notebook/render/highlighter-layer
 *
 * Helper puri e buffer offscreen riusabile per il compositing uniforme
 * dell'evidenziatore: più passate sovrapposte sullo stesso punto vengono
 * fuse in un unico livello a densità costante senza inscurimento cumulativo,
 * mantenendo invece naturale l'accumulo per penna, matita e stilografica.
 */

import { createCanvasSurface } from './canvas-factory.js';

let _hlLayerCanvas = null;
let _hlLayerCtx = null;

/**
 * Calcola l'opacità globale del livello unificato evidenziatore (`layerAlpha`)
 * e l'alpha relativa per ogni singolo tratto evidenziatore (`relativeAlphas`).
 * Quando tutti i tratti condividono la stessa opacità (es. 0.35), ogni tratto
 * disegna a `1.0` sul livello temporaneo e l'intero livello viene fuso una
 * sola volta in multiply/screen a `0.35` → zero inscurimento alle sovrapposizioni.
 */
export function computeHighlighterLayerParams(highlighterStrokes) {
  if (!Array.isArray(highlighterStrokes) || highlighterStrokes.length === 0) {
    return { layerAlpha: 0, relativeAlphas: [] };
  }
  let maxAlpha = 0;
  const alphas = new Array(highlighterStrokes.length);
  for (let i = 0; i < highlighterStrokes.length; i++) {
    const raw = highlighterStrokes[i]?.opacity;
    const a = Number.isFinite(raw) ? Math.max(0.01, Math.min(1, raw)) : 0.35;
    alphas[i] = a;
    if (a > maxAlpha) maxAlpha = a;
  }
  if (maxAlpha <= 0) {
    return { layerAlpha: 0, relativeAlphas: alphas.map(() => 0) };
  }
  const relativeAlphas = new Array(alphas.length);
  for (let i = 0; i < alphas.length; i++) {
    relativeAlphas[i] = Math.max(0.01, Math.min(1, alphas[i] / maxAlpha));
  }
  return { layerAlpha: maxAlpha, relativeAlphas };
}

/**
 * Acquisisce e pulisce un canvas offscreen riusabile grande almeno `(pxW, pxH)`.
 */
export function acquireClearedHighlighterLayer(pxW, pxH, maxDim = 4096) {
  const reqW = Math.ceil(pxW);
  const reqH = Math.ceil(pxH);
  if (reqW <= 0 || reqH <= 0 || reqW > maxDim || reqH > maxDim) return null;
  if (reqW * reqH > 16_000_000) return null;

  if (!_hlLayerCanvas) {
    _hlLayerCanvas = createCanvasSurface(Math.max(256, reqW), Math.max(256, reqH));
    if (!_hlLayerCanvas) return null;
    _hlLayerCtx = _hlLayerCanvas.getContext('2d');
  } else if (_hlLayerCanvas.width < reqW || _hlLayerCanvas.height < reqH) {
    _hlLayerCanvas.width = Math.max(_hlLayerCanvas.width, reqW);
    _hlLayerCanvas.height = Math.max(_hlLayerCanvas.height, reqH);
    _hlLayerCtx = _hlLayerCanvas.getContext('2d');
  }

  if (!_hlLayerCtx) return null;
  _hlLayerCtx.save();
  _hlLayerCtx.setTransform(1, 0, 0, 1, 0, 0);
  _hlLayerCtx.clearRect(0, 0, reqW, reqH);
  _hlLayerCtx.restore();
  return { canvas: _hlLayerCanvas, ctx: _hlLayerCtx, width: reqW, height: reqH };
}
