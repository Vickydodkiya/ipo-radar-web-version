// ============================================================================
// scraper/privacy.js — the data sources are never named on the site.
//
// Everything that reaches the public files (data, messages, warnings) passes through here. The names are
// derived from the configured addresses (scraper/config/sources.js), whatever they are.
// ============================================================================
"use strict";

const CFG = require("./config/market-urls");
const marketData = require("./services/market-data");

const MIN_LABEL = 4;                                   // shorter labels would also hit ordinary words
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch (_) { return ""; } };

// Every configured address: full URL, host name, and the host's first label ("example" for www.example.com).
const ADDRESSES = [CFG.URLS.SITE, ...CFG.URLS.LIST_PAGES, ...CFG.GMP_FALLBACK.PAGES, CFG.IPO_CALENDAR.PAGE, CFG.EXCHANGE_HOLIDAYS.PAGE, CFG.EXCHANGE_HOLIDAYS.API];
const HOSTS = [...new Set(ADDRESSES.map(hostOf).filter(Boolean))];
const LABELS = [...new Set(HOSTS.map((h) => h.replace(/^www\./, "").split(".")[0]).filter((l) => l.length >= MIN_LABEL && /^[a-z0-9-]+$/.test(l)))];
const rxEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// URL / host mention, or the bare label — case-insensitive. (The primary site's name is also handled by marketData.scrub.)
const HOST_RX = HOSTS.length
  ? new RegExp(`(?:https?:\\/\\/)?(?:[a-z0-9-]+\\.)*(?:${HOSTS.map((h) => rxEsc(h.replace(/^www\./, ""))).join("|")})(?::\\d+)?(?:\\/[^\\s)"']*)?` + (LABELS.length ? `|\\b(?:${LABELS.map(rxEsc).join("|")})\\b` : ""), "gi")
  : null;
// Stricter, for the final check of the finished files: the longer names and every host, even inside a longer word.
const STRICT = [...HOSTS.map((h) => h.replace(/^www\./, "")), ...LABELS.filter((l) => l.length >= 5)];
const STRICT_RX = STRICT.length ? new RegExp(STRICT.map(rxEsc).join("|"), "i") : null;

const squash = (t) => t.replace(/\s{2,}/g, " ").trim();
/** Text for the public files: no names, no addresses. */
function scrubText(s) {
  const orig = squash(String(s == null ? "" : s));
  let t = marketData.scrub(orig);
  if (HOST_RX) t = t.replace(HOST_RX, "");
  t = squash(t);
  return t === orig ? t : t.replace(/\s+([.,;:!?])/g, "$1");           // something was removed: close the gap it left
}
/** True when `s` still names or links a source (i.e. scrubbing would change it). */
const leaks = (s) => { const t = String(s == null ? "" : s); return scrubText(t) !== t.replace(/\s{2,}/g, " ").trim(); };

// Messages that end up in logs / the job summary: no names, no machine paths, and point at this repo's config files.
function publicMsg(e) {
  let t = String((e && e.message) || e || "unknown error");
  t = marketData.scrub(t);
  if (HOST_RX) t = t.replace(HOST_RX, "the source");
  return t
    .replace(/\s*Raw page saved to \S+/g, " (the raw page can be kept with the manual “debug” run option.)")
    .replace(/\bmain\/config\/market-urls\.js\b/g, "scraper/config/market-urls.js")
    .replace(/\s+/g, " ").trim().slice(0, 400);
}

// The values GitHub should hide if they ever show up in a log line (::add-mask::).
// Only when the addresses come from a secret: built-in ones are in the repository anyway, and hiding them would make logs unreadable.
function maskValues() {
  if (require("./config/sources").from !== "secret") return [];
  return [...new Set([...ADDRESSES, ...HOSTS, ...LABELS].filter(Boolean))];
}

module.exports = { HOSTS, LABELS, HOST_RX, STRICT_RX, scrubText, publicMsg, leaks, maskValues };
