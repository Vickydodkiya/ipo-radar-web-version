#!/usr/bin/env node
// ============================================================================
// scraper/build-data.js
//
// Collects the data the site shows and publishes it as plain JSON next to the pages.
//
// A browser cannot read other websites (CORS), so a static host such as GitHub Pages cannot scrape by
// itself. This script runs on a schedule (see .github/workflows/pages.yml) with the SAME parsers as the
// desktop app (scraper/services/*) in two steps:
//
//   1. COLLECT  -> a private snapshot (.cache/data, never deployed): the parsers' full output, including
//                  everything needed to resume and to fall back to the last good copy.
//   2. PUBLISH  -> site/data/ (scraper/publish.js): only what the pages draw, with opaque IPO ids and no
//                  trace of where anything came from.
//
// Kinds of run (what the schedule asks for is "auto"):
//   full   everything: holidays, GMP table, Live market list, calendar and every IPO's details
//   fast   only the details (subscription, GMP history …) of IPOs whose bidding is open today
//   auto   decides on every tick (see decidePlan):
//            full  when the last full run is 50+ min old, there is none, or a new Indian day has begun
//            skip  when the last build is under 4 min old (a delayed tick released together with the previous one)
//            fast  otherwise
//          A fast run with no open IPO, and a skipped one, change nothing: nothing is published, nothing is deployed.
//
// Time: no run works longer than BUDGET_MS (full) / FAST_BUDGET_MS (fast). A run that outlives the 15-minute tick
// makes the next ones queue up behind it, so past the budget nothing new is requested; what is read is published and
// the rest keeps its last good copy.
//
// Safety rules (same spirit as the desktop app):
//   * a feed that fails keeps its LAST GOOD snapshot, marked stale — it never blanks the site;
//   * one failing feed never stops the others;
//   * the script never throws for a feed problem; it reports it (job summary).
//
// Usage:  node scraper/build-data.js [--mode full|fast|auto] [--raw .cache/data] [--out site/data] [--demo]
//         --demo  builds from built-in sample pages instead of the network (offline preview)
// ============================================================================
"use strict";

// IPO dates are Indian calendar dates: an IPO that opens on the 14th must read "Open" from
// 00:00 IST, whatever time zone the build machine is in (GitHub runners are UTC).
process.env.TZ = process.env.TZ || "Asia/Kolkata";

const fs = require("fs");
const path = require("path");

// A demo run uses made-up addresses; they must be in place before the configuration is read.
if (require.main === module && process.argv.includes("--demo")) process.env.IPO_SOURCES = JSON.stringify(require("./demo-sources"));

let CFG, marketData, gmpBackup, ipoCalendar, exchangeHolidays, privacy, publisher;
try {
  CFG = require("./config/market-urls");
  marketData = require("./services/market-data");
  gmpBackup = require("./services/gmp-fallback");
  ipoCalendar = require("./services/ipo-calendar");
  exchangeHolidays = require("./services/exchange-holidays");
  privacy = require("./privacy");
  publisher = require("./publish");
} catch (e) {
  if (e && e.code === "NO_SOURCES" && require.main === module) {
    console.error(`::error title=Data sources not configured::${e.message}`);
    console.error(e.message);
    process.exit(1);
  }
  throw e;
}
const { publicMsg } = privacy;

const SCHEMA = 1;
// Details are 3 page loads per IPO, so be polite: refresh finished (Listed) IPOs only once a day.
const TUNE = {
  CONCURRENCY: 2,             // IPOs processed at the same time
  PAUSE_MS: 350,              // pause after each IPO
  LISTED_REFRESH_MS: 24 * 3600 * 1000,
  MAX_DETAILS: 60,            // hard cap per run
  CALENDAR_EXTRA_DETAILS: 30, // extra IPOs seen only in the calendar (so "open details" works there too)
  CALENDAR_KEEP_MS: 6 * 3600 * 1000,   // keep the last good calendar this long when its page cannot be read
  HOLD_MS: 30 * 60 * 1000,    // a one-shot run never needs the services' short in-memory cache / retry hold
  FULL_EVERY_MS: 50 * 60 * 1000,  // "auto": a full run when the last one is at least this old (the schedule ticks every 15 min; a late or dropped tick must not skip the hour)
  MIN_GAP_MS: 4 * 60 * 1000,      // "auto": ticks that GitHub delayed and then released together are collapsed into one run (the later ones find fresh data and stop)
  BUDGET_MS: 6 * 60 * 1000,       // a full run never works longer than this ...
  FAST_BUDGET_MS: 3 * 60 * 1000   // ... a fast one never longer than this. Past it nothing new is requested: what is already read is published, the rest keeps its last copy.
};                                // (a run that outlives the 15-minute tick is what makes runs queue up behind each other)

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
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length || 1)) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  }));
}
const safeSlug = (s) => /^[a-z0-9][a-z0-9-]*$/.test(String(s || ""));

