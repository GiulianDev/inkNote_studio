/**
 * @module tools/selection/selection-shape-edit
 *
 * Logica geometrica pura (zero DOM / zero state globale) per:
 *   1. Riconoscimento di singole forme geometriche selezionate (linea, triangolo, rettangolo/quadrilatero)
 *   2. Editing dei singoli vertici e ricostruzione pulita dello stroke
 *   3. Posizionamento e hit-testing di maniglie vertici, 4 angoli di scala e maniglia rotazione dedicata
 *   4. Trasformazioni pure di rotazione rigida (senza alterare forma/dimensioni) e ridimensionamento proporzionale
 */

import { PAGE_WIDTH, PAGE_HEIGHT } from '../../render/canvas-helpers.js';
import {
  getSelectionBBoxFromItems,
  getTextBoxCorners,
  normalizeTextBoxAngle
} from '../../render/stroke-geometry.js';
import { distSqPointToSegment } from '../shapes/arrow-recognition.js';
import { buildPolygonStrokePoints, rdpSimplify } from '../shapes/geometric-shapes.js';
import { buildStraightLinePoints } from '../shapes/line-snap.js';

export const CORNER_HANDLES = ['nw', 'ne', 'sw', 'se'];
export const EDGE_HANDLES = ['n', 's', 'e', 'w'];

const LINE_VERTEX_SNAP_DEG = 2.5;
const ROTATION_CARDINAL_SNAP_DEG = 2.5;
const SHAPE_FRAME_PAD_PX = 14;
const ROTATE_HANDLE_OFFSET_PX = 28;
const LINE_ROTATE_OFFSET_PX = 32;

function _clampPageX(x, pageWidth = PAGE_WIDTH) {
  return Math.max(0, Math.min(pageWidth, x));
}

function _clampPageY(y, pageHeight = PAGE_HEIGHT) {
  return Math.max(0, Math.min(pageHeight, y));
}

function _computeLoopSignedArea(verts) {
  let area2 = 0;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area2) * 0.5;
}

function _detectLineFromPoints(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return null;
  const p0 = pts[0];
  const pLast = pts[pts.length - 1];
  const dx = pLast.x - p0.x;
  const dy = pLast.y - p0.y;
  const chordLen = Math.hypot(dx, dy);
  if (chordLen < 10) return null;

  let pathLen = 0;
  let prevProj = 0;
  let maxPerp = 0;
  const ux = dx / chordLen;
  const uy = dy / chordLen;

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i > 0) {
      pathLen += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
    }
    const vx = p.x - p0.x;
    const vy = p.y - p0.y;
    const along = vx * ux + vy * uy;
    const perp = Math.abs(-vx * uy + vy * ux);
    if (perp > maxPerp) maxPerp = perp;
    if (along < -2.0 || along > chordLen + 2.0) return null;
    if (i > 0 && along < prevProj - 2.0) return null;
    prevProj = along;
  }

  if (pathLen <= 0 || pathLen / chordLen > 1.035) return null;
  if (maxPerp > Math.max(1.35, chordLen * 0.012)) return null;

  return {
    kind: 'line',
    closed: false,
    vertices: [
      { x: p0.x, y: p0.y },
      { x: pLast.x, y: pLast.y }
    ]
  };
}

