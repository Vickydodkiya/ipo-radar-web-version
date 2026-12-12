// ============================================================================
// renderer/core/ui-prefs.js
// "Remember this choice" store for small UI preferences (a sort order, a filter).
// Same mechanism the sidebar collapse already uses (localStorage), wrapped so a
// blocked / full / missing store never throws: the app just forgets and falls back
// to the default. Values are JSON, namespaced under "ipo.pref.".
// ============================================================================

const PREFIX = "ipo.pref.";

function store() {
  try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (_) { return null; }
}

export const prefs = {
  /** Saved value for `key`, or `fallback` when nothing (valid) is saved. */
  get(key, fallback = null) {
    try {
      const s = store(); if (!s) return fallback;
      const raw = s.getItem(PREFIX + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (_) { return fallback; }
  },
  set(key, value) {
    try { const s = store(); if (s) s.setItem(PREFIX + key, JSON.stringify(value)); } catch (_) { /* not remembered */ }
  },
  remove(key) {
    try { const s = store(); if (s) s.removeItem(PREFIX + key); } catch (_) { /* nothing to do */ }
  },
  /** Saved value only if it is one of `allowed` (a stale / hand-edited value falls back). */
  choice(key, allowed, fallback) {
    const v = prefs.get(key, undefined);
    return allowed.includes(v) ? v : fallback;
  }
};
