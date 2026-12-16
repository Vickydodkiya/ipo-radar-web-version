#!/usr/bin/env node
// ============================================================================
// scraper/build-data.js
//
// Builds the JSON snapshots the static site reads (site/data/*.json).
//
// A browser cannot read other websites (CORS), so a static host such as GitHub Pages
// cannot scrape by itself. Instead this script runs on a schedule (see
// .github/workflows/pages.yml), uses the SAME parsers as the desktop app
// (scraper/services/*), and writes plain JSON next to the site:
//
//   data/manifest.json        what was built, when, and which feed worked
//   data/market.json          Live market list           (services/market-data.js)
//   data/details/<slug>.json  full IPO details           (services/market-data.js)
//   data/gmp.json             GMP Board                  (services/gmp-fallback.js)
//   data/calendar.json        IPO calendar               (services/ipo-calendar.js)
//   data/holidays.json        exchange holidays          (services/exchange-holidays.js)
//
// Safety rules (same spirit as the desktop app):
//   * a feed that fails keeps its LAST GOOD snapshot, marked stale — it never blanks the site;
//   * one failing feed never stops the others;
//   * the script never throws for a feed problem; it reports it (manifest + job summary).
//
// Usage:  node scraper/build-data.js [--out site/data] [--demo]
//         --demo  builds from built-in sample pages instead of the network (offline preview)
// ============================================================================
"use strict";

// IPO dates are Indian calendar dates: an IPO that opens on the 14th must read "Open" from
// 00:00 IST, whatever time zone the build machine is in (GitHub runners are UTC).
process.env.TZ = process.env.TZ || "Asia/Kolkata";

const fs = require("fs");
const path = require("path");
const CFG = require("./config/market-urls");
const marketData = require("./services/market-data");
const gmpBackup = require("./services/gmp-fallback");
const ipoCalendar = require("./services/ipo-calendar");
const exchangeHolidays = require("./services/exchange-holidays");

const SCHEMA = 1;
// Details are 3 page loads per IPO, so be polite: refresh finished (Listed) IPOs only once a day.
const TUNE = {
  CONCURRENCY: 2,             // IPOs processed at the same time
  PAUSE_MS: 350,              // pause after each IPO
  LISTED_REFRESH_MS: 24 * 3600 * 1000,
  MAX_DETAILS: 60,            // hard cap per run
  CALENDAR_EXTRA_DETAILS: 30, // extra IPOs seen only in the calendar (so "open details" works there too)
  CALENDAR_KEEP_MS: 6 * 3600 * 1000,   // keep the last good calendar this long when its page cannot be read
  HOLD_MS: 30 * 60 * 1000     // a one-shot run never needs the services' short in-memory cache / retry hold
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- small helpers
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return null; }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);                                  // readers never see a half-written file
}
// The data sources are never named on the site (same rule as the desktop app). The original code only scrubs its
// primary source; error texts of the other feeds can carry their host names, so every configured host is scrubbed here.
const HOST_LABELS = (() => {
  const urls = [CFG.URLS.SITE, ...CFG.URLS.LIST_PAGES, ...CFG.GMP_FALLBACK.PAGES, CFG.IPO_CALENDAR.PAGE, CFG.EXCHANGE_HOLIDAYS.PAGE, CFG.EXCHANGE_HOLIDAYS.API];
  const labels = new Set();
  for (const u of urls) { try { labels.add(new URL(u).hostname.replace(/^www\./, "").split(".")[0].toLowerCase()); } catch (_) { /* not a URL */ } }
  return [...labels].filter((l) => /^[a-z0-9-]+$/.test(l));
})();
const HOST_RX = HOST_LABELS.length
  ? new RegExp(`(?:https?:\\/\\/)?(?:[a-z0-9-]+\\.)*(?:${HOST_LABELS.join("|")})(?:\\.[a-z]{2,}){1,2}(?::\\d+)?(?:\\/[^\\s)]*)?|\\b(?:${HOST_LABELS.join("|")})\\b`, "gi")
  : null;

// Messages end up on the public site: no source names, no machine paths, and point at this repo's config file.
function publicMsg(e) {
  let t = String((e && e.message) || e || "unknown error");
  t = marketData.scrub(t);
  if (HOST_RX) t = t.replace(HOST_RX, "the source");
  return t
    .replace(/\s*Raw page saved to \S+/g, " (the raw page is kept in the workflow artifact “market-debug”.)")
    .replace(/\bmain\/config\/market-urls\.js\b/g, "scraper/config/market-urls.js")
    .replace(/\s+/g, " ").trim().slice(0, 400);
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length || 1)) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  }));
}
const safeSlug = (s) => /^[a-z0-9][a-z0-9-]*$/.test(String(s || ""));