function _cleanClosedPolygonVertices(loopPoints, bboxDiag) {
  const n = loopPoints.length;
  if (n < 3) return null;

  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    cx += loopPoints[i].x;
    cy += loopPoints[i].y;
  }
  cx /= n;
  cy /= n;

  let splitIdx = 0;
  let maxDistSq = -1;
  for (let i = 0; i < n; i++) {
    const dx = loopPoints[i].x - cx;
    const dy = loopPoints[i].y - cy;
    const dSq = dx * dx + dy * dy;
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      splitIdx = i;
    }
  }

  const ordered = [];
  for (let i = 0; i < n; i++) {
    ordered.push(loopPoints[(splitIdx + i) % n]);
  }
  ordered.push(loopPoints[splitIdx]);

  const eps = Math.max(1.2, Math.min(2.2, bboxDiag * 0.008));
  const simplified = rdpSimplify(ordered, eps);
  if (simplified.length >= 2) simplified.pop();
  const verts = simplified.map(p => ({ x: p.x, y: p.y }));

  const minEdgeLen = 6;
  const minTurnCos = Math.cos((8 * Math.PI) / 180);

  for (let round = 0; round < 6 && verts.length >= 3; round++) {
    let changed = false;
    for (let i = 0; i < verts.length && verts.length >= 3; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      if (Math.hypot(b.x - a.x, b.y - a.y) < minEdgeLen) {
        const nextIdx = (i + 1) % verts.length;
        a.x = (a.x + b.x) * 0.5;
        a.y = (a.y + b.y) * 0.5;
        verts.splice(nextIdx, 1);
        changed = true;
        break;
      }
    }
    if (!changed) {
      for (let i = 0; i < verts.length && verts.length >= 3; i++) {
        const prev = verts[(i - 1 + verts.length) % verts.length];
        const curr = verts[i];
        const next = verts[(i + 1) % verts.length];
        const vx1 = curr.x - prev.x;
        const vy1 = curr.y - prev.y;
        const vx2 = next.x - curr.x;
        const vy2 = next.y - curr.y;
        const l1 = Math.hypot(vx1, vy1);
        const l2 = Math.hypot(vx2, vy2);
        if (l1 > 1e-4 && l2 > 1e-4) {
          const cosTurn = (vx1 * vx2 + vy1 * vy2) / (l1 * l2);
          if (cosTurn > minTurnCos) {
            verts.splice(i, 1);
            changed = true;
            break;
          }
        }
      }
    }
    if (!changed) break;
  }

  return verts;
}

function _detectClosedPolygonFromPoints(pts) {
  if (!Array.isArray(pts) || pts.length < 6) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const closureDist = Math.hypot(last.x - first.x, last.y - first.y);
  if (closureDist > 4) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const bboxDiag = Math.hypot(maxX - minX, maxY - minY);
  if (bboxDiag < 20) return null;

  const loop = closureDist < 0.5 ? pts.slice(0, -1) : pts.slice();
  const verts = _cleanClosedPolygonVertices(loop, bboxDiag);
  if (!verts || (verts.length !== 3 && verts.length !== 4)) return null;

  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    if (Math.hypot(b.x - a.x, b.y - a.y) < 8) return null;
  }

  if (_computeLoopSignedArea(verts) < 32) return null;

  const maxAllowedEdgeDist = Math.max(1.8, bboxDiag * 0.012);
  const maxAllowedSq = maxAllowedEdgeDist * maxAllowedEdgeDist;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    let bestSq = Infinity;
    for (let j = 0; j < verts.length; j++) {
      const a = verts[j];
      const b = verts[(j + 1) % verts.length];
      const dSq = distSqPointToSegment(p.x, p.y, a.x, a.y, b.x, b.y);
      if (dSq < bestSq) bestSq = dSq;
    }
    if (bestSq > maxAllowedSq) return null;
  }

  if (verts.length === 3) {
    return { kind: 'triangle', closed: true, vertices: verts };
  }

  let isRightAngled = true;
  for (let i = 0; i < 4; i++) {
    const prev = verts[(i + 3) % 4];
    const curr = verts[i];
    const next = verts[(i + 1) % 4];
    const ux1 = curr.x - prev.x;
    const uy1 = curr.y - prev.y;
    const ux2 = next.x - curr.x;
    const uy2 = next.y - curr.y;
    const l1 = Math.hypot(ux1, uy1);
    const l2 = Math.hypot(ux2, uy2);
    if (l1 < 1e-4 || l2 < 1e-4) {
      isRightAngled = false;
      break;
    }
    const dot = Math.abs((ux1 * ux2 + uy1 * uy2) / (l1 * l2));
    if (dot > 0.08) {
      isRightAngled = false;
      break;
    }
  }

  return {
    kind: isRightAngled ? 'rectangle' : 'quad',
    closed: true,
    vertices: verts
  };
}

