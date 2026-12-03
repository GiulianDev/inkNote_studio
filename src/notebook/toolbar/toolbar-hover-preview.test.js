import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHoverPreviewChannel,
  isHoverPreviewPointerEvent,
  resolveConfigPopoverTargetTool,
  resolveToolToActivateOnPopoverEdit,
  HOVER_PREVIEW_PHASES,
  DEFAULT_HOVER_PREVIEW_BRIDGE_MS,
  DEFAULT_PEN_HOVER_COOLDOWN_MS,
  shouldAllowHoverPreviewAfterStroke,
  canAutoCloseHoverPopover
} from './toolbar-hover-preview.js';

function createFakeClock(initialMs = 1000) {
  let timeMs = initialMs;
  let nextId = 1;
  const timers = new Map();

  return {
    now: () => timeMs,
    scheduleTimer: (fn, delay) => {
      const id = nextId++;
      timers.set(id, { fn, triggerAt: timeMs + delay });
      return id;
    },
    cancelTimer: (id) => {
      timers.delete(id);
    },
    advanceBy: (ms) => {
      const target = timeMs + ms;
      while (true) {
        let earliest = null;
        for (const [id, entry] of timers.entries()) {
          if (entry.triggerAt <= target && (!earliest || entry.triggerAt < earliest.triggerAt)) {
            earliest = { id, ...entry };
          }
        }
        if (!earliest) break;
        timeMs = earliest.triggerAt;
        timers.delete(earliest.id);
        earliest.fn();
      }
      timeMs = target;
    },
    activeTimerCount: () => timers.size
  };
}

test('isHoverPreviewPointerEvent allows mouse and unpressed pen only when autoHideDock is enabled and not dragging', () => {
  assert.equal(isHoverPreviewPointerEvent({ pointerType: 'mouse', buttons: 0 }, { enabled: true }), true);
  assert.equal(isHoverPreviewPointerEvent({ pointerType: 'pen', buttons: 0 }, { enabled: true }), true);
  assert.equal(isHoverPreviewPointerEvent({ pointerType: 'pen' }, { enabled: true }), true);

  // Ignora touch, click-drag, disabilitato o drag attivo
  assert.equal(isHoverPreviewPointerEvent({ pointerType: 'touch', buttons: 0 }, { enabled: true }), false);
  assert.equal(isHoverPreviewPointerEvent({ pointerType: 'mouse', buttons: 1 }, { enabled: true }), false);
  assert.equal(isHoverPreviewPointerEvent({ pointerType: 'pen', buttons: 1 }, { enabled: true }), false);
  assert.equal(isHoverPreviewPointerEvent({ pointerType: 'mouse', buttons: 0 }, { enabled: false }), false);
  assert.equal(isHoverPreviewPointerEvent({ pointerType: 'pen', buttons: 0 }, { enabled: true, isDragging: true }), false);
});

test('hovering trigger opens preview, moving into target commits like click, and leaving before entering target dismisses', () => {
  const clock = createFakeClock();
  const log = [];
  const channel = createHoverPreviewChannel({
    bridgeDelayMs: DEFAULT_HOVER_PREVIEW_BRIDGE_MS,
    onPreview: (key) => log.push(['preview', key]),
    onCommit: (key) => log.push(['commit', key]),
    onDismiss: (key) => log.push(['dismiss', key]),
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  // 1. Hover su trigger -> preview immediata
  channel.enterTrigger('text');
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.PREVIEW);
  assert.equal(channel.getActiveKey(), 'text');
  assert.deepEqual(log, [['preview', 'text']]);

  // 2. Uscita dal trigger senza entrare nel target -> chiude dopo bridge delay
  channel.leaveTrigger('text');
  clock.advanceBy(DEFAULT_HOVER_PREVIEW_BRIDGE_MS - 1);
  assert.equal(channel.isPreviewing(), true);
  clock.advanceBy(1);
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.IDLE);
  assert.deepEqual(log, [['preview', 'text'], ['dismiss', 'text']]);

  // 3. Nuova preview, transito sul ponte ed ingresso sul target -> commit
  channel.enterTrigger('selection');
  channel.leaveTrigger('selection');
  clock.advanceBy(40);
  const res = channel.enterTarget();
  assert.deepEqual(res, { committed: true, key: 'selection' });
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.COMMITTED);
  assert.equal(clock.activeTimerCount(), 0);

  // Uscire dal target dopo il commit non chiude (resta aperto come da click)
  channel.leaveTarget();
  clock.advanceBy(500);
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.COMMITTED);
  assert.deepEqual(log, [
    ['preview', 'text'],
    ['dismiss', 'text'],
    ['preview', 'selection'],
    ['commit', 'selection']
  ]);
});

