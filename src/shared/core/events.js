// ============================================================
// EVENT BUS APPLICATIVO (solo per broadcast UI, mai sul hot path)
// ============================================================

const _bus = new EventTarget();

export const emit = (name, detail) => _bus.dispatchEvent(new CustomEvent(name, { detail }));
export const on = (name, fn) => _bus.addEventListener(name, (e) => fn(e.detail));
