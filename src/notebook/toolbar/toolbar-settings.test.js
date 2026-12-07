import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

function installMemoryLocalStorage() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); }
  };
  return store;
}

installMemoryLocalStorage();

const { state } = await import('../../shared/core/state.js');
const {
  LAST_TOOLBAR_STORAGE_KEY,
  DEFAULT_TOOLBAR_SETTINGS,
  initToolbarSettings,
  getActiveTool,
  getToolbarSettingsForSave,
  getInitialNewNotebookToolbarSettings,
  updateToolbarSettings,
  resetToolbarSettings
} = await import('./toolbar-settings.js');

describe('toolbar-settings: activeTool & last-saved persistence', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    resetToolbarSettings();
  });

  it('defaults activeTool to marker when no notebook or saved settings exist', () => {
    const s = initToolbarSettings(null);
    assert.equal(s.activeTool, 'marker');
    assert.equal(getActiveTool(), 'marker');
    assert.equal(state.activeTool, 'marker');
    assert.equal(DEFAULT_TOOLBAR_SETTINGS.tools.marker.opacity, 1.0);
    assert.equal(s.tools.marker.opacity, 1.0);
    assert.equal(DEFAULT_TOOLBAR_SETTINGS.tools.highlighter.opacity, 0.35);
    assert.equal(s.tools.highlighter.opacity, 0.35);
    assert.equal(DEFAULT_TOOLBAR_SETTINGS.smoothing, 0);
    assert.equal(s.smoothing, 0);
    assert.equal(s.tools.marker.smoothing, 0);
  });

  it('persists activeTool and tool properties in getToolbarSettingsForSave and localStorage', () => {
    initToolbarSettings(null);
    updateToolbarSettings({
      activeTool: 'pencil',
      smoothing: 25,
      tools: {
        ...getToolbarSettingsForSave().tools,
        pencil: { color: '#2563eb', width: 7, opacity: 0.8, style: 'dashed' }
      }
    });

    const saved = getToolbarSettingsForSave();
    assert.equal(saved.activeTool, 'pencil');
    assert.equal(saved.smoothing, 25);
    assert.equal(saved.tools.pencil.color, '#2563eb');
    assert.equal(saved.tools.pencil.width, 7);

    const raw = JSON.parse(globalThis.localStorage.getItem(LAST_TOOLBAR_STORAGE_KEY));
    assert.equal(raw.activeTool, 'pencil');
    assert.equal(raw.smoothing, 25);
    assert.equal(raw.tools.pencil.color, '#2563eb');
  });

  it('falls back to last saved toolbar settings on initToolbarSettings(null) and ignores invalid tools', () => {
    initToolbarSettings(null);
    updateToolbarSettings({ activeTool: 'highlighter', smoothing: 72 });
    resetToolbarSettings();

    // resetToolbarSettings restores runtime defaults without wiping localStorage
    assert.equal(getActiveTool(), DEFAULT_TOOLBAR_SETTINGS.activeTool);
    assert.ok(globalThis.localStorage.getItem(LAST_TOOLBAR_STORAGE_KEY));

    const reopened = initToolbarSettings(null);
    assert.equal(reopened.activeTool, 'highlighter');
    assert.equal(reopened.smoothing, 72);

    const invalidWithLastSaved = initToolbarSettings({ activeTool: 'nonexistent-tool', smoothing: 15 });
    assert.equal(invalidWithLastSaved.activeTool, 'highlighter');
    assert.equal(invalidWithLastSaved.smoothing, 15);

    globalThis.localStorage.clear();
    const invalidWithoutLastSaved = initToolbarSettings({ activeTool: 'nonexistent-tool', smoothing: 15 });
    assert.equal(invalidWithoutLastSaved.activeTool, 'marker');
  });

  it('restores explicit notebook activeTool over localStorage fallback', () => {
    initToolbarSettings(null);
    updateToolbarSettings({ activeTool: 'pen', smoothing: 80 });

    const nbSettings = initToolbarSettings({ activeTool: 'eraser', smoothing: 10 });
    assert.equal(nbSettings.activeTool, 'eraser');
    assert.equal(getActiveTool(), 'eraser');
    assert.equal(nbSettings.smoothing, 10);
  });

  it('seeds new notebooks from last saved tool/colors while clearing per-page paper overrides', () => {
    initToolbarSettings(null);
    updateToolbarSettings({
      activeTool: 'pen',
      smoothing: 35,
      paperColor: '#fef3c7',
      patternColor: '#d97706',
      compactMode: true
    });

    const fresh = getInitialNewNotebookToolbarSettings();
    assert.equal(fresh.activeTool, 'pen');
    assert.equal(fresh.smoothing, 35);
    assert.equal(fresh.paperColor, null);
    assert.equal(fresh.patternColor, null);
    assert.equal(fresh.compactMode, false);
  });

  it('persists and normalizes lineAngleOrigin (x default vs y topographic)', () => {
    const s = initToolbarSettings(null);
    assert.equal(s.lineAngleOrigin, 'x');
    assert.equal(state.lineAngleOrigin, 'x');

    updateToolbarSettings({ lineAngleOrigin: 'y' });
    assert.equal(state.lineAngleOrigin, 'y');
    assert.equal(getToolbarSettingsForSave().lineAngleOrigin, 'y');

    const fresh = getInitialNewNotebookToolbarSettings();
    assert.equal(fresh.lineAngleOrigin, 'y');

    const normalizedInvalid = initToolbarSettings({ lineAngleOrigin: 'z' });
    assert.equal(normalizedInvalid.lineAngleOrigin, 'x');
    assert.equal(state.lineAngleOrigin, 'x');
  });

  it('stores smoothing independently per writing tool and migrates legacy top-level smoothing', () => {
    // Migrazione da quaderno legacy senza tools.*.smoothing
    const legacy = initToolbarSettings({
      activeTool: 'pen',
      smoothing: 72,
      tools: {
        pen: { color: '#000000', width: 4, opacity: 1, style: 'solid' },
        marker: { color: '#2563eb', width: 5, opacity: 0.9, style: 'solid' }
      }
    });
    assert.equal(legacy.tools.pen.smoothing, 72);
    assert.equal(legacy.tools.marker.smoothing, 72);
    assert.equal(state.smoothing, 0.72);

    // Modifica indipendente di pencil senza intaccare marker o pen
    const curTools = getToolbarSettingsForSave().tools;
    updateToolbarSettings({
      activeTool: 'pencil',
      tools: {
        ...curTools,
        pencil: { ...curTools.pencil, smoothing: 18 },
        marker: { ...curTools.marker, smoothing: 84 }
      }
    });
    assert.equal(state.smoothing, 0.18);
    assert.equal(getToolbarSettingsForSave().tools.pen.smoothing, 72);
    assert.equal(getToolbarSettingsForSave().tools.pencil.smoothing, 18);
    assert.equal(getToolbarSettingsForSave().tools.marker.smoothing, 84);

    // Cambio strumento aggiorna state.smoothing al valore dello strumento attivo
    updateToolbarSettings({ activeTool: 'marker' });
    assert.equal(state.smoothing, 0.84);
    assert.equal(getToolbarSettingsForSave().smoothing, 84);

    updateToolbarSettings({ activeTool: 'pencil' });
    assert.equal(state.smoothing, 0.18);
    assert.equal(getToolbarSettingsForSave().smoothing, 18);
  });

  it('stores live stabilization independently from post-stroke smoothing per writing tool', () => {
    // Migrazione da quaderno legacy con smoothing=0 -> live stabilization=0; smoothing=72 -> default 30
    const zeroLegacy = initToolbarSettings({
      activeTool: 'pen',
      smoothing: 0,
      tools: {
        pen: { color: '#000000', width: 3, opacity: 1, style: 'solid' }
      }
    });
    assert.equal(zeroLegacy.tools.pen.smoothing, 0);
    assert.equal(zeroLegacy.tools.pen.stabilization, 0);
    assert.equal(state.stabilization, 0);
    assert.equal(state.smoothing, 0);

    const midLegacy = initToolbarSettings({
      activeTool: 'pen',
      smoothing: 72,
      tools: {
        pen: { color: '#000000', width: 3, opacity: 1, style: 'solid' }
      }
    });
    assert.equal(midLegacy.tools.pen.smoothing, 72);
    assert.equal(midLegacy.tools.pen.stabilization, 30);
    assert.equal(state.stabilization, 0.30);
    assert.equal(state.smoothing, 0.72);

    // Aggiornamento indipendente di stabilization e smoothing su strumenti diversi
    const curTools = getToolbarSettingsForSave().tools;
    updateToolbarSettings({
      activeTool: 'pen',
      stabilization: 85,
      smoothing: 12,
      tools: {
        ...curTools,
        pen: { ...curTools.pen, stabilization: 85, smoothing: 12 },
        pencil: { ...curTools.pencil, stabilization: 15, smoothing: 90 }
      }
    });
    assert.equal(state.stabilization, 0.85);
    assert.equal(state.smoothing, 0.12);

    updateToolbarSettings({ activeTool: 'pencil' });
    assert.equal(state.stabilization, 0.15);
    assert.equal(state.smoothing, 0.90);
    assert.equal(getToolbarSettingsForSave().stabilization, 15);
    assert.equal(getToolbarSettingsForSave().smoothing, 90);
  });

  it('defaults showMargins to true and persists toggle per notebook', () => {
    const s = initToolbarSettings(null);
    assert.equal(s.showMargins, true);
    assert.equal(state.showMargins, true);

    updateToolbarSettings({ showMargins: false });
    assert.equal(state.showMargins, false);
    assert.equal(getToolbarSettingsForSave().showMargins, false);

    const restored = initToolbarSettings({ showMargins: false });
    assert.equal(restored.showMargins, false);
    assert.equal(state.showMargins, false);
  });

  it('stores smoothingAlgorithm independently per writing tool with auto default and legacy gaussian migration', () => {
    const def = initToolbarSettings(null);
    assert.equal(def.smoothingAlgorithm, 'auto');
    assert.equal(state.smoothingAlgorithm, 'auto');
    assert.equal(def.tools.pen.smoothingAlgorithm, 'auto');

    // Migrazione da quaderno legacy con top-level smoothingAlgorithm 'gaussian' -> 'hybrid' (Scrittura)
    const migrated = initToolbarSettings({
      activeTool: 'pen',
      smoothingAlgorithm: 'gaussian',
      tools: {
        pen: { color: '#000000', width: 3, opacity: 1, style: 'solid' }
      }
    });
    assert.equal(migrated.tools.pen.smoothingAlgorithm, 'hybrid');
    assert.equal(migrated.tools.marker.smoothingAlgorithm, 'hybrid');
    assert.equal(state.smoothingAlgorithm, 'hybrid');

    // Aggiornamento indipendente su marker vs pen + fallback per valore invalido
    updateToolbarSettings({ activeTool: 'marker', smoothingAlgorithm: 'polynomial' });
    assert.equal(state.smoothingAlgorithm, 'polynomial');
    assert.equal(getToolbarSettingsForSave().tools.marker.smoothingAlgorithm, 'polynomial');
    assert.equal(getToolbarSettingsForSave().tools.pen.smoothingAlgorithm, 'hybrid');

    updateToolbarSettings({ activeTool: 'pen' });
    assert.equal(state.smoothingAlgorithm, 'hybrid');

    const invalidFallback = initToolbarSettings({ smoothingAlgorithm: 'unknown-algo' });
    assert.equal(invalidFallback.smoothingAlgorithm, 'auto');
    assert.equal(state.smoothingAlgorithm, 'auto');
  });

  it('stores lazyString (Effetto cordino) independently per writing tool with false default', () => {
    const def = initToolbarSettings(null);
    assert.equal(def.lazyString, false);
    assert.equal(state.lazyString, false);
    assert.equal(def.tools.pen.lazyString, false);

    updateToolbarSettings({ activeTool: 'pen', lazyString: true });
    assert.equal(state.lazyString, true);
    assert.equal(getToolbarSettingsForSave().tools.pen.lazyString, true);
    assert.equal(getToolbarSettingsForSave().tools.marker.lazyString, false);

    updateToolbarSettings({ activeTool: 'marker' });
    assert.equal(state.lazyString, false);

    updateToolbarSettings({ activeTool: 'pen' });
    assert.equal(state.lazyString, true);
  });

  it('stores pressureSmoothing independently per writing tool with 0 default (1:1)', () => {
    const def = initToolbarSettings(null);
    assert.equal(def.pressureSmoothing, 0);
    assert.equal(state.pressureSmoothing, 0);
    assert.equal(def.tools.pen.pressureSmoothing, 0);
    assert.equal(def.tools.marker.pressureSmoothing, 0);
    assert.equal(def.tools.pencil.pressureSmoothing, 0);
    assert.equal(def.tools.highlighter.pressureSmoothing, 0);

    updateToolbarSettings({ activeTool: 'pen', pressureSmoothing: 42 });
    assert.equal(state.pressureSmoothing, 0.42);
    assert.equal(getToolbarSettingsForSave().pressureSmoothing, 42);
    assert.equal(getToolbarSettingsForSave().tools.pen.pressureSmoothing, 42);
    assert.equal(getToolbarSettingsForSave().tools.marker.pressureSmoothing, 0);

    updateToolbarSettings({ activeTool: 'marker' });
    assert.equal(state.pressureSmoothing, 0);
    assert.equal(getToolbarSettingsForSave().pressureSmoothing, 0);

    updateToolbarSettings({ activeTool: 'pen' });
    assert.equal(state.pressureSmoothing, 0.42);
  });
});