/**
 * Riconosce se una singola forma selezionata è una forma geometrica modificabile per vertici:
 * linea (2 vertici), triangolo (3 vertici) o rettangolo/quadrilatero (4 vertici).
 */
export function detectEditableShapeGeometry(strokes, textBoxes = []) {
  if (Array.isArray(textBoxes) && textBoxes.length > 0) return null;
  if (!Array.isArray(strokes) || strokes.length !== 1) return null;
  const stroke = strokes[0];
  if (!stroke || !Array.isArray(stroke.points) || stroke.points.length < 2) return null;

  const line = _detectLineFromPoints(stroke.points);
  if (line) return line;

  return _detectClosedPolygonFromPoints(stroke.points);
}

/**
 * Ricostruisce i punti campionati dello stroke a partire dai vertici modificati,
 * preservando lati dritti e angoli netti sotto Catmull-Rom.
 */
export function rebuildShapeStrokePoints(kind, vertices) {
  if (!Array.isArray(vertices) || vertices.length < 2) return [];
  if (kind === 'line') {
    return buildStraightLinePoints(vertices[0], vertices[1]);
  }
  return buildPolygonStrokePoints(vertices, 8);
}

/**
 * Aggiorna un singolo vertice con clamping alla pagina e snap opzionale H/V per le linee.
 */
export function applyVertexEditToVertices(baseVertices, vertexIndex, rawPoint, {
  kind = 'polygon',
  snapLineAxis = true,
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT
} = {}) {
  if (!Array.isArray(baseVertices) || vertexIndex < 0 || vertexIndex >= baseVertices.length || !rawPoint) {
    return { vertices: baseVertices || [], snappedAxis: null };
  }

  const next = baseVertices.map(v => ({ x: v.x, y: v.y }));
  let nx = _clampPageX(rawPoint.x, pageWidth);
  let ny = _clampPageY(rawPoint.y, pageHeight);
  let snappedAxis = null;

  if (kind === 'line' && snapLineAxis && next.length === 2) {
    const other = next[vertexIndex === 0 ? 1 : 0];
    const dx = nx - other.x;
    const dy = ny - other.y;
    const len = Math.hypot(dx, dy);
    if (len >= 4) {
      const deg = Math.atan2(Math.abs(dy), Math.abs(dx)) * (180 / Math.PI);
      if (deg <= LINE_VERTEX_SNAP_DEG) {
        ny = other.y;
        snappedAxis = 'h';
      } else if (90 - deg <= LINE_VERTEX_SNAP_DEG) {
        nx = other.x;
        snappedAxis = 'v';
      }
    }
  }

  next[vertexIndex] = { x: nx, y: ny };
  return { vertices: next, snappedAxis };
}

