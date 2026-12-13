// ============================================================================
// scraper/publish.js — turns the private snapshot of the build into the PUBLIC data files (site/data/).
//
// The build keeps everything it learned in a private folder (never deployed). What the website serves is a
// different, deliberately "dumb" set of files:
//
//   * only the values the pages draw — no feed names, no parser diagnostics, no error texts from the sources;
//   * IPO identifiers are opaque (a keyed hash), so no file name or value mirrors an address of the sources;
//   * every text is scrubbed of source names / addresses, and the finished files are scanned once more —
//     if anything still names a source the publish FAILS and the site keeps its previous data.
//
//   data/manifest.json        { v, at, main, mode? }   when the data was refreshed (at = any refresh, main = the lists)
//   data/market.json          Live market list
//   data/gmp.json             GMP Board
//   data/calendar.json        IPO calendar
//   data/details/<id>.json    one IPO's full details
// ============================================================================
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const privacy = require("./privacy");

const GENERIC_ERROR = "The data is not available right now. Please try again a little later.";
const OUTDATED_NOTE = "Some figures may be slightly out of date.";
const KEEP_WARNINGS = [/^Price band not published yet/i, /^Live subscription figures are not published yet/i];
const OUTDATED_WARNINGS = /last saved copy|unavailable|could not|layout|fields were recognised|backup|source/i;
// Keys that only describe where / how a value was obtained. Dropped wherever they appear.
const DROP_KEYS = new Set(["source", "gmpSource", "gmpUpdated", "via", "_fields", "schema", "warning", "warnings", "stale", "error", "debug", "url", "href", "link"]);

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return null; } }
const usable = (j) => j && !j.unavailable;

function publish({ rawDir, outDir, staticDir = null, salt = process.env.IPO_ID_SALT || "ipo-radar", log = () => {} }) {
  const idOf = (slug) => "i" + crypto.createHmac("sha256", String(salt)).update(String(slug)).digest("hex").slice(0, 12);

  const clean = (node) => {
    if (typeof node === "string") return privacy.scrubText(node);
    if (Array.isArray(node)) return node.map(clean);
    if (node && typeof node === "object") {
      const o = {};
      for (const [k, v] of Object.entries(node)) if (!DROP_KEYS.has(k)) o[k] = clean(v);
      return o;
    }
    return node;
  };
  const unavailable = () => ({ unavailable: true, error: GENERIC_ERROR });

  const files = new Map();                                   // relative path -> object

  // ---- Live market -----------------------------------------------------------------------------------------
  const market = readJson(path.join(rawDir, "market.json"));
  files.set("market.json", !usable(market) ? unavailable() : {
    fetchedAt: market.fetchedAt,
    rows: (market.rows || []).map((r) => { const id = idOf(r.marketId || r.slug); return clean({ ...r, marketId: id, slug: id }); })
  });

  // ---- GMP Board ---------------------------------------------------------------------------------------------
  const gmp = readJson(path.join(rawDir, "gmp.json"));
  files.set("gmp.json", !usable(gmp) ? unavailable() : { fetchedAt: gmp.fetchedAt, rows: (gmp.rows || []).map(clean) });

  // ---- Calendar ------------------------------------------------------------------------------------------------
  const cal = readJson(path.join(rawDir, "calendar.json"));
  files.set("calendar.json", !usable(cal) ? unavailable() : {
    fetchedAt: cal.fetchedAt,
    events: (cal.events || []).map((e) => {
      const slug = e.marketId || e.slug;
      if (!slug) return clean(e);
      const id = idOf(slug);
      return clean({ ...e, marketId: id, slug: id, id: [e.date, e.kind, id].join("|") });
    })
  });

  // ---- Details --------------------------------------------------------------------------------------------------
  const detailsRaw = path.join(rawDir, "details");
  let nDetails = 0;
  try {
    for (const f of fs.readdirSync(detailsRaw)) {
      if (!f.endsWith(".json")) continue;
      const d = readJson(path.join(detailsRaw, f));
      if (!d || !d.slug) continue;
      const id = idOf(d.slug);
      const out = clean({ ...d, slug: id });
      const warns = []; let outdated = false;
      for (const w of Array.isArray(d.warnings) ? d.warnings : []) {
        if (KEEP_WARNINGS.some((rx) => rx.test(w))) warns.push(w);
        else if (OUTDATED_WARNINGS.test(w)) outdated = true;
      }
      if (outdated) warns.push(OUTDATED_NOTE);
      if (warns.length) out.warnings = warns;
      files.set(`details/${id}.json`, out);
      nDetails++;
    }
  } catch (_) { /* no details yet */ }

  // ---- Manifest ----------------------------------------------------------------------------------------------------
  const rawManifest = readJson(path.join(rawDir, "manifest.json")) || {};
  const at = rawManifest.generatedAt || new Date().toISOString();
  files.set("manifest.json", { v: 1, at, main: rawManifest.mainAt || at, ...(rawManifest.mode === "demo" ? { mode: "demo" } : {}) });

  // ---- Leak guard: nothing that names or links a source may leave this function ----------------------------------------
  const hostRx = privacy.HOST_RX ? new RegExp(privacy.HOST_RX.source, "i") : null, strictRx = privacy.STRICT_RX;
  const stringsOf = function* (n) { if (typeof n === "string") yield n; else if (Array.isArray(n)) for (const x of n) yield* stringsOf(x); else if (n && typeof n === "object") for (const [k, v] of Object.entries(n)) { yield k; yield* stringsOf(v); } };
  for (const [name, obj] of files) {
    const text = JSON.stringify(obj);
    if ((hostRx && hostRx.test(text)) || (strictRx && strictRx.test(text))) throw new Error(`Publish stopped: ${name} still names a data source.`);
    for (const s of stringsOf(obj)) if (privacy.leaks(s)) throw new Error(`Publish stopped: ${name} still names a data source.`);
  }

  // The pages themselves (html / js / css) are part of what is served too: they must not name a source either.
  if (staticDir) {
    const skip = path.resolve(outDir);
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => { const f = path.join(d, e.name); return path.resolve(f) === skip || e.name.includes(".new-") ? [] : e.isDirectory() ? walk(f) : [f]; });
    for (const f of walk(staticDir)) {
      if (!/\.(html|js|css|json|svg|txt|webmanifest)$/i.test(f)) continue;
      const text = fs.readFileSync(f, "utf8");
      if ((hostRx && hostRx.test(text)) || (strictRx && strictRx.test(text))) throw new Error(`Publish stopped: ${path.relative(staticDir, f).split(path.sep).join("/")} still names a data source.`);
    }
  }

  // ---- Write (all files, then swap folders: the site never serves a half-written set) ------------------------------------
  const tmp = `${outDir}.new-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [name, obj] of files) {
    const file = path.join(tmp, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(obj));
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.renameSync(tmp, outDir);
  log(`[publish] ${files.size} public files written to ${outDir} (${nDetails} IPO detail files)`);
  return { files: files.size, details: nDetails, idOf };
}

module.exports = { publish, GENERIC_ERROR, OUTDATED_NOTE };