test('switching hover between triggers updates preview without dismissing', () => {
  const clock = createFakeClock();
  const log = [];
  const channel = createHoverPreviewChannel({
    bridgeDelayMs: 140,
    onPreview: (key) => log.push(['preview', key]),
    onCommit: (key) => log.push(['commit', key]),
    onDismiss: (key) => log.push(['dismiss', key]),
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  channel.enterTrigger('pencil');
  channel.leaveTrigger('pencil');
  clock.advanceBy(50);
  channel.enterTrigger('pen');
  clock.advanceBy(300);

  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.PREVIEW);
  assert.equal(channel.getActiveKey(), 'pen');
  assert.deepEqual(log, [
    ['preview', 'pencil'],
    ['preview', 'pen']
  ]);

  // Hover su altro trigger mentre uno precedente era committed -> apre nuova preview
  channel.enterTarget();
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.COMMITTED);
  channel.enterTrigger('highlighter');
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.PREVIEW);
  assert.equal(channel.getActiveKey(), 'highlighter');
});

test('suppressUntilLeave prevents immediate re-preview after click collapse until pointer leaves trigger', () => {
  const clock = createFakeClock();
  const log = [];
  const channel = createHoverPreviewChannel({
    bridgeDelayMs: 140,
    onPreview: (key) => log.push(['preview', key]),
    onCommit: (key) => log.push(['commit', key]),
    onDismiss: (key) => log.push(['dismiss', key]),
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  channel.suppressUntilLeave('writing');
  const blocked = channel.enterTrigger('writing');
  assert.equal(blocked.changed, false);
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.IDLE);
  assert.deepEqual(log, []);

  // Dopo leaveTrigger il blocco si azzera e un nuovo ingresso funziona
  channel.leaveTrigger('writing');
  const resumed = channel.enterTrigger('writing');
  assert.equal(resumed.changed, true);
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.PREVIEW);
  assert.deepEqual(log, [['preview', 'writing']]);
});

