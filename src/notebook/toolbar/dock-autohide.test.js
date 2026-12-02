import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDockAutoHideController,
  DOCK_BUFFER_STATES,
  DEFAULT_WRITING_INACTIVITY_MS,
  resolveSecondaryToolbarMenuAction,
  shouldKeepSecondaryToolbarCollapsedOnAutoHide
} from './dock-autohide.js';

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

test('stays idle and visible when disabled', () => {
  const events = [];
  const clock = createFakeClock();
  const ctrl = createDockAutoHideController({
    enabled: false,
    onVisibilityChange: (hidden) => events.push(hidden),
    now: clock.now,
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  assert.equal(ctrl.beginWriting(), false);
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.IDLE);
  assert.equal(ctrl.isHidden(), false);
  assert.deepEqual(events, []);
});

test('buffers across natural writing pauses without flickering', () => {
  const events = [];
  const clock = createFakeClock();
  const ctrl = createDockAutoHideController({
    inactivityDelayMs: DEFAULT_WRITING_INACTIVITY_MS,
    enabled: true,
    onVisibilityChange: (hidden) => events.push(hidden),
    now: clock.now,
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  // Stroke 1
  ctrl.beginWriting();
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.WRITING);
  assert.equal(ctrl.isHidden(), true);

  clock.advanceBy(250);
  ctrl.endWriting();
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.BUFFERING);
  assert.equal(ctrl.isHidden(), true);

  // Natural pause between letters/words (900ms < 1200ms)
  clock.advanceBy(900);
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.BUFFERING);
  assert.equal(ctrl.isHidden(), true);
  assert.deepEqual(events, [true]);

  // Stroke 2 restarts writing cleanly with zero reveal flicker
  ctrl.beginWriting();
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.WRITING);
  assert.equal(clock.activeTimerCount(), 0);
  clock.advanceBy(180);
  ctrl.endWriting();

  // Pause 1ms short of threshold -> still hidden in buffering state
  clock.advanceBy(DEFAULT_WRITING_INACTIVITY_MS - 1);
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.BUFFERING);
  assert.equal(ctrl.isHidden(), true);
  assert.deepEqual(events, [true]);

  // Consistent inactivity threshold reached -> transitions to idle and reveals once
  clock.advanceBy(1);
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.IDLE);
  assert.equal(ctrl.isHidden(), false);
  assert.deepEqual(events, [true, false]);
});

test('keepWritingAlive extends buffering countdown from latest activity timestamp', () => {
  const events = [];
  const clock = createFakeClock();
  const ctrl = createDockAutoHideController({
    inactivityDelayMs: 1000,
    enabled: true,
    onVisibilityChange: (hidden) => events.push(hidden),
    now: clock.now,
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  ctrl.beginWriting();
  ctrl.endWriting();
  clock.advanceBy(700);
  assert.equal(ctrl.isHidden(), true);

  // Activity ping resets consistent inactivity requirement
  ctrl.keepWritingAlive();
  clock.advanceBy(700);
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.BUFFERING);
  assert.equal(ctrl.isHidden(), true);

  clock.advanceBy(300);
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.IDLE);
  assert.equal(ctrl.isHidden(), false);
  assert.deepEqual(events, [true, false]);
});

test('reschedules if timer callback fires early before full inactivity window', () => {
  let scheduledCb = null;
  let scheduledDelay = null;
  let timeMs = 5000;
  const events = [];

  const ctrl = createDockAutoHideController({
    inactivityDelayMs: 1200,
    enabled: true,
    onVisibilityChange: (hidden) => events.push(hidden),
    now: () => timeMs,
    scheduleTimer: (fn, ms) => {
      scheduledCb = fn;
      scheduledDelay = ms;
      return 1;
    },
    cancelTimer: () => {
      scheduledCb = null;
    }
  });

  ctrl.beginWriting();
  ctrl.endWriting();
  assert.equal(scheduledDelay, 1200);

  // Simulate browser firing timer early at +800ms
  timeMs += 800;
  scheduledCb();
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.BUFFERING);
  assert.equal(ctrl.isHidden(), true);
  assert.equal(scheduledDelay, 400);

  // Remaining 400ms elapses -> reveals now
  timeMs += 400;
  scheduledCb();
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.IDLE);
  assert.equal(ctrl.isHidden(), false);
  assert.deepEqual(events, [true, false]);
});

