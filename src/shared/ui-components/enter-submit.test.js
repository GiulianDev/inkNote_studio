import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isEnterConfirmKeyEvent,
  isEnterConfirmBeforeInputEvent,
  bindSingleLineEnterSubmit
} from './enter-submit.js';

function createEventTargetStub() {
  const listeners = new Map();
  return {
    dataset: {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, extra = {}) {
      let defaultPrevented = false;
      let propagationStopped = false;
      const event = {
        type,
        ...extra,
        preventDefault() { defaultPrevented = true; },
        stopPropagation() { propagationStopped = true; }
      };
      for (const fn of (listeners.get(type) || [])) {
        fn(event);
      }
      return { defaultPrevented, propagationStopped, event };
    }
  };
}

test('isEnterConfirmKeyEvent recognizes Enter variants including composing/IME fallback', () => {
  assert.equal(isEnterConfirmKeyEvent({ key: 'Enter' }), true);
  assert.equal(isEnterConfirmKeyEvent({ key: 'Enter', isComposing: true }), true);
  assert.equal(isEnterConfirmKeyEvent({ code: 'NumpadEnter', key: '' }), true);
  assert.equal(isEnterConfirmKeyEvent({ key: '\r' }), true);
  assert.equal(isEnterConfirmKeyEvent({ key: '\n' }), true);
  assert.equal(isEnterConfirmKeyEvent({ key: 'Unidentified', keyCode: 13 }), true);
  assert.equal(isEnterConfirmKeyEvent({ key: '', which: 13 }), true);
});

test('isEnterConfirmKeyEvent ignores non-Enter keys, modifier chords, and CJK Process 229', () => {
  assert.equal(isEnterConfirmKeyEvent(null), false);
  assert.equal(isEnterConfirmKeyEvent({ key: 'a', keyCode: 65 }), false);
  assert.equal(isEnterConfirmKeyEvent({ key: 'Enter', altKey: true }), false);
  assert.equal(isEnterConfirmKeyEvent({ key: 'Enter', ctrlKey: true }), false);
  assert.equal(isEnterConfirmKeyEvent({ key: 'Enter', metaKey: true }), false);
  assert.equal(isEnterConfirmKeyEvent({ key: 'Process', keyCode: 229 }), false);
  assert.equal(isEnterConfirmKeyEvent({ key: 'Enter', keyCode: 229 }), false);
});

test('isEnterConfirmBeforeInputEvent matches line break and paragraph insertion only', () => {
  assert.equal(isEnterConfirmBeforeInputEvent({ inputType: 'insertLineBreak' }), true);
  assert.equal(isEnterConfirmBeforeInputEvent({ inputType: 'insertParagraph' }), true);
  assert.equal(isEnterConfirmBeforeInputEvent({ inputType: 'insertText' }), false);
  assert.equal(isEnterConfirmBeforeInputEvent(null), false);
});

test('bindSingleLineEnterSubmit deduplicates one event turn and allows immediate retry on next turn', async () => {
  const input = createEventTargetStub();
  const form = createEventTargetStub();
  let submitCount = 0;

  const unbind = bindSingleLineEnterSubmit({
    input,
    form,
    onSubmit: () => { submitCount += 1; }
  });

  // Predictive / composing Enter triggers once and ignores follow-up keypress, beforeinput, and form submit in same turn
  const kd = input.dispatch('keydown', { key: 'Enter', isComposing: true });
  const kp = input.dispatch('keypress', { key: 'Enter', keyCode: 13 });
  const bi = input.dispatch('beforeinput', { inputType: 'insertLineBreak' });
  const fs = form.dispatch('submit');
  assert.equal(kd.defaultPrevented, true);
  assert.equal(kp.defaultPrevented, true);
  assert.equal(bi.defaultPrevented, true);
  assert.equal(fs.defaultPrevented, true);
  assert.equal(submitCount, 1);

  await new Promise((resolve) => setTimeout(resolve, 10));

  // Subsequent explicit submit in next turn succeeds
  form.dispatch('submit');
  assert.equal(submitCount, 2);

  await new Promise((resolve) => setTimeout(resolve, 10));

  // Subsequent Android IME Unidentified keyCode 13 succeeds even shortly after
  const ime = input.dispatch('keydown', { key: 'Unidentified', keyCode: 13 });
  assert.equal(ime.defaultPrevented, true);
  assert.equal(submitCount, 3);

  unbind();
  await new Promise((resolve) => setTimeout(resolve, 10));
  input.dispatch('keydown', { key: 'Enter' });
  form.dispatch('submit');
  assert.equal(submitCount, 3);
});
