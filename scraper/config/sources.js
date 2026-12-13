// ============================================================================
// scraper/config/sources.js — where the data is read from.
//
// The four addresses are deliberately NOT stored in this repository: the repo (and the Pages site) should never
// show where the data comes from. They are read, in this order, from
//
//   1. the environment variable  IPO_SOURCES   (on GitHub: the repository secret of that name)
//   2. the file  scraper/config/sources.local.json   (for running on your own computer; it is git-ignored)
//
// both holding one JSON object:
//
//   { "site": "https://…",            the IPO list / details site (no trailing slash)
//     "gmp": "https://…",             the grey-market premium table page
//     "holidayPage": "https://…",     the exchange's holiday page
//     "holidayApi": "https://…" }     the exchange's holiday JSON feed
//
// The first word of each host name (e.g. "example" for www.example.com) is also removed from every text on the site and
// checked for before anything is published, so it should be a distinctive name, not an everyday word.
// Error texts here never contain the values.
// ============================================================================
"use strict";

const fs = require("fs");
const path = require("path");

const KEYS = ["site", "gmp", "holidayPage", "holidayApi"];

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
  const env = process.env.IPO_SOURCES;
  if (env && env.trim()) return parse(env, "The IPO_SOURCES secret");
  const file = path.join(__dirname, "sources.local.json");
  if (fs.existsSync(file)) return parse(fs.readFileSync(file, "utf8"), "scraper/config/sources.local.json");
  throw fail("The data sources are not configured. Add the repository secret IPO_SOURCES (Settings → Secrets and variables → Actions) — see the README, step 2.");
}

module.exports = load();