test('revealNow and setEnabled(false) cancel pending buffer immediately', () => {
  const events = [];
  const clock = createFakeClock();
  const ctrl = createDockAutoHideController({
    inactivityDelayMs: 1200,
    enabled: true,
    onVisibilityChange: (hidden) => events.push(hidden),
    now: clock.now,
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer
  });

  ctrl.beginWriting();
  ctrl.endWriting();
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.BUFFERING);

  ctrl.revealNow();
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.IDLE);
  assert.equal(ctrl.isHidden(), false);
  assert.equal(clock.activeTimerCount(), 0);
  assert.deepEqual(events, [true, false]);

  ctrl.beginWriting();
  ctrl.endWriting();
  ctrl.setEnabled(false);
  assert.equal(ctrl.getState(), DOCK_BUFFER_STATES.IDLE);
  assert.equal(ctrl.isHidden(), false);
  assert.equal(clock.activeTimerCount(), 0);
  assert.deepEqual(events, [true, false, true, false]);
});

test('resolveSecondaryToolbarMenuAction toggles collapse on active mode and reveals on autohide or mode switch', () => {
  // Click active writing while expanded -> collapses
  assert.deepEqual(
    resolveSecondaryToolbarMenuAction({
      clickedMenu: 'writing',
      currentMainMenu: 'writing',
      isCollapsed: false,
      isAutoHidden: false,
      hasQuickPopoverOpen: false
    }),
    { kind: 'mode', nextMainMenu: 'writing', nextCollapsed: true, revealAutoHide: false }
  );

  // Click active writing while collapsed -> expands
  assert.deepEqual(
    resolveSecondaryToolbarMenuAction({
      clickedMenu: 'writing',
      currentMainMenu: 'writing',
      isCollapsed: true,
      isAutoHidden: false,
      hasQuickPopoverOpen: false
    }),
    { kind: 'mode', nextMainMenu: 'writing', nextCollapsed: false, revealAutoHide: false }
  );

  // Click active writing while hidden by autohide -> reveals immediately and stays expanded
  assert.deepEqual(
    resolveSecondaryToolbarMenuAction({
      clickedMenu: 'writing',
      currentMainMenu: 'writing',
      isCollapsed: false,
      isAutoHidden: true,
      hasQuickPopoverOpen: false
    }),
    { kind: 'mode', nextMainMenu: 'writing', nextCollapsed: false, revealAutoHide: true }
  );

  // Click active writing while Forme/Foglio popover is open -> keeps expanded (closes popover)
  assert.deepEqual(
    resolveSecondaryToolbarMenuAction({
      clickedMenu: 'writing',
      currentMainMenu: 'writing',
      isCollapsed: false,
      isAutoHidden: false,
      hasQuickPopoverOpen: true
    }),
    { kind: 'mode', nextMainMenu: 'writing', nextCollapsed: false, revealAutoHide: true }
  );

  // Click different mode while collapsed -> switches mode and expands Row 2
  assert.deepEqual(
    resolveSecondaryToolbarMenuAction({
      clickedMenu: 'text',
      currentMainMenu: 'writing',
      isCollapsed: true,
      isAutoHidden: false,
      hasQuickPopoverOpen: false
    }),
    { kind: 'mode', nextMainMenu: 'text', nextCollapsed: false, revealAutoHide: true }
  );

  // Click Forme / Foglio -> popover action preserves collapsed state
  assert.deepEqual(
    resolveSecondaryToolbarMenuAction({
      clickedMenu: 'shapes',
      currentMainMenu: 'writing',
      isCollapsed: true,
      isAutoHidden: false,
      hasQuickPopoverOpen: false
    }),
    { kind: 'popover', nextMainMenu: 'writing', nextCollapsed: true, revealAutoHide: true }
  );
});

test('shouldKeepSecondaryToolbarCollapsedOnAutoHide is true only when autoHideDock is enabled and fingerWriting is disabled', () => {
  assert.equal(shouldKeepSecondaryToolbarCollapsedOnAutoHide({ autoHideDock: true, fingerWriting: false }), true);
  assert.equal(shouldKeepSecondaryToolbarCollapsedOnAutoHide({ autoHideDock: true, fingerWriting: true }), false);
  assert.equal(shouldKeepSecondaryToolbarCollapsedOnAutoHide({ autoHideDock: false, fingerWriting: false }), false);
  assert.equal(shouldKeepSecondaryToolbarCollapsedOnAutoHide({ autoHideDock: false, fingerWriting: true }), false);
});

