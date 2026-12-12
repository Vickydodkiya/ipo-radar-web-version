// ============================================================================
// main/services/net-fetch.js
// One fetch for the whole main process: Electron's `net.fetch` when available
// (uses the app's network stack, proxy settings and cookie jar), otherwise
// Node's global fetch (unit tests, plain Node).
// ============================================================================

async function defaultFetch(url, opts) {
  let netFetch = null;
  try {
    const el = require("electron");
    if (el && el.net && typeof el.net.fetch === "function") netFetch = el.net.fetch.bind(el.net);
  } catch (_) { /* not running inside Electron */ }
  if (netFetch) {
    try { return await netFetch(url, opts); }
    catch (e) { try { return await fetch(url, opts); } catch (_) { throw e; } }
  }
  return fetch(url, opts);
}

module.exports = { defaultFetch };