// Indian calendar date (YYYY-MM-DD) of an instant.
const istDate = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

// Which IPOs have bidding open today (the only ones whose subscription changes during the day).
function openToday(rows, today) {
  const out = [];
  for (const r of rows || []) {
    const slug = r && (r.marketId || r.slug);
    if (!safeSlug(slug)) continue;
    // By the printed dates when there are some (the stored status is only as new as the last full run), else by status.
    const open = r.openDate && r.closeDate ? r.openDate <= today && today <= r.closeDate : r.status === "Open";
    if (open) out.push(slug);
  }
  return [...new Set(out)];
}

/**
 * "auto" — what the schedule asks for on each tick:
 *   full  no previous full run, the last one is old enough, or a new Indian day has begun (everything is re-read once, so
 *         "open today" is never worked out from yesterday's list)
 *   skip  the last build is only minutes old: this tick was delayed and released together with the previous one
 *   fast  otherwise
 */
function decidePlan({ manifest, market, at }) {
  if (!manifest || !manifest.mainAt || !market || market.unavailable) return "full";
  const now = at.getTime(), main = new Date(manifest.mainAt).getTime(), last = new Date(manifest.generatedAt || manifest.mainAt).getTime();
  if (!Number.isFinite(main) || now - main < 0) return "full";                                    // unreadable, or a clock that went backwards
  if (istDate(new Date(main)) !== istDate(at)) return "full";                                      // the Indian day changed since the last full run
  if (now - main >= TUNE.FULL_EVERY_MS) return "full";
  if (Number.isFinite(last) && now - last >= 0 && now - last < TUNE.MIN_GAP_MS) return "skip";
  return "fast";
}

// Every request of a run goes through this: once the run's time is used up nothing new is requested (the services then
// fall back to the last good copy, exactly as when a source is down).
function budgeted(fetchImpl, deadline) {
  const base = fetchImpl || require("./services/net-fetch").defaultFetch;
  return (url, opts) => Date.now() > deadline ? Promise.reject(new Error("The time allowed for this run is used up.")) : base(url, opts);
}

