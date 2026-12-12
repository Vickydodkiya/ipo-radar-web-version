// ============================================================================
// js/api.js — the ONLY place the site reads data.
//
// The desktop app asked its main process for data over IPC. The hosted site reads
// the JSON snapshots that scraper/build-data.js writes next to it (site/data/):
//
//   data/manifest.json        what was built, when, and which feed worked
//   data/market.json          Live market list
//   data/details/<slug>.json  one IPO's full details
//   data/gmp.json             GMP Board
//   data/calendar.json        IPO calendar
//   data/holidays.json        exchange holidays
//
// Same method names / result shapes the views already use (market.list, market.details,
// market.holidayStatus, gmp.list, calendar.list), so the views stay as they were.
//
// Freshness: the small manifest is always fetched without the browser cache; every other file is
// requested with ?v=<manifest.generatedAt>, so a new build is picked up at once and an unchanged
// one is served from the browser cache. All paths are relative to this file, so the site works
// under any base path (user.github.io/repo/, a custom domain, a sub-folder).
// ============================================================================

const DATA = new URL("../data/", import.meta.url);

const NOT_BUILT = "No data has been published yet. The data is created by the scheduled “Update data and deploy” workflow — run it once from the Actions tab (see README).";

let manifestPromise = null;

async function fetchJson(rel, { bust, noStore } = {}) {
  const url = new URL(rel, DATA);
  if (bust) url.searchParams.set("v", String(bust));
  let res;
  try { res = await fetch(url, noStore ? { cache: "no-store" } : undefined); }
  catch (e) { throw new Error("Could not load the data (network problem). Check your connection and try again."); }
  if (res.status === 404) { const e = new Error("not-found"); e.code = "NOT_FOUND"; throw e; }
  if (!res.ok) throw new Error(`Could not load the data (HTTP ${res.status}).`);
  try { return await res.json(); }
  catch (_) { throw new Error("The data file could not be read. A new update usually fixes this — try Refresh in a minute."); }
}

/** The manifest (cached for this page view unless `force`). Throws a friendly message when no data exists yet. */
async function manifest(force = false) {
  if (force || !manifestPromise) {
    manifestPromise = fetchJson("manifest.json", { bust: Date.now(), noStore: true })
      .then((m) => { try { window.dispatchEvent(new CustomEvent("ipo:manifest", { detail: m })); } catch (_) { /* optional */ } return m; })
      .catch((e) => { manifestPromise = null; throw e.code === "NOT_FOUND" ? new Error(NOT_BUILT) : e; });
  }
  return manifestPromise;
}

async function feed(file, force) {
  const m = await manifest(force);
  let j;
  try { j = await fetchJson(file, { bust: m.generatedAt }); }
  catch (e) { throw e.code === "NOT_FOUND" ? new Error(NOT_BUILT) : e; }
  if (j && j.unavailable) throw new Error(j.error || "This feed is not available right now.");
  return j;
}

export const api = {
  /** Manifest for the header status (null when there is none yet). */
  meta: async (force) => { try { return await manifest(!!force); } catch (_) { return null; } },

  market: {
    list: (force) => feed("market.json", !!force),
    details: async (slug, force) => {
      const m = await manifest(!!force);
      if (!/^[a-z0-9][a-z0-9-]*$/.test(String(slug || ""))) throw new Error("Invalid IPO identifier.");
      try { return await fetchJson(`details/${slug}.json`, { bust: m.generatedAt }); }
      catch (e) {
        if (e.code === "NOT_FOUND") throw new Error("The full details of this IPO have not been collected yet. They appear after the next data update.");
        throw e;
      }
    },
    holidayStatus: async () => { try { const h = await feed("holidays.json", false); const { rows, ...status } = h; return status; } catch (_) { return null; } }
  },
  gmp: { list: (force) => feed("gmp.json", !!force) },
  calendar: { list: (force) => feed("calendar.json", !!force) }
};
