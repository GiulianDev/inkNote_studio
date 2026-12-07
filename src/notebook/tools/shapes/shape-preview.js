/**
 * @module features/tools/shape-preview
 *
 * Anteprima interattiva su overlay per forme hold-to-snap (linee con maniglie
 * e badge lunghezza/angolo, oppure forme geometriche con dimensioni W×H).
 */

import { state } from '../../../shared/core/state.js';
import {
  getEffectiveColor, isPaperDark, roundRect, sliderToBaseSize
} from '../../render/canvas-helpers.js';
import { fastHypot } from '../../../shared/core/helpers.js';
import { computeLineAngleDegrees } from './line-snap.js';
import { renderFullStroke, computeStrokeWidth, _buildLineDash } from '../../render/stroke-renderer.js';
import { markOverlayDirty } from '../../render/canvas-overlay.js';

export function drawPendingShape(ctx, forceTargetDark) {
  const ps = state.pendingShape;
  if (!ps) return;

  if (Array.isArray(ps.points) && ps.points.length >= 2) {
    renderFullStroke(ctx, {
      tool: ps.tool,
      color: ps.color,
      size: ps.size,
      opacity: ps.opacity != null ? ps.opacity : 1.0,
      style: ps.style || 'solid',
      smoothing: 0,
      inkParams: ps.inkParams,
      points: ps.points
    }, forceTargetDark);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < ps.points.length; i++) {
      const p = ps.points[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = Math.round(maxX - minX);
    const h = Math.round(maxY - minY);
    const midX = (minX + maxX) / 2;
    const label = `${(ps.label || 'Forma').replace(/^Forma:\s*/, '')} · ${w}×${h}px`;

    ctx.save();
    ctx.font = '600 12px Inter, sans-serif';
    const textW = ctx.measureText(label).width;
    const badgeW = textW + 16;
    const badgeH = 22;
    const bx = midX - badgeW / 2;
    const by = Math.max(8, minY - 30);
    ctx.fillStyle = 'rgba(79, 70, 229, 0.94)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.5;
    roundRect(ctx, bx, by, badgeW, badgeH, 11);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, midX, by + badgeH / 2 + 0.5);
    ctx.restore();
    return;
  }

  const startPt = ps.start, endPt = ps.end;
  if (!startPt || !endPt) return;
  const effectiveColor = getEffectiveColor(ps.color, forceTargetDark);

  const userOpacity = ps.opacity != null ? ps.opacity : 1.0;
  const pencilFactor = ps.tool === 'pencil' ? 0.65 : 1.0;
  const lineOpacity = userOpacity * pencilFactor;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = effectiveColor;
  ctx.lineWidth = computeStrokeWidth(ps.tool, ps.size, 0.5, 0, 0, 1.0, null, ps.inkParams);
  ctx.globalAlpha = lineOpacity;

  const pendingDash = _buildLineDash(ps.style || 'solid', sliderToBaseSize(ps.size));
  if (pendingDash) {
    ctx.setLineDash(pendingDash);
    ctx.lineDashOffset = 0;
  }

  ctx.beginPath();
  ctx.moveTo(startPt.x, startPt.y);
  ctx.lineTo(endPt.x, endPt.y);
  ctx.stroke();
  ctx.globalAlpha = 1;

  const handleRadius = 8;
  [startPt, endPt].forEach(pt => {
    ctx.beginPath();
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#4f46e5';
    ctx.lineWidth = 2.5;
    ctx.arc(pt.x, pt.y, handleRadius, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  });

  const midX = (startPt.x + endPt.x) / 2;
  const midY = (startPt.y + endPt.y) / 2;
  const len = fastHypot(endPt.x - startPt.x, endPt.y - startPt.y);
  const angleDeg = computeLineAngleDegrees(startPt, endPt, state.lineAngleOrigin);
  const label = `${Math.round(len)}px · ${angleDeg}°`;
  ctx.font = '600 13px Inter, sans-serif';
  const textW = ctx.measureText(label).width;
  const padX = 8, badgeW = textW + padX * 2, badgeH = 22;
  const bx = midX - badgeW / 2, by = midY - 36;
  const isSnapped = ps._snapAxis != null;

  ctx.save();
  ctx.fillStyle = isSnapped ? 'rgba(16, 185, 129, 0.95)' : 'rgba(79, 70, 229, 0.95)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = 1.5;
  roundRect(ctx, bx, by, badgeW, badgeH, 11);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(label, midX, by + badgeH / 2 + 0.5);
  ctx.restore();

  ctx.restore();
}

export function renderPendingShapeOnOverlay(pageData) {
  if (!pageData.overlayCtx) return;
  markOverlayDirty(pageData);
  const octx = pageData.overlayCtx;
  const dpr = pageData.overlayDpr || pageData.dpr || 1;
  octx.save();
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawPendingShape(octx, isPaperDark(state.isDarkMode, state.paperColor));
  octx.restore();
}