export function getShapeSelectionFrameBox(realBBox, scale = 1, shapeGeo = null) {
  if (!realBBox) return null;
  const safeScale = Math.max(0.05, scale || 1);
  if (shapeGeo && shapeGeo.closed) {
    const pad = SHAPE_FRAME_PAD_PX / safeScale;
    return {
      minX: realBBox.minX - pad,
      maxX: realBBox.maxX + pad,
      minY: realBBox.minY - pad,
      maxY: realBBox.maxY + pad,
      width: realBBox.width + pad * 2,
      height: realBBox.height + pad * 2
    };
  }
  const minSize = 40 / safeScale;
  const cx = (realBBox.minX + realBBox.maxX) / 2;
  const cy = (realBBox.minY + realBBox.maxY) / 2;
  let { minX, maxX, minY, maxY } = realBBox;
  if (realBBox.width < minSize) {
    minX = cx - minSize / 2;
    maxX = cx + minSize / 2;
  }
  if (realBBox.height < minSize) {
    minY = cy - minSize / 2;
    maxY = cy + minSize / 2;
  }
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

/**
 * Calcola le posizioni di tutte le maniglie interattive della selezione:
 * - `corners`: `nw`, `ne`, `sw`, `se` (per tutte le forme tranne la linea)
 * - `vertices`: coordinate dei singoli vertici se `shapeGeo` è presente
 * - `rotate` + `rotateAnchor`: maniglia di rotazione dedicata e punto di aggancio dello stelo
 */
export function getSelectionControlsLayout({
  frameBox,
  scale = 1,
  shapeGeo = null,
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT
} = {}) {
  const safeScale = Math.max(0.05, scale || 1);

  if (shapeGeo && shapeGeo.kind === 'line' && shapeGeo.vertices.length === 2) {
    const [a, b] = shapeGeo.vertices;
    const midX = (a.x + b.x) * 0.5;
    const midY = (a.y + b.y) * 0.5;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len;
    let ny = dx / len;
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    const offset = LINE_ROTATE_OFFSET_PX / safeScale;
    let rx = midX + nx * offset;
    let ry = midY + ny * offset;
    const margin = 16 / safeScale;
    if (rx < margin || rx > pageWidth - margin || ry < margin || ry > pageHeight - margin) {
      const altX = midX - nx * offset;
      const altY = midY - ny * offset;
      if (altX >= margin && altX <= pageWidth - margin && altY >= margin && altY <= pageHeight - margin) {
        rx = altX;
        ry = altY;
      } else {
        rx = Math.max(margin, Math.min(pageWidth - margin, rx));
        ry = Math.max(margin, Math.min(pageHeight - margin, ry));
      }
    }
    return {
      mode: 'line',
      frameBox: null,
      corners: {},
      edges: {},
      vertices: shapeGeo.vertices.map(v => ({ x: v.x, y: v.y })),
      rotate: { x: rx, y: ry },
      rotateAnchor: { x: midX, y: midY },
      rotatePlacement: ry >= midY ? 'bottom' : 'top'
    };
  }

  if (!frameBox) return null;

  const corners = {
    nw: { x: frameBox.minX, y: frameBox.minY },
    ne: { x: frameBox.maxX, y: frameBox.minY },
    sw: { x: frameBox.minX, y: frameBox.maxY },
    se: { x: frameBox.maxX, y: frameBox.maxY }
  };

  const cx = frameBox.minX + frameBox.width * 0.5;
  const cy = frameBox.minY + frameBox.height * 0.5;
  const edges = {
    n: { x: cx, y: frameBox.minY },
    s: { x: cx, y: frameBox.maxY },
    w: { x: frameBox.minX, y: cy },
    e: { x: frameBox.maxX, y: cy }
  };

  const offset = ROTATE_HANDLE_OFFSET_PX / safeScale;
  const edgeMargin = 16 / safeScale;
  const placeBelow = (frameBox.maxY + offset + edgeMargin) <= pageHeight ||
    (frameBox.minY - offset - edgeMargin) < 0;
  const rotateY = placeBelow
    ? Math.min(pageHeight - edgeMargin, frameBox.maxY + offset)
    : Math.max(edgeMargin, frameBox.minY - offset);
  const rotateAnchor = {
    x: cx,
    y: placeBelow ? frameBox.maxY : frameBox.minY
  };

  return {
    mode: shapeGeo ? shapeGeo.kind : 'box',
    frameBox,
    corners,
    edges,
    vertices: shapeGeo ? shapeGeo.vertices.map(v => ({ x: v.x, y: v.y })) : [],
    rotate: { x: Math.max(edgeMargin, Math.min(pageWidth - edgeMargin, cx)), y: rotateY },
    rotateAnchor,
    rotatePlacement: placeBelow ? 'bottom' : 'top'
  };
}

/**
 * Hit-testing con priorità:
 *   1. Singoli vertici (`vertex:i`)
 *   2. Maniglia rotazione (`rotate`)
 *   3. Angoli riquadro (`nw`, `ne`, `sw`, `se`)
 *   4. Lati riquadro (`n`, `s`, `e`, `w`)
 */
export function hitTestSelectionControlAtScale(point, controls, scale = 1) {
  if (!point || !controls) return null;
  const safeScale = Math.max(0.05, scale || 1);

  if (Array.isArray(controls.vertices) && controls.vertices.length > 0) {
    const vertexRadius = 13 / safeScale;
    let bestIdx = -1;
    let bestDist = vertexRadius;
    for (let i = 0; i < controls.vertices.length; i++) {
      const v = controls.vertices[i];
      const d = Math.hypot(point.x - v.x, point.y - v.y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      return `vertex:${bestIdx}`;
    }
  }

  if (controls.rotate) {
    const rotateRadius = 15 / safeScale;
    if (Math.hypot(point.x - controls.rotate.x, point.y - controls.rotate.y) < rotateRadius) {
      return 'rotate';
    }
  }

  if (controls.corners) {
    const cornerRadius = 14 / safeScale;
    let bestName = null;
    let bestDist = cornerRadius;
    for (const name of CORNER_HANDLES) {
      const c = controls.corners[name];
      if (!c) continue;
      const d = Math.hypot(point.x - c.x, point.y - c.y);
      if (d < bestDist) {
        bestDist = d;
        bestName = name;
      }
    }
    if (bestName) return bestName;
  }

  if (controls.edges) {
    const edgeRadius = 14 / safeScale;
    let bestName = null;
    let bestDist = edgeRadius;
    for (const name of EDGE_HANDLES) {
      const e = controls.edges[name];
      if (!e) continue;
      const d = Math.hypot(point.x - e.x, point.y - e.y);
      if (d < bestDist) {
        bestDist = d;
        bestName = name;
      }
    }
    if (bestName) return bestName;
  }

  return null;
}

export function isPointInSelectionDragArea(point, {
  frameBox = null,
  visualBBox = null,
  shapeGeo = null,
  scale = 1
} = {}) {
  if (!point) return false;
  const safeScale = Math.max(0.05, scale || 1);
  if (shapeGeo && shapeGeo.kind === 'line' && Array.isArray(shapeGeo.vertices) && shapeGeo.vertices.length === 2) {
    const [a, b] = shapeGeo.vertices;
    const hitRadius = 18 / safeScale;
    return distSqPointToSegment(point.x, point.y, a.x, a.y, b.x, b.y) <= hitRadius * hitRadius;
  }
  const box = frameBox || visualBBox;
  if (!box) return false;
  return point.x >= box.minX && point.x <= box.maxX && point.y >= box.minY && point.y <= box.maxY;
}

export function getOppositeCornerHandle(handle) {
  switch (handle) {
    case 'nw': return 'se';
    case 'ne': return 'sw';
    case 'sw': return 'ne';
    case 'se': return 'nw';
    default: return null;
  }
}

export function getOppositeEdgeHandle(handle) {
  switch (handle) {
    case 'n': return 's';
    case 's': return 'n';
    case 'e': return 'w';
    case 'w': return 'e';
    default: return null;
  }
}

export function normalizeSignedAngleRad(angle) {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return 0;
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Calcola la rotazione rigida attorno a `center` senza modificare dimensioni né proporzioni.
 */
export function computePureRotationDeltaAngle(center, startAngle, currentPoint, {
  snapStepDeg = 45,
  snapToleranceDeg = ROTATION_CARDINAL_SNAP_DEG
} = {}) {
  if (!center || !currentPoint) return 0;
  const rawAngle = Math.atan2(currentPoint.y - center.y, currentPoint.x - center.x);
  const delta = normalizeSignedAngleRad(rawAngle - startAngle);
  if (snapStepDeg > 0 && snapToleranceDeg > 0) {
    const stepRad = (snapStepDeg * Math.PI) / 180;
    const tolRad = (snapToleranceDeg * Math.PI) / 180;
    const nearest = Math.round(delta / stepRad) * stepRad;
    if (Math.abs(delta - nearest) <= tolRad) {
      return normalizeSignedAngleRad(nearest);
    }
  }
  return delta;
}

/**
 * Applica rotazione rigida (senza scala) ad un insieme di snapshot stroke e textbox,
 * traslando eventualmente il gruppo se tocca i bordi pagina ma preservando la forma.
 */
export function computeRotatedSelectionItems({
  strokeSnapshots = [],
  textBoxSnapshots = [],
  center,
  deltaAngle,
  measureTextBoxHeight = null,
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT
}) {
  const cos = Math.cos(deltaAngle);
  const sin = Math.sin(deltaAngle);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const rotatedStrokes = strokeSnapshots.map(snap => {
    const pts = (snap?.points || []).map(sp => {
      const dx = sp.x - center.x;
      const dy = sp.y - center.y;
      const rx = center.x + dx * cos - dy * sin;
      const ry = center.y + dx * sin + dy * cos;
      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry;
      if (ry > maxY) maxY = ry;
      return { ...sp, x: rx, y: ry };
    });
    return pts;
  });

  const rotatedTexts = textBoxSnapshots.map(stb => {
    const nextAngle = normalizeTextBoxAngle((stb.angle || 0) + deltaAngle);
    const origCx = stb.x + stb.width * 0.5;
    const origCy = stb.y + stb.height * 0.5;
    const dx = origCx - center.x;
    const dy = origCy - center.y;
    const newCx = center.x + dx * cos - dy * sin;
    const newCy = center.y + dx * sin + dy * cos;
    const h = Math.max(24, measureTextBoxHeight ? measureTextBoxHeight(stb, nextAngle) : (stb.height || 32));
    const rotatedStub = {
      x: newCx - stb.width * 0.5,
      y: newCy - h * 0.5,
      width: stb.width,
      height: h,
      angle: nextAngle
    };
    const corners = getTextBoxCorners(rotatedStub);
    for (let i = 0; i < corners.length; i++) {
      const c = corners[i];
      if (c.x < minX) minX = c.x;
      if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.y > maxY) maxY = c.y;
    }
    return {
      newCx,
      newCy,
      width: stb.width,
      height: h,
      angle: nextAngle
    };
  });

  let shiftX = 0;
  let shiftY = 0;
  if (Number.isFinite(minX)) {
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    if (spanX <= pageWidth) {
      if (minX < 0) shiftX = -minX;
      else if (maxX > pageWidth) shiftX = pageWidth - maxX;
    }
    if (spanY <= pageHeight) {
      if (minY < 0) shiftY = -minY;
      else if (maxY > pageHeight) shiftY = pageHeight - maxY;
    }
  }

  for (let i = 0; i < rotatedStrokes.length; i++) {
    const pts = rotatedStrokes[i];
    for (let j = 0; j < pts.length; j++) {
      pts[j].x = _clampPageX(pts[j].x + shiftX, pageWidth);
      pts[j].y = _clampPageY(pts[j].y + shiftY, pageHeight);
    }
  }

  const finalTexts = rotatedTexts.map(rt => {
    const absCos = Math.abs(Math.cos(rt.angle));
    const absSin = Math.abs(Math.sin(rt.angle));
    const halfSpanX = Math.min(pageWidth * 0.5, (absCos * rt.width + absSin * rt.height) * 0.5);
    const halfSpanY = Math.min(pageHeight * 0.5, (absSin * rt.width + absCos * rt.height) * 0.5);
    const clampedCx = Math.max(halfSpanX, Math.min(pageWidth - halfSpanX, rt.newCx + shiftX));
    const clampedCy = Math.max(halfSpanY, Math.min(pageHeight - halfSpanY, rt.newCy + shiftY));
    return {
      x: Math.round(clampedCx - rt.width * 0.5),
      y: Math.round(clampedCy - rt.height * 0.5),
      angle: rt.angle
    };
  });

  return {
    strokes: rotatedStrokes,
    textBoxes: finalTexts
  };
}

/**
 * Calcola il ridimensionamento proporzionale dall'angolo opposto senza introdurre rotazioni.
 */
export function computeUniformScaleFromCorner({
  pivot,
  anchor,
  targetPoint,
  strokeSnapshots = [],
  textBoxSnapshots = [],
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT,
  minSpanPx = 12
}) {
  if (!pivot || !anchor || !targetPoint) return null;
  const vx = anchor.x - pivot.x;
  const vy = anchor.y - pivot.y;
  const diagSq = vx * vx + vy * vy;
  if (diagSq < 1e-4) return null;

  const rawScale = ((targetPoint.x - pivot.x) * vx + (targetPoint.y - pivot.y) * vy) / diagSq;
  if (!Number.isFinite(rawScale)) return null;

  let minRx = Infinity;
  let maxRx = -Infinity;
  let minRy = Infinity;
  let maxRy = -Infinity;

  for (let i = 0; i < strokeSnapshots.length; i++) {
    const pts = strokeSnapshots[i]?.points || [];
    for (let j = 0; j < pts.length; j++) {
      const rx = pts[j].x - pivot.x;
      const ry = pts[j].y - pivot.y;
      if (rx < minRx) minRx = rx;
      if (rx > maxRx) maxRx = rx;
      if (ry < minRy) minRy = ry;
      if (ry > maxRy) maxRy = ry;
    }
  }
  for (let i = 0; i < textBoxSnapshots.length; i++) {
    const corners = getTextBoxCorners(textBoxSnapshots[i]);
    for (let c = 0; c < corners.length; c++) {
      const rx = corners[c].x - pivot.x;
      const ry = corners[c].y - pivot.y;
      if (rx < minRx) minRx = rx;
      if (rx > maxRx) maxRx = rx;
      if (ry < minRy) minRy = ry;
      if (ry > maxRy) maxRy = ry;
    }
  }
  if (minRx === Infinity) return null;

  const spanRx = maxRx - minRx;
  const spanRy = maxRy - minRy;
  const maxDim = Math.max(spanRx, spanRy, 1);
  const minScale = minSpanPx / maxDim;
  let maxScale = 12;
  if (spanRx > 0) maxScale = Math.min(maxScale, pageWidth / spanRx);
  if (spanRy > 0) maxScale = Math.min(maxScale, pageHeight / spanRy);

  const scale = Math.max(minScale, Math.min(maxScale, rawScale));

  const minX = pivot.x + minRx * scale;
  const maxX = pivot.x + maxRx * scale;
  const minY = pivot.y + minRy * scale;
  const maxY = pivot.y + maxRy * scale;

  let shiftX = 0;
  if (minX < 0) shiftX = -minX;
  else if (maxX > pageWidth) shiftX = pageWidth - maxX;

  let shiftY = 0;
  if (minY < 0) shiftY = -minY;
  else if (maxY > pageHeight) shiftY = pageHeight - maxY;

  const strokes = strokeSnapshots.map(snap =>
    (snap?.points || []).map(sp => ({
      ...sp,
      x: _clampPageX(pivot.x + (sp.x - pivot.x) * scale + shiftX, pageWidth),
      y: _clampPageY(pivot.y + (sp.y - pivot.y) * scale + shiftY, pageHeight)
    }))
  );

  const textBoxes = textBoxSnapshots.map(stb => {
    const origCx = stb.x + stb.width * 0.5;
    const origCy = stb.y + stb.height * 0.5;
    return {
      cx: pivot.x + (origCx - pivot.x) * scale + shiftX,
      cy: pivot.y + (origCy - pivot.y) * scale + shiftY,
      width: Math.max(80, Math.min(pageWidth - 16, Math.round(stb.width * scale))),
      fontSize: Math.max(10, Math.min(72, Math.round(stb.fontSize * scale))),
      angle: normalizeTextBoxAngle(stb.angle)
    };
  });

  return { scale, strokes, textBoxes };
}

/**
 * Calcola lo stiramento/schiacciamento mono-asse dal centro di un lato (`n`, `s`, `e`, `w`)
 * mantenendo ancorato il lato opposto e preservando la posizione sull'altro asse.
 */
export function computeAxisScaleFromEdge({
  handle,
  pivot,
  anchor,
  targetPoint,
  strokeSnapshots = [],
  textBoxSnapshots = [],
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT,
  minSpanPx = 12
}) {
  if (!pivot || !anchor || !targetPoint) return null;
  const isHorizontal = handle === 'e' || handle === 'w';
  const isVertical = handle === 'n' || handle === 's';
  if (!isHorizontal && !isVertical) return null;

  const baseSpan = isHorizontal ? (anchor.x - pivot.x) : (anchor.y - pivot.y);
  if (Math.abs(baseSpan) < 1e-4) return null;

  const rawScale = isHorizontal
    ? (targetPoint.x - pivot.x) / baseSpan
    : (targetPoint.y - pivot.y) / baseSpan;
  if (!Number.isFinite(rawScale)) return null;

  let minR = Infinity;
  let maxR = -Infinity;

  for (let i = 0; i < strokeSnapshots.length; i++) {
    const pts = strokeSnapshots[i]?.points || [];
    for (let j = 0; j < pts.length; j++) {
      const r = isHorizontal ? (pts[j].x - pivot.x) : (pts[j].y - pivot.y);
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
  }
  for (let i = 0; i < textBoxSnapshots.length; i++) {
    const corners = getTextBoxCorners(textBoxSnapshots[i]);
    for (let c = 0; c < corners.length; c++) {
      const r = isHorizontal ? (corners[c].x - pivot.x) : (corners[c].y - pivot.y);
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
  }
  if (minR === Infinity) return null;

  const span = Math.max(maxR - minR, 1);
  const maxPageAxis = isHorizontal ? pageWidth : pageHeight;
  const minScale = minSpanPx / span;
  const maxScale = Math.min(12, maxPageAxis / span);
  const axisScale = Math.max(minScale, Math.min(maxScale, rawScale));

  const scaleX = isHorizontal ? axisScale : 1;
  const scaleY = isVertical ? axisScale : 1;

  let shiftX = 0;
  let shiftY = 0;
  if (isHorizontal) {
    const minX = pivot.x + minR * axisScale;
    const maxX = pivot.x + maxR * axisScale;
    if (minX < 0) shiftX = -minX;
    else if (maxX > pageWidth) shiftX = pageWidth - maxX;
  } else {
    const minY = pivot.y + minR * axisScale;
    const maxY = pivot.y + maxR * axisScale;
    if (minY < 0) shiftY = -minY;
    else if (maxY > pageHeight) shiftY = pageHeight - maxY;
  }

  const strokes = strokeSnapshots.map(snap =>
    (snap?.points || []).map(sp => ({
      ...sp,
      x: _clampPageX(pivot.x + (sp.x - pivot.x) * scaleX + shiftX, pageWidth),
      y: _clampPageY(pivot.y + (sp.y - pivot.y) * scaleY + shiftY, pageHeight)
    }))
  );

  const textBoxes = textBoxSnapshots.map(stb => {
    const origCx = stb.x + stb.width * 0.5;
    const origCy = stb.y + stb.height * 0.5;
    return {
      cx: pivot.x + (origCx - pivot.x) * scaleX + shiftX,
      cy: pivot.y + (origCy - pivot.y) * scaleY + shiftY,
      width: isHorizontal
        ? Math.max(80, Math.min(pageWidth - 16, Math.round(stb.width * scaleX)))
        : Math.max(80, Math.min(pageWidth - 16, Math.round(stb.width))),
      fontSize: isVertical
        ? Math.max(10, Math.min(72, Math.round(stb.fontSize * scaleY)))
        : Math.max(10, Math.min(72, Math.round(stb.fontSize))),
      angle: normalizeTextBoxAngle(stb.angle)
    };
  });

  return { scaleX, scaleY, strokes, textBoxes };
}

export function getBBoxCenter(bbox) {
  if (!bbox) return null;
  return {
    x: (bbox.minX + bbox.maxX) * 0.5,
    y: (bbox.minY + bbox.maxY) * 0.5
  };
}

export function getSelectionItemsRealBBox(strokes, textBoxes) {
  return getSelectionBBoxFromItems(strokes, textBoxes, 0);
}
