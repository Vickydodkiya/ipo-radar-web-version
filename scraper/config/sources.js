// ============================================================================
// scraper/config/sources.js — where the data is read from.
//
// Works with NO setup (like the first version): the built-in addresses below are used. They are never shown on the
// site: the pages and every file the site serves are scrubbed of them (scraper/privacy.js) and checked before
// each publish.
//
// To keep the addresses out of the repository as well, set them in ONE of these (first one that is valid wins):
//
//   1. the environment variable  IPO_SOURCES   (on GitHub: a repository secret of that name)
//   2. the file  scraper/config/sources.local.json   (on your own computer; git-ignored)
//
// holding one JSON object with the four addresses (all https://):
//
//   { "site": "https://…",  "gmp": "https://…",  "holidayPage": "https://…",  "holidayApi": "https://…" }
//
// then replace the BUILT_IN object below with the same four keys but empty strings. A secret that is present but
// not valid never stops the updates: the build says so in its log and carries on with the built-in addresses.
// Error texts here never contain the values.
// ============================================================================
"use strict";

const fs = require("fs");
const path = require("path");

const KEYS = ["site", "gmp", "holidayPage", "holidayApi"];

// What is used when no secret / local file is given. Empty strings = "must be configured".
const BUILT_IN = {
  site: "https://www.ipoji.com",
  gmp: "https://www.investorgain.com/report/ipo-gmp-live/331/",
  holidayPage: "https://www.nseindia.com/resources/exchange-communication-holidays",
  holidayApi: "https://www.nseindia.com/api/holiday-master?type=trading"
};

function fail(message) {
  const e = new Error(message);
  e.code = "NO_SOURCES";
  return e;
}

function parse(text, from) {
  let j;
  try { j = JSON.parse(text); } catch (_) { throw fail(`${from} is not valid JSON.`); }
  const out = {};
  for (const k of KEYS) {
    const v = j && typeof j[k] === "string" ? j[k].trim() : "";
    let u = null;
    try { u = new URL(v); } catch (_) { /* reported below */ }
    if (!u || u.protocol !== "https:") throw fail(`${from}: "${k}" must be a full https:// address.`);
    out[k] = k === "site" ? v.replace(/\/+$/, "") : v;
  }
  return Object.freeze(out);
}

function load() {
  const warn = (m) => console.error(process.env.GITHUB_ACTIONS ? `::warning title=IPO_SOURCES ignored::${m}` : `[sources] ${m}`);
  let from = "built-in", cfg = null;
  const env = process.env.IPO_SOURCES;
  if (env && env.trim()) {
    try { cfg = parse(env, "The IPO_SOURCES secret"); from = "secret"; }
    catch (e) { warn(`${e.message} Using the built-in addresses instead.`); }
  }
  if (!cfg) {
    const file = path.join(__dirname, "sources.local.json");
    if (fs.existsSync(file)) {
      try { cfg = parse(fs.readFileSync(file, "utf8"), "scraper/config/sources.local.json"); from = "local"; }
      catch (e) { warn(`${e.message} Using the built-in addresses instead.`); }
    }
  }
  if (!cfg) {
    if (!KEYS.every((k) => BUILT_IN[k])) throw fail("The data sources are not configured. Set the IPO_SOURCES secret or scraper/config/sources.local.json (see scraper/config/sources.js).");
    cfg = parse(JSON.stringify(BUILT_IN), "the built-in addresses");
  }
  return Object.freeze({ ...cfg, from });
}

module.exports = load();
