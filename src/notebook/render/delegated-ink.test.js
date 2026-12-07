import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  isDelegatedInkSupported,
  shouldUseDelegatedInk,
  resolveDelegatedInkStyle,
  acquireDelegatedInkPresenter,
  updateDelegatedInkTrail,
  invalidateDelegatedInkPresenter
} from './delegated-ink.js';
import { PAGE_WIDTH } from './canvas-helpers.js';

describe('delegated-ink (navigator.ink.requestPresenter)', () => {
  it('detects navigator.ink support safely across runtimes', () => {
    assert.equal(isDelegatedInkSupported(null), false);
    assert.equal(isDelegatedInkSupported({}), false);
    assert.equal(isDelegatedInkSupported({ ink: {} }), false);
    assert.equal(isDelegatedInkSupported({ ink: { requestPresenter() {} } }), true);
  });

  it('enables delegated ink only for active desktop pen strokes without lazyString/scribble/shape/pan', () => {
    const mockNav = { ink: { requestPresenter() {} } };
    const desktop = { family: 'desktop', input: { useDelegatedInk: true } };
    const ios = { family: 'ios', input: {} };
    const penStroke = { tool: 'marker', stabilization: 0, lazyString: false };

    assert.equal(shouldUseDelegatedInk({
      stroke: penStroke,
      pointerType: 'pen',
      profile: desktop,
      nav: mockNav
    }), true);

    assert.equal(shouldUseDelegatedInk({
      stroke: { tool: 'pen', stabilization: 0, lazyString: false },
      pointerType: 'pen',
      profile: desktop,
      nav: mockNav
    }), true);

    assert.equal(shouldUseDelegatedInk({
      stroke: { tool: 'marker', stabilization: 0.30, lazyString: false },
      pointerType: 'pen',
      profile: desktop,
      nav: mockNav
    }), true);

    // Must stay off for pencil/highlighter, mouse/touch, lazyString, scribble, pendingShape, panning, non-desktop
    assert.equal(shouldUseDelegatedInk({
      stroke: { tool: 'pencil', stabilization: 0, lazyString: false },
      pointerType: 'pen',
      profile: desktop,
      nav: mockNav
    }), false);
    assert.equal(shouldUseDelegatedInk({
      stroke: { tool: 'highlighter', stabilization: 0, lazyString: false },
      pointerType: 'pen',
      profile: desktop,
      nav: mockNav
    }), false);
    assert.equal(shouldUseDelegatedInk({
      enabled: false,
      stroke: penStroke,
      pointerType: 'pen',
      profile: desktop,
      nav: mockNav
    }), false);

    assert.equal(shouldUseDelegatedInk({
      stroke: penStroke,
      pointerType: 'mouse',
      profile: desktop,
      nav: mockNav
    }), false);
    assert.equal(shouldUseDelegatedInk({
      stroke: { tool: 'marker', stabilization: 0.30, lazyString: true },
      pointerType: 'pen',
      profile: desktop,
      nav: mockNav
    }), false);
    assert.equal(shouldUseDelegatedInk({
      stroke: penStroke,
      pointerType: 'pen',
      scribbleMode: true,
      profile: desktop,
      nav: mockNav
    }), false);
    assert.equal(shouldUseDelegatedInk({
      stroke: penStroke,
      pointerType: 'pen',
      pendingShape: { type: 'line' },
      profile: desktop,
      nav: mockNav
    }), false);
    assert.equal(shouldUseDelegatedInk({
      stroke: penStroke,
      pointerType: 'pen',
      profile: ios,
      nav: mockNav
    }), false);
  });

  it('resolves CSS color (including dark paper inversion & alpha) and zoom-scaled diameter', () => {
    const markerStyle = resolveDelegatedInkStyle({
      stroke: { tool: 'marker', color: '#000000', opacity: 0.9 },
      strokeWidthPagePx: 3,
      rect: { width: PAGE_WIDTH * 2 },
      paperDark: false
    });
    assert.equal(markerStyle.color, 'rgba(0, 0, 0, 0.9)');
    assert.equal(markerStyle.diameter, 6);

    const darkPaperStyle = resolveDelegatedInkStyle({
      stroke: { tool: 'pen', color: '#000000', opacity: 1.0 },
      strokeWidthPagePx: 2.5,
      rect: { width: PAGE_WIDTH },
      paperDark: true
    });
    assert.equal(darkPaperStyle.color, '#FFFFFF');
    assert.equal(darkPaperStyle.diameter, 2.5);

    const pencilStyle = resolveDelegatedInkStyle({
      stroke: { tool: 'pencil', color: '#2563EB', opacity: 1.0 },
      strokeWidthPagePx: 0.2,
      rect: { width: PAGE_WIDTH },
      paperDark: false
    });
    assert.equal(pencilStyle.color, 'rgba(37, 99, 235, 0.55)');
    assert.equal(pencilStyle.diameter, 0.5);
  });

  it('acquires presenter lazily, submits trusted events, and falls back gracefully on errors or detach', async () => {
    const calls = [];
    const presenter = {
      updateInkTrailStartPoint(ev, style) {
        calls.push({ ev, style });
      }
    };
    let reqCount = 0;
    const nav = {
      ink: {
        async requestPresenter() {
          reqCount++;
          return presenter;
        }
      }
    };
    const overlayCanvas = { isConnected: true };
    const area = { isConnected: true };
    const pageData = { wrapper: area, overlayCanvas };
    const stroke = { tool: 'marker', color: '#000000', opacity: 0.9 };
    const trustedEvt = { isTrusted: true, pointerType: 'pen', clientX: 120, clientY: 200 };

    // First call triggers async acquisition and uses software prediction fallback cleanly
    const first = updateDelegatedInkTrail(pageData, trustedEvt, {
      stroke,
      strokeWidthPagePx: 3,
      rect: { width: PAGE_WIDTH },
      paperDark: false,
      nav
    });
    assert.equal(first.presented, false);
    assert.equal(first.fallbackToSoftware, true);
    assert.equal(reqCount, 1);

    await pageData._inkPresenterState.promise;

    // Untrusted synthetic events must never be passed to OS presenter when requireTrusted=true
    const untrusted = updateDelegatedInkTrail(pageData, { isTrusted: false }, {
      stroke,
      strokeWidthPagePx: 3,
      rect: { width: PAGE_WIDTH },
      nav
    });
    assert.equal(untrusted.presented, false);
    assert.equal(calls.length, 0);

    // Subsequent trusted events hit the cached presenter immediately (zero extra requestPresenter calls)
    const second = updateDelegatedInkTrail(pageData, trustedEvt, {
      stroke,
      strokeWidthPagePx: 3,
      rect: { width: PAGE_WIDTH * 1.5 },
      nav
    });
    assert.equal(second.presented, true);
    assert.equal(second.fallbackToSoftware, false);
    assert.equal(reqCount, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].ev, trustedEvt);
    assert.deepEqual(calls[0].style, { color: 'rgba(0, 0, 0, 0.9)', diameter: 4.5 });

    // Presenter throwing invalidates cached state and falls back cleanly
    presenter.updateInkTrailStartPoint = () => {
      throw new Error('presentation area detached');
    };
    const errored = updateDelegatedInkTrail(pageData, trustedEvt, {
      stroke,
      strokeWidthPagePx: 3,
      rect: { width: PAGE_WIDTH },
      nav
    });
    assert.equal(errored.presented, false);
    assert.equal(errored.fallbackToSoftware, true);
    assert.equal(pageData._inkPresenterState, null);

    // Explicit invalidation works even on null/empty objects
    invalidateDelegatedInkPresenter(null);
    assert.equal(acquireDelegatedInkPresenter(pageData, { isConnected: false }, nav), null);
  });
});
