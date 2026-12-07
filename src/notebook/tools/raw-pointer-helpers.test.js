import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  shouldUseRawPointerUpdate,
  extractPointerEventsBatch,
  markRawPointerUpdateProcessed,
  filterUnseenPointerMoveEvents
} from './raw-pointer-helpers.js';

describe('raw-pointer-helpers (pointerrawupdate vs pointermove)', () => {
  it('enables pointerrawupdate only when supported by profile and window', () => {
    const desktop = { family: 'desktop', input: { useRawPointerUpdate: true } };
    const ios = { family: 'ios', input: {} };

    assert.equal(shouldUseRawPointerUpdate(desktop, { onpointerrawupdate: null }), true);
    assert.equal(shouldUseRawPointerUpdate(desktop, {}), false);
    assert.equal(shouldUseRawPointerUpdate(ios, { onpointerrawupdate: null }), false);
    assert.equal(shouldUseRawPointerUpdate(desktop, null), false);
  });

  it('extracts coalesced events or falls back to single event cleanly', () => {
    const c1 = { clientX: 1 };
    const c2 = { clientX: 2 };
    assert.deepEqual(extractPointerEventsBatch({ getCoalescedEvents: () => [c1, c2] }), [c1, c2]);

    const plain = { clientX: 5, getCoalescedEvents: () => [] };
    assert.deepEqual(extractPointerEventsBatch(plain), [plain]);
    assert.deepEqual(extractPointerEventsBatch(null), []);
  });

  it('deduplicates pointermove samples already ingested by pointerrawupdate without losing newer ones', () => {
    const stroke = { points: [] };
    const rawBatch = [
      { clientX: 10, timeStamp: 100.2 },
      { clientX: 14, timeStamp: 104.5 }
    ];

    // Before any raw update is seen, pointermove passes everything through untouched
    assert.deepEqual(filterUnseenPointerMoveEvents(rawBatch, stroke), rawBatch);

    markRawPointerUpdateProcessed(stroke, rawBatch, { timeStamp: 104.5 });
    assert.equal(stroke._sawRawPointerUpdate, true);
    assert.equal(stroke._lastRawTimeStamp, 104.5);

    const frameMoveBatch = [
      { clientX: 10, timeStamp: 100.2 },
      { clientX: 14, timeStamp: 104.5 },
      { clientX: 19, timeStamp: 108.9 }
    ];
    const remaining = filterUnseenPointerMoveEvents(frameMoveBatch, stroke);
    assert.deepEqual(remaining, [{ clientX: 19, timeStamp: 108.9 }]);

    // If all frame events were already handled via raw updates, nothing is re-queued
    assert.deepEqual(filterUnseenPointerMoveEvents(rawBatch, stroke), []);
  });
});