// ---------------------------------------------------------------- the build
async function build({ outDir, fetchImpl, now = () => new Date(), debugDir, log = console.log, mode = "live" } = {}) {
  if (!outDir) throw new Error("outDir is required");
  const t0 = Date.now();
  const startedAt = now();
  const detailsDir = path.join(outDir, "details");
  fs.mkdirSync(detailsDir, { recursive: true });

  // One-shot run: keep each download for the whole run, and don't retry a failed one every minute.
  CFG.GMP_FALLBACK.CACHE_MS = TUNE.HOLD_MS; CFG.GMP_FALLBACK.FAIL_HOLD_MS = TUNE.HOLD_MS;
  CFG.IPO_CALENDAR.CACHE_MS = TUNE.HOLD_MS; CFG.IPO_CALENDAR.FAIL_HOLD_MS = TUNE.HOLD_MS;

  const feeds = {};                     // manifest.feeds
  const prev = {                        // last good snapshots (for the stale fallback)
    market: readJson(path.join(outDir, "market.json")),
    gmp: readJson(path.join(outDir, "gmp.json")),
    calendar: readJson(path.join(outDir, "calendar.json")),
    holidays: readJson(path.join(outDir, "holidays.json")),
    manifest: readJson(path.join(outDir, "manifest.json"))
  };
  const usable = (j) => j && !j.unavailable;
  const iso = () => now().toISOString();

  // ---- 1. exchange holidays ------------------------------------------------
  let holidays;
  try {
    const r = await exchangeHolidays.fetchExchangeHolidays({ fetchImpl });
    const years = [...new Set(r.rows.map((x) => x.year))].sort();
    holidays = { schema: SCHEMA, count: r.rows.length, years, exchange: CFG.EXCHANGE_HOLIDAYS.EXCHANGE, lastSyncAt: iso(), lastOk: true, lastError: "", via: r.via, stale: false, rows: r.rows };
    feeds.holidays = { ok: true, stale: false, at: holidays.lastSyncAt, count: r.rows.length, via: r.via };
  } catch (e) {
    const msg = publicMsg(e);
    if (usable(prev.holidays)) {
      holidays = { ...prev.holidays, lastOk: false, lastError: msg, stale: true };
      feeds.holidays = { ok: false, stale: true, at: prev.holidays.lastSyncAt || "", count: holidays.count, error: msg };
    } else {
      holidays = { schema: SCHEMA, count: 0, years: [], exchange: CFG.EXCHANGE_HOLIDAYS.EXCHANGE, lastSyncAt: "", lastOk: false, lastError: msg, via: "", stale: true, rows: [] };
      feeds.holidays = { ok: false, stale: false, at: "", count: 0, error: msg };
    }
  }
  writeJson(path.join(outDir, "holidays.json"), holidays);
  const holidayDates = holidays.rows.map((r) => r.date);

  // ---- 2. GMP board (the backup grey-market table; it also fills GMP gaps on the cards) -------
  const gmpService = gmpBackup.createService({ fetchImpl, now, debugDir });
  let gmpPayload;
  try {
    const r = await gmpService.list({ force: true });
    gmpPayload = { schema: SCHEMA, fetchedAt: r.fetchedAt, stale: false, warning: r.warning ? publicMsg(r.warning) : "", rows: r.rows };
    feeds.gmp = { ok: true, stale: false, at: r.fetchedAt, count: r.rows.length };
  } catch (e) {
    const msg = publicMsg(e);
    if (usable(prev.gmp)) {
      gmpPayload = { ...prev.gmp, stale: true, warning: msg };
      feeds.gmp = { ok: false, stale: true, at: prev.gmp.fetchedAt || "", count: (prev.gmp.rows || []).length, error: msg };
    } else {
      gmpPayload = { schema: SCHEMA, unavailable: true, error: msg, fetchedAt: iso(), rows: [] };
      feeds.gmp = { ok: false, stale: false, at: "", count: 0, error: msg };
    }
  }
  writeJson(path.join(outDir, "gmp.json"), gmpPayload);

  // ---- 3. Live market list --------------------------------------------------
  const market = marketData.createService({ db: null, settings: null, fetchImpl, now, debugDir, gmpFallback: gmpService, holidaySource: async () => holidayDates });
  let marketPayload = null;
  try {
    const r = await market.list({ force: true });
    const rows = r.rows.map((x) => { const { existingIpoId, existingListingPrice, existingListingGain, ...rest } = x; return rest; });   // desktop-only fields
    marketPayload = { schema: SCHEMA, fetchedAt: r.fetchedAt, stale: false, warning: r.warning ? publicMsg(r.warning) : "", source: r.source, rows };
    feeds.market = { ok: true, stale: !!r.stale, at: r.fetchedAt, count: rows.length };
  } catch (e) {
    const msg = publicMsg(e);
    if (usable(prev.market)) {
      marketPayload = { ...prev.market, stale: true, warning: msg };
      feeds.market = { ok: false, stale: true, at: prev.market.fetchedAt || "", count: (prev.market.rows || []).length, error: msg };
    } else {
      marketPayload = { schema: SCHEMA, unavailable: true, error: msg, fetchedAt: iso(), rows: [] };
      feeds.market = { ok: false, stale: false, at: "", count: 0, error: msg };
    }
  }
  writeJson(path.join(outDir, "market.json"), marketPayload);
  const marketRows = marketPayload.unavailable ? [] : marketPayload.rows;

  // ---- 4. Calendar ------------------------------------------------------------
  const calService = ipoCalendar.createService({
    fetchImpl, now, debugDir, db: null,
    liveRows: async () => marketRows,                        // only used when the calendar page itself can't be read
    holidayRows: () => holidays.rows
  });
  let calPayload;
  try {
    const r = await calService.list({ force: true });
    const events = r.events.map((x) => { const { existingIpoId, ...rest } = x; return rest; });
    const prevAge = usable(prev.calendar) && prev.calendar.fetchedAt ? now().getTime() - new Date(prev.calendar.fetchedAt).getTime() : Infinity;
    if (r.source === "live" && usable(prev.calendar) && prev.calendar.source === "calendar" && prevAge >= 0 && prevAge < TUNE.CALENDAR_KEEP_MS) {
      // The calendar page could not be read this time. The desktop app would now switch to dates estimated from the Live
      // market list; on a site that refreshes every few minutes a short outage should not downgrade a good calendar,
      // so the last good one is kept (marked stale) until it is older than CALENDAR_KEEP_MS.
      const msg = publicMsg(r.warning || "The calendar page could not be read.");
      calPayload = { ...prev.calendar, stale: true, warning: msg };
      feeds.calendar = { ok: false, stale: true, at: prev.calendar.fetchedAt, count: (prev.calendar.events || []).filter((x) => x.kind !== "holiday").length, error: msg, source: "calendar" };
    } else {
      calPayload = { schema: SCHEMA, fetchedAt: r.fetchedAt, stale: false, warning: r.warning ? publicMsg(r.warning) : "", source: r.source, events };
      feeds.calendar = { ok: true, stale: false, at: r.fetchedAt, count: events.filter((x) => x.kind !== "holiday").length, source: r.source };
    }
  } catch (e) {
    const msg = publicMsg(e);
    if (usable(prev.calendar)) {
      calPayload = { ...prev.calendar, stale: true, warning: msg };
      feeds.calendar = { ok: false, stale: true, at: prev.calendar.fetchedAt || "", count: (prev.calendar.events || []).length, error: msg };
    } else {
      calPayload = { schema: SCHEMA, unavailable: true, error: msg, fetchedAt: iso(), events: [] };
      feeds.calendar = { ok: false, stale: false, at: "", count: 0, error: msg };
    }
  }
  writeJson(path.join(outDir, "calendar.json"), calPayload);

  // ---- 5. IPO details (the overlay) ---------------------------------------------
  // Which IPOs get a details file: every IPO on the Live market list, plus IPOs that only the
  // calendar mentions (so "open details" works from the calendar too).
  const wanted = [];
  const seen = new Set();
  const want = (slug, status) => { if (safeSlug(slug) && !seen.has(slug)) { seen.add(slug); wanted.push({ slug, status }); } };
  for (const r of marketRows) want(r.marketId || r.slug, r.status);
  const extraFromCalendar = [];
  for (const ev of calPayload.unavailable ? [] : calPayload.events) {
    const s = ev && (ev.marketId || ev.slug);
    if (ev && ev.kind !== "holiday" && safeSlug(s) && !seen.has(s)) { seen.add(s); extraFromCalendar.push({ slug: s, status: "" }); }
  }
  wanted.push(...extraFromCalendar.slice(0, TUNE.CALENDAR_EXTRA_DETAILS));
  const todo = wanted.slice(0, TUNE.MAX_DETAILS);

  const stat = { total: todo.length, refreshed: 0, kept: 0, failed: 0, missing: 0 };
  const failures = [];
  await pool(todo, TUNE.CONCURRENCY, async ({ slug, status }) => {
    const file = path.join(detailsDir, slug + ".json");
    const old = readJson(file);
    const age = old && old.fetchedAt ? Date.now() - new Date(old.fetchedAt).getTime() : Infinity;
    // finished IPOs hardly change: reuse a recent copy
    if (old && (status === "Listed" || old.status === "Listed") && age < TUNE.LISTED_REFRESH_MS) { stat.kept++; return; }
    try {
      const d = await market.details(slug, { force: true });
      writeJson(file, { schema: SCHEMA, ...d, warnings: (d.warnings || []).map(publicMsg) });
      stat.refreshed++;
    } catch (e) {
      const msg = publicMsg(e);
      failures.push(`${slug}: ${msg}`);
      if (old) {
        const warnings = [...(old.warnings || []).filter((w) => !/last saved copy/i.test(w)), "Showing the last saved copy — the newest details could not be read just now."];
        writeJson(file, { ...old, warnings });
        stat.kept++; stat.failed++;
      } else { stat.failed++; stat.missing++; }
    }
    await sleep(mode === "demo" ? 0 : TUNE.PAUSE_MS);
  });
  // drop details of IPOs that are no longer wanted anywhere (keeps the site small)
  try {
    const keep = new Set(todo.map((x) => x.slug + ".json"));
    for (const f of fs.readdirSync(detailsDir)) if (f.endsWith(".json") && !keep.has(f)) fs.unlinkSync(path.join(detailsDir, f));
  } catch (_) { /* cosmetic */ }
  feeds.details = { ok: stat.missing === 0 && stat.failed === 0, stale: false, at: iso(), count: stat.total - stat.missing, ...(failures.length ? { error: failures.slice(0, 3).join(" | ").slice(0, 400) } : {}) };

  // ---- 6. manifest ---------------------------------------------------------------
  const manifest = {
    schema: SCHEMA, mode, generatedAt: iso(), timezone: process.env.TZ,
    durationMs: Date.now() - t0, feeds,
    details: stat
  };
  writeJson(path.join(outDir, "manifest.json"), manifest);
  log(`[build] ${mode} data written to ${outDir} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return { manifest, startedAt: startedAt.toISOString() };
}

// ---------------------------------------------------------------- reporting (GitHub job summary / console)
function report(manifest, { log = console.log } = {}) {
  const rows = Object.entries(manifest.feeds).map(([name, f]) => {
    const state = f.ok ? "✅ ok" : f.stale ? "⚠️ stale (kept last good copy)" : "❌ unavailable";
    return { name, state, count: f.count ?? "", at: f.at || "", error: f.error || "" };
  });
  for (const r of rows) log(`  ${r.name.padEnd(9)} ${r.state}${r.count !== "" ? `  · ${r.count} item(s)` : ""}${r.error ? `\n            ${r.error}` : ""}`);
  if (process.env.GITHUB_ACTIONS) {
    for (const r of rows) if (r.error) console.log(`::${r.state.startsWith("❌") ? "error" : "warning"} title=Feed ${r.name}::${r.error.replace(/\r?\n/g, " ")}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const md = ["### IPO Radar — data update", "", `Built ${manifest.generatedAt} (${manifest.mode}, ${manifest.timezone})`, "",
      "| Feed | Status | Items | Note |", "|---|---|---|---|",
      ...rows.map((r) => `| ${r.name} | ${r.state} | ${r.count} | ${String(r.error).replace(/\|/g, "\\|")} |`), "",
      `Details: ${manifest.details.refreshed} refreshed, ${manifest.details.kept} kept, ${manifest.details.failed} failed (of ${manifest.details.total}).`, ""].join("\n");
    try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md); } catch (_) { /* optional */ }
  }
}

// ---------------------------------------------------------------- CLI
async function main(argv) {
  const root = path.resolve(__dirname, "..");
  const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt; };
  const outDir = path.resolve(root, arg("--out", "site/data"));
  const debugDir = path.resolve(root, ".cache", "market-debug");
  const demo = argv.includes("--demo");
  let fetchImpl, now, mode = "live";
  if (demo) {
    const d = require("./demo-source");
    fetchImpl = d.demoFetch; now = () => d.DEMO_NOW; mode = "demo";
    fs.rmSync(outDir, { recursive: true, force: true });       // a demo never mixes with real data
  }
  const { manifest } = await build({ outDir, fetchImpl, now, debugDir, mode });
  report(manifest);
  return manifest;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(() => process.exit(0), (e) => { console.error("[build] fatal:", e && e.stack || e); process.exit(1); });
}

module.exports = { build, report, publicMsg, TUNE };
