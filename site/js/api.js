// ============================================================================
// js/api.js — the ONLY place the pages read data.
//
//   data/manifest.json        { v, at, main }   when the data was refreshed (at: anything, main: the lists)
//   data/market.json          Live market list
//   data/gmp.json             GMP Board
//   data/calendar.json        IPO calendar
//   data/details/<id>.json    one IPO's full details
//
// Freshness: the tiny manifest is always fetched without the browser cache; the lists are requested with
// ?v=<main> and an IPO's details with ?v=<at>, so a new refresh is picked up at once and an unchanged
// one is served from the browser cache. All paths are relative to this file, so the site works under any
// base path (a repo sub-folder, a custom domain, ...).
// ============================================================================

const DATA = new URL("../data/", import.meta.url);

const NOT_READY = "The data is not available yet. Please check back in a little while.";
const MANIFEST_TTL_MS = 2 * 60 * 1000;           // a page that stays open asks again after this long

let manifestPromise = null, manifestAt = 0;

async function fetchJson(rel, { bust, noStore } = {}) {
  const url = new URL(rel, DATA);
  if (bust) url.searchParams.set("v", String(bust));
  let res;
  try { res = await fetch(url, noStore ? { cache: "no-store" } : undefined); }
  catch (e) { throw new Error("Could not load the data. Check your connection and try again."); }
  if (res.status === 404) { const e = new Error("not-found"); e.code = "NOT_FOUND"; throw e; }
  if (!res.ok) throw new Error("Could not load the data. Please try again in a moment.");
  try { return await res.json(); }
  catch (_) { throw new Error("The data could not be read. Please try again in a moment."); }
}

/** The manifest (re-read when `force`, or when the one in hand is a couple of minutes old). */
async function manifest(force = false) {
  if (force || !manifestPromise || Date.now() - manifestAt > MANIFEST_TTL_MS) {
    manifestAt = Date.now();
    manifestPromise = fetchJson("manifest.json", { bust: Date.now(), noStore: true })
      .then((m) => { try { window.dispatchEvent(new CustomEvent("ipo:manifest", { detail: m })); } catch (_) { /* optional */ } return m; })
      .catch((e) => { manifestPromise = null; throw e.code === "NOT_FOUND" ? new Error(NOT_READY) : e; });
  }
  return manifestPromise;
}

async function list(file, force) {
  const m = await manifest(force);
  let j;
  try { j = await fetchJson(file, { bust: m.main || m.at }); }
  catch (e) { throw e.code === "NOT_FOUND" ? new Error(NOT_READY) : e; }
  if (j && j.unavailable) throw new Error(j.error || NOT_READY);
  return j;
}

export const api = {
  /** The manifest, or null when there is none yet. */
  meta: async (force) => { try { return await manifest(!!force); } catch (_) { return null; } },

  market: {
    list: (force) => list("market.json", !!force),
    details: async (id, force) => {
      const m = await manifest(!!force);
      if (!/^[a-z0-9][a-z0-9-]*$/.test(String(id || ""))) throw new Error("Invalid IPO identifier.");
      try { return await fetchJson(`details/${id}.json`, { bust: m.at }); }
      catch (e) {
        if (e.code === "NOT_FOUND") throw new Error("The full details of this IPO are not available yet. Please check back later.");
        throw e;
      }
    }
  },
  gmp: { list: (force) => list("gmp.json", !!force) },
  calendar: { list: (force) => list("calendar.json", !!force) }
};