test('dismissNow cancels pending timers and notifies only when preview was active', () => {
  const clock = createFakeClock();
  const log = [];
  const channel = createHoverPreviewChannel({
    bridgeDelayMs: 140,
    onPreview: (key) => log.push(['preview', key]),
    onCommit: (key) => log.push(['commit', key]),
    onDismiss: (key) => log.push(['dismiss', key]),
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  assert.equal(channel.dismissNow(), false);
  channel.enterTrigger('shapes');
  assert.equal(channel.dismissNow(), true);
  assert.equal(channel.dismissNow(), false);
  clock.advanceBy(500);
  assert.deepEqual(log, [
    ['preview', 'shapes'],
    ['dismiss', 'shapes']
  ]);
});

test('leaveTrigger for a different key does not dismiss current preview, and commit preserves state after leaveTarget', () => {
  const clock = createFakeClock();
  const log = [];
  const channel = createHoverPreviewChannel({
    bridgeDelayMs: 140,
    onPreview: (key) => log.push(['preview', key]),
    onCommit: (key) => log.push(['commit', key]),
    onDismiss: (key) => log.push(['dismiss', key]),
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  channel.enterTrigger('pencil');
  channel.leaveTrigger('marker');
  clock.advanceBy(300);
  assert.equal(channel.isPreviewing(), true);
  assert.equal(channel.getActiveKey(), 'pencil');

  channel.enterTarget();
  assert.equal(channel.isCommitted(), true);
  channel.leaveTarget();
  clock.advanceBy(300);
  assert.equal(channel.isCommitted(), true);
  assert.deepEqual(log, [
    ['preview', 'pencil'],
    ['commit', 'pencil']
  ]);
});

test('closeAfterCommitOnLeave closes committed menu on leave when unpinned, respects canAutoClose and scheduleCloseCheck, and preserves pinned menus', () => {
  const clock = createFakeClock();
  const log = [];
  let allowClose = true;
  const channel = createHoverPreviewChannel({
    bridgeDelayMs: 140,
    closeAfterCommitOnLeave: true,
    canAutoClose: () => allowClose,
    onPreview: (key) => log.push(['preview', key]),
    onCommit: (key) => log.push(['commit', key]),
    onDismiss: (key) => log.push(['dismiss', key]),
    onCommitLeave: (key) => log.push(['commitLeave', key]),
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  // Hover -> commit -> uscita dal target -> chiude dopo bridgeDelayMs
  channel.enterTrigger('shapes');
  channel.enterTarget();
  assert.equal(channel.isCommitted(), true);
  assert.equal(channel.isPinned(), false);

  channel.leaveTarget();
  clock.advanceBy(139);
  assert.equal(channel.isCommitted(), true);
  clock.advanceBy(1);
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.IDLE);
  assert.deepEqual(log, [
    ['preview', 'shapes'],
    ['commit', 'shapes'],
    ['commitLeave', 'shapes']
  ]);

  // Drag attivo / canAutoClose = false blocca la chiusura finché scheduleCloseCheck non la riesegue
  channel.enterTrigger('pencil');
  channel.enterTarget();
  allowClose = false;
  channel.leaveTarget();
  clock.advanceBy(300);
  assert.equal(channel.isCommitted(), true);

  allowClose = true;
  channel.scheduleCloseCheck();
  clock.advanceBy(140);
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.IDLE);
  assert.deepEqual(log.slice(3), [
    ['preview', 'pencil'],
    ['commit', 'pencil'],
    ['commitLeave', 'pencil']
  ]);

  // Menu pinnato esplicitamente (pin: true) resta aperto al leave
  channel.markCommitted('writing', { inTrigger: true, pin: true });
  assert.equal(channel.isPinned(), true);
  channel.leaveTrigger('writing');
  clock.advanceBy(300);
  assert.equal(channel.isCommitted(), true);

  // Menu unpinned (pin: false) si chiude al leave
  channel.markCommitted('writing', { inTrigger: false, pin: false });
  channel.leaveTarget();
  clock.advanceBy(140);
  assert.equal(channel.getPhase(), HOVER_PREVIEW_PHASES.IDLE);
});

test('resolveConfigPopoverTargetTool routes config updates to the popover tool', () => {
  const writingTools = ['pen', 'pencil', 'marker', 'highlighter'];

  assert.equal(
    resolveConfigPopoverTargetTool({ openForTool: 'marker', activeTool: 'eraser', writingTools }),
    'marker'
  );
  assert.equal(
    resolveConfigPopoverTargetTool({ openForTool: 'pencil', activeTool: 'marker', writingTools }),
    'pencil'
  );
  assert.equal(
    resolveConfigPopoverTargetTool({ openForTool: 'eraser', activeTool: 'marker', writingTools }),
    'marker'
  );
  assert.equal(
    resolveConfigPopoverTargetTool({ openForTool: null, activeTool: 'highlighter', writingTools }),
    'highlighter'
  );
});

test('resolveToolToActivateOnPopoverEdit selects the popover tool only when different from activeTool', () => {
  const stationeryTools = ['marker', 'pencil', 'pen', 'highlighter', 'eraser'];

  // Hover su Penna mentre è selezionata la Gomma -> attiva la Penna
  assert.equal(
    resolveToolToActivateOnPopoverEdit({ openForTool: 'marker', activeTool: 'eraser', stationeryTools }),
    'marker'
  );
  // Hover su Gomma mentre è selezionato uno strumento di scrittura o testo/lazo -> attiva la Gomma
  assert.equal(
    resolveToolToActivateOnPopoverEdit({ openForTool: 'eraser', activeTool: 'marker', stationeryTools }),
    'eraser'
  );
  assert.equal(
    resolveToolToActivateOnPopoverEdit({ openForTool: 'pen', activeTool: 'text', stationeryTools }),
    'pen'
  );
  // Stesso strumento già attivo -> nessun cambio superfluo
  assert.equal(
    resolveToolToActivateOnPopoverEdit({ openForTool: 'marker', activeTool: 'marker', stationeryTools }),
    null
  );
  // Popover chiuso o strumento non valido -> nessun cambio
  assert.equal(
    resolveToolToActivateOnPopoverEdit({ openForTool: null, activeTool: 'eraser', stationeryTools }),
    null
  );
  assert.equal(
    resolveToolToActivateOnPopoverEdit({ openForTool: 'lasso', activeTool: 'eraser', stationeryTools }),
    null
  );
});

test('DEFAULT_HOVER_PREVIEW_BRIDGE_MS is 300ms and post-stroke pen cooldown blocks accidental proximity flash', () => {
  assert.equal(DEFAULT_HOVER_PREVIEW_BRIDGE_MS, 300);
  assert.equal(DEFAULT_PEN_HOVER_COOLDOWN_MS, 320);

  // Immediately after lifting pen (at +100ms), pen proximity hover is blocked
  assert.equal(
    shouldAllowHoverPreviewAfterStroke({ pointerType: 'pen', nowMs: 1100, lastStrokeEndMs: 1000 }),
    false
  );
  // Once cooldown expires, pen hover preview resumes
  assert.equal(
    shouldAllowHoverPreviewAfterStroke({ pointerType: 'pen', nowMs: 1320, lastStrokeEndMs: 1000 }),
    true
  );
  // Mouse hover is never delayed by pen stroke cooldown
  assert.equal(
    shouldAllowHoverPreviewAfterStroke({ pointerType: 'mouse', nowMs: 1050, lastStrokeEndMs: 1000 }),
    true
  );
  // First hover with no prior pen stroke is allowed
  assert.equal(
    shouldAllowHoverPreviewAfterStroke({ pointerType: 'pen', nowMs: 150, lastStrokeEndMs: 0 }),
    true
  );
});

test('canAutoCloseHoverPopover blocks auto-close while pointer is down, select dropdown is open, or color input is active', () => {
  assert.equal(canAutoCloseHoverPopover({}), true);
  assert.equal(canAutoCloseHoverPopover({ pointerDown: false, selectOpen: false, activeTagName: 'SELECT' }), true);
  assert.equal(canAutoCloseHoverPopover({ pointerDown: true }), false);
  assert.equal(canAutoCloseHoverPopover({ selectOpen: true }), false);
  assert.equal(canAutoCloseHoverPopover({ activeTagName: 'INPUT', activeInputType: 'color' }), false);
  assert.equal(canAutoCloseHoverPopover({ activeTagName: 'INPUT', activeInputType: 'range' }), true);
});