// Reads (or re-reads) the details of the given IPOs into <rawDir>/details. Finished IPOs are reused for a day.
async function refreshDetails({ todo, market, detailsDir, mode, deadline = Infinity }) {
  const stat = { total: todo.length, refreshed: 0, kept: 0, failed: 0, missing: 0, skipped: 0 };
  const failures = [];
  await pool(todo, TUNE.CONCURRENCY, async ({ slug, status }) => {
    const file = path.join(detailsDir, slug + ".json");
    const old = readJson(file);
    const age = old && old.fetchedAt ? Date.now() - new Date(old.fetchedAt).getTime() : Infinity;
    // finished IPOs hardly change: reuse a recent copy
    if (old && (status === "Listed" || old.status === "Listed") && age < TUNE.LISTED_REFRESH_MS) { stat.kept++; return; }
    if (Date.now() > deadline) { stat.skipped++; if (old) stat.kept++; else stat.missing++; return; }     // out of time: keep the last copy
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
  return { stat, failures };
}

// ---------------------------------------------------------------- the build (private snapshot)
async function build({ rawDir, plan = "full", fetchImpl, now = () => new Date(), debugDir, log = console.log, mode = "live" } = {}) {
  if (!rawDir) throw new Error("rawDir is required");
  const t0 = Date.now();
  const startedAt = now();
  const detailsDir = path.join(rawDir, "details");
  fs.mkdirSync(detailsDir, { recursive: true });

  // One-shot run: keep each download for the whole run, and don't retry a failed one every minute.
  CFG.GMP_FALLBACK.CACHE_MS = TUNE.HOLD_MS; CFG.GMP_FALLBACK.FAIL_HOLD_MS = TUNE.HOLD_MS;
  CFG.IPO_CALENDAR.CACHE_MS = TUNE.HOLD_MS; CFG.IPO_CALENDAR.FAIL_HOLD_MS = TUNE.HOLD_MS;

  const feeds = {};                     // manifest.feeds
  const prev = {                        // last good snapshots (for the stale fallback)
    market: readJson(path.join(rawDir, "market.json")),
    gmp: readJson(path.join(rawDir, "gmp.json")),
    calendar: readJson(path.join(rawDir, "calendar.json")),
    holidays: readJson(path.join(rawDir, "holidays.json")),
    manifest: readJson(path.join(rawDir, "manifest.json"))
  };
  const usable = (j) => j && !j.unavailable;
  const iso = () => now().toISOString();

  if (plan === "auto") plan = decidePlan({ manifest: prev.manifest, market: prev.market, at: startedAt });
  if (plan === "fast" && !(prev.manifest && prev.market)) plan = "full";       // nothing to refresh on top of: do everything
  if (plan === "skip") {
    log("[build] the last build is only minutes old (a delayed tick released together with the previous one) — nothing to do");
    return { manifest: prev.manifest, plan: "skip", changed: false, startedAt: startedAt.toISOString() };
  }
  const deadline = t0 + (plan === "fast" ? TUNE.FAST_BUDGET_MS : TUNE.BUDGET_MS);
  fetchImpl = budgeted(fetchImpl, deadline);

  // ---- FAST: only the IPOs whose bidding is open today ---------------------------------------------------------
  if (plan === "fast") {
    const open = openToday(prev.market && prev.market.rows, istDate(startedAt)).slice(0, TUNE.MAX_DETAILS);
    if (!open.length) {
      log("[build] fast run: no IPO is open today — nothing to refresh");
      return { manifest: prev.manifest, plan: "fast", changed: false, startedAt: startedAt.toISOString() };
    }
    const holidayDates = usable(prev.holidays) ? prev.holidays.rows.map((r) => r.date) : [];
    const gmpService = gmpBackup.createService({ fetchImpl, now, debugDir });
    const market = marketData.createService({ db: null, settings: null, fetchImpl, now, debugDir, gmpFallback: gmpService, holidaySource: async () => holidayDates });
    const { stat, failures } = await refreshDetails({ todo: open.map((slug) => ({ slug, status: "Open" })), market, detailsDir, mode, deadline });
    if (!stat.refreshed) {
      log(`[build] fast run: ${stat.failed} of ${stat.total} open IPO(s) could not be read — nothing new to publish`);
      return { manifest: prev.manifest, plan: "fast", changed: false, startedAt: startedAt.toISOString(), failures };
    }
    const manifest = {
      ...prev.manifest, generatedAt: iso(), plan: "fast", durationMs: Date.now() - t0,
      feeds: { ...prev.manifest.feeds, details: { ok: stat.failed === 0, stale: false, at: iso(), count: stat.total - stat.missing, ...(failures.length ? { error: failures.slice(0, 3).join(" | ").slice(0, 400) } : {}) } },
      details: stat
    };
    writeJson(path.join(rawDir, "manifest.json"), manifest);
    log(`[build] fast run: ${stat.refreshed} open IPO(s) refreshed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return { manifest, plan: "fast", changed: true, startedAt: startedAt.toISOString() };
  }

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
  writeJson(path.join(rawDir, "holidays.json"), holidays);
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
  writeJson(path.join(rawDir, "gmp.json"), gmpPayload);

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
  writeJson(path.join(rawDir, "market.json"), marketPayload);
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
      // market list; on a site that refreshes every hour a short outage should not downgrade a good calendar,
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
  writeJson(path.join(rawDir, "calendar.json"), calPayload);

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
  // Open IPOs first, finished ones last: if time runs out, it is the ones nobody is watching that keep their last copy.
  const rank = (x) => (x.status === "Open" ? 0 : x.status === "Listed" ? 2 : 1);
  const todo = wanted.slice(0, TUNE.MAX_DETAILS).map((x, i) => ({ x, i })).sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i).map((o) => o.x);

  const { stat, failures } = await refreshDetails({ todo, market, detailsDir, mode, deadline });
  // drop details of IPOs that are no longer wanted anywhere (keeps the site small)
  try {
    const keep = new Set(todo.map((x) => x.slug + ".json"));
    for (const f of fs.readdirSync(detailsDir)) if (f.endsWith(".json") && !keep.has(f)) fs.unlinkSync(path.join(detailsDir, f));
  } catch (_) { /* cosmetic */ }
  if (stat.skipped) failures.unshift(`time budget used up: ${stat.skipped} IPO(s) keep their last copy until the next run`);
  feeds.details = { ok: stat.missing === 0 && stat.failed === 0 && !stat.skipped, stale: false, at: iso(), count: stat.total - stat.missing, ...(failures.length ? { error: failures.slice(0, 3).join(" | ").slice(0, 400) } : {}) };

  // ---- 6. manifest ---------------------------------------------------------------
  const manifest = {
    schema: SCHEMA, mode, plan: "full", generatedAt: iso(), mainAt: iso(), timezone: process.env.TZ,
    durationMs: Date.now() - t0, feeds,
    details: stat
  };
  writeJson(path.join(rawDir, "manifest.json"), manifest);
  log(`[build] full run (${mode}) written to ${rawDir} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return { manifest, plan: "full", changed: true, startedAt: startedAt.toISOString() };
}

// ---------------------------------------------------------------- reporting (GitHub job summary / console)
function report(manifest, { log = console.log, plan = (manifest && manifest.plan) || "full", changed = true } = {}) {
  if (!manifest) { log("  (nothing was built)"); return; }
  const only = plan === "fast" ? ["details"] : null;             // a fast run only touched the details
  const rows = Object.entries(manifest.feeds).filter(([name]) => !only || only.includes(name)).map(([name, f]) => {
    const state = f.ok ? "✅ ok" : f.stale ? "⚠️ stale (kept last good copy)" : "❌ unavailable";
    return { name, state, count: f.count ?? "", at: f.at || "", error: f.error || "" };
  });
  for (const r of rows) log(`  ${r.name.padEnd(9)} ${r.state}${r.count !== "" ? `  · ${r.count} item(s)` : ""}${r.error ? `\n            ${r.error}` : ""}`);
  if (process.env.GITHUB_ACTIONS) {
    for (const r of rows) if (r.error) console.log(`::${r.state.startsWith("❌") ? "error" : "warning"} title=Feed ${r.name}::${r.error.replace(/\r?\n/g, " ")}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const md = ["### IPO Radar — data update", "", `Run: **${plan}**${changed ? "" : " — nothing to publish"} · built ${manifest.generatedAt} (${manifest.mode}, ${manifest.timezone})`, "",
      "| Feed | Status | Items | Note |", "|---|---|---|---|",
      ...rows.map((r) => `| ${r.name} | ${r.state} | ${r.count} | ${String(r.error).replace(/\|/g, "\\|")} |`), "",
      `Details: ${manifest.details.refreshed} refreshed, ${manifest.details.kept} kept, ${manifest.details.failed} failed (of ${manifest.details.total}).`, ""].join("\n");
    try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md); } catch (_) { /* optional */ }
  }
}

// Values for the next workflow steps ("changed" decides whether the site is deployed).
function setOutputs(obj) {
  if (!process.env.GITHUB_OUTPUT) return;
  try { fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(obj).map(([k, v]) => `${k}=${v}\n`).join("")); } catch (_) { /* optional */ }
}

// ---------------------------------------------------------------- CLI
async function main(argv) {
  const root = path.resolve(__dirname, "..");
  const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt; };
  const demo = argv.includes("--demo");
  const plan = demo ? "full" : arg("--mode", process.env.BUILD_MODE || "full");
  if (!["full", "fast", "auto"].includes(plan)) throw new Error(`--mode must be full, fast or auto (got "${plan}")`);
  const rawDir = path.resolve(root, arg("--raw", demo ? ".cache/demo-data" : ".cache/data"));   // private snapshot, never deployed
  const outDir = path.resolve(root, arg("--out", "site/data"));                                    // what the site serves
  const debugDir = path.resolve(root, ".cache", "market-debug");
  // If a source address ever shows up in a log line, GitHub replaces it with ***.
  if (process.env.GITHUB_ACTIONS) for (const v of privacy.maskValues()) console.log(`::add-mask::${v}`);

  let fetchImpl, now, mode = "live";
  if (demo) {
    const d = require("./demo-source");
    fetchImpl = d.demoFetch; now = () => d.DEMO_NOW; mode = "demo";
    fs.rmSync(rawDir, { recursive: true, force: true });       // a demo never mixes with real data
  }
  const result = await build({ rawDir, plan, fetchImpl, now, debugDir, mode });
  report(result.manifest, { plan: result.plan, changed: result.changed });
  // Publish when there is something new (or nothing published yet). A run with nothing new deploys nothing.
  if (result.changed || !fs.existsSync(path.join(outDir, "manifest.json"))) {
    if (result.manifest) publisher.publish({ rawDir, outDir, staticDir: path.resolve(root, "site"), log: console.log });
  }
  setOutputs({ changed: result.changed ? "true" : "false", plan: result.plan });
  return result;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(() => process.exit(0), (e) => { console.error("[build] fatal:", e && e.stack || e); process.exit(1); });
}

module.exports = { build, report, publicMsg, TUNE, decidePlan, openToday, istDate };
