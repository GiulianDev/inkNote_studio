import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveClipboardPasteOffset,
  computeCenterPasteDelta,
  resolveFloatingSelectionBarMode,
  resolvePinnedPasteBarAnchor,
  clampPinnedPasteBarPosition,
  DEFAULT_PASTE_STEP_PX
} from './selection-clipboard.js';

describe('selection-clipboard helpers', () => {
  it('offsets first copy-paste on the same page, resets to zero on cut or different page, and cascades per target page', () => {
    // Copia su pageA -> incolla subito su pageA -> offset +20
    const sameCopy1 = resolveClipboardPasteOffset({
      sourcePageId: 'pageA',
      lastTargetPageId: null,
      targetPageId: 'pageA',
      targetPasteCount: 0,
      wasCut: false
    });
    assert.deepEqual(sameCopy1, {
      dx: DEFAULT_PASTE_STEP_PX,
      dy: DEFAULT_PASTE_STEP_PX,
      nextTargetPasteCount: 2,
      nextLastTargetPageId: 'pageA'
    });

    // Secondo incolla su pageA -> offset +40
    const sameCopy2 = resolveClipboardPasteOffset({
      sourcePageId: 'pageA',
      lastTargetPageId: sameCopy1.nextLastTargetPageId,
      targetPageId: 'pageA',
      targetPasteCount: sameCopy1.nextTargetPasteCount,
      wasCut: false
    });
    assert.deepEqual(sameCopy2, {
      dx: DEFAULT_PASTE_STEP_PX * 2,
      dy: DEFAULT_PASTE_STEP_PX * 2,
      nextTargetPasteCount: 3,
      nextLastTargetPageId: 'pageA'
    });

    // Copia su pageA -> incolla su pageB -> offset 0
    const cross1 = resolveClipboardPasteOffset({
      sourcePageId: 'pageA',
      lastTargetPageId: null,
      targetPageId: 'pageB',
      targetPasteCount: 0,
      wasCut: false
    });
    assert.deepEqual(cross1, {
      dx: 0,
      dy: 0,
      nextTargetPasteCount: 1,
      nextLastTargetPageId: 'pageB'
    });

    // Secondo incolla su pageB -> offset +20
    const cross2 = resolveClipboardPasteOffset({
      sourcePageId: 'pageA',
      lastTargetPageId: cross1.nextLastTargetPageId,
      targetPageId: 'pageB',
      targetPasteCount: cross1.nextTargetPasteCount,
      wasCut: false
    });
    assert.deepEqual(cross2, {
      dx: DEFAULT_PASTE_STEP_PX,
      dy: DEFAULT_PASTE_STEP_PX,
      nextTargetPasteCount: 2,
      nextLastTargetPageId: 'pageB'
    });

    // Taglia su pageA -> primo incolla su pageA -> offset 0
    const cutSame1 = resolveClipboardPasteOffset({
      sourcePageId: 'pageA',
      lastTargetPageId: null,
      targetPageId: 'pageA',
      targetPasteCount: 0,
      wasCut: true
    });
    assert.deepEqual(cutSame1, {
      dx: 0,
      dy: 0,
      nextTargetPasteCount: 1,
      nextLastTargetPageId: 'pageA'
    });
  });

  it('centers pasted items on requested canvas point and clamps cleanly inside page bounds', () => {
    const centered = computeCenterPasteDelta({
      bbox: { minX: 100, maxX: 200, minY: 100, maxY: 180 },
      atPoint: { x: 400, y: 500 },
      pageWidth: 794,
      pageHeight: 1123,
      margin: 8
    });
    assert.deepEqual(centered, { dx: 250, dy: 360 });

    const clampedNearCorner = computeCenterPasteDelta({
      bbox: { minX: 100, maxX: 220, minY: 200, maxY: 300 },
      atPoint: { x: 10, y: 10 },
      pageWidth: 794,
      pageHeight: 1123,
      margin: 8
    });
    // minX 100 + dx >= 8 => dx = -92; minY 200 + dy >= 8 => dy = -192
    assert.deepEqual(clampedNearCorner, { dx: -92, dy: -192 });
  });

  it('resolves floating selection bar mode accurately across selection, pinned-paste, and hidden states', () => {
    assert.equal(resolveFloatingSelectionBarMode({ hasSelection: true, pinnedPaste: false, hasClipboard: false }), 'selection');
    assert.equal(resolveFloatingSelectionBarMode({ hasSelection: true, pinnedPaste: true, hasClipboard: true }), 'selection');
    assert.equal(resolveFloatingSelectionBarMode({ hasSelection: false, pinnedPaste: true, hasClipboard: true }), 'paste-pinned');
    assert.equal(resolveFloatingSelectionBarMode({ hasSelection: false, pinnedPaste: true, hasClipboard: false }), 'hidden');
    assert.equal(resolveFloatingSelectionBarMode({ hasSelection: false, pinnedPaste: false, hasClipboard: true }), 'hidden');
  });

  it('preserves horizontal center of previous menu rect and clamps pinned paste bar safely under header/toolbar', () => {
    const vp = { left: 0, top: 0, width: 1440, height: 900 };
    const anchor = resolvePinnedPasteBarAnchor({
      prevMenuRect: { left: 500, top: 180, width: 380, height: 46 },
      menuWidth: 130,
      menuHeight: 46,
      viewportRect: vp,
      minTop: 72,
      margin: 12
    });
    // prevCenterX = 500 + 190 = 690 => 690 - 65 = 625
    assert.deepEqual(anchor, { x: 625, y: 180 });

    // Se prima il menu era appena sopra un nuovo minTop (es. barra espansa con hover), viene spinto sotto minTop
    const clampedWhenToolbarExpands = clampPinnedPasteBarPosition({
      anchor: { x: 625, y: 80 },
      menuWidth: 130,
      menuHeight: 46,
      viewportRect: vp,
      minTop: 128,
      margin: 12
    });
    assert.deepEqual(clampedWhenToolbarExpands, { left: 625, top: 128 });

    // Se la barra non era visibile al momento di Ctrl+C/X, centra in alto sotto minTop
    const fallback = resolvePinnedPasteBarAnchor({
      prevMenuRect: null,
      menuWidth: 130,
      menuHeight: 46,
      viewportRect: vp,
      minTop: 72,
      margin: 12
    });
    assert.deepEqual(fallback, { x: 655, y: 84 });
  });
});
