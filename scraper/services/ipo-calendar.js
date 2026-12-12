// ============================================================================
// main/services/ipo-calendar.js
// IPO EVENT CALENDAR — feeds the "Calendar" tab of the IPO screen.
//
// One public page lists, day by day, which IPOs OPEN, CLOSE, get their ALLOTMENT, LIST (or are
// already LISTED), plus exchange holidays. This module reads it into a flat list of events:
//
//   { id, date:"YYYY-MM-DD", kind:"open|closing|allotment|listing|listed|other|holiday",
//     name, slug, marketId, board:"Mainboard|SME|", exchange:"BSE SME|NSE SME|", label, estimated, existingIpoId }
//
// Safety rules (the main app must never be affected by this file):
//   * Read-only. Nothing here writes to My IPOs, the database or any setting.
//   * Network use is lazy: the page is only downloaded when the tab asks for it, cached for
//     CACHE_MS, and after a failure it is not retried for FAIL_HOLD_MS (Refresh bypasses that).
//   * The page is read as text, not through class names or a DOM: date headings and entry links
//     ("<name> MAINBOARD OPEN"), so a markup change does not matter — only the printed wording.
//   * If the page loads but no IPO events can be recognised (layout change, or it is filled in by a
//     script), the calendar is built from the Live market list instead — the same open / close
//     dates, plus allotment and listing dates marked as estimates — so the tab keeps working.
//   * A failed refresh serves the last good calendar as "stale"; list() throws only when there is
//     nothing at all to show, and then with a neutral message.
//
// Pure helpers are exported for unit tests; network goes through the injectable `fetchImpl`.
// ============================================================================

const fs = require("fs");
const path = require("path");
const CFG = require("../config/market-urls");
const M = require("./market-data");
const { IPO_CALENDAR: C } = CFG;

const pad2 = (n) => String(n).padStart(2, "0");
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const KIND_ORDER = { holiday: -1, open: 0, closing: 1, allotment: 2, listing: 3, listed: 4, other: 5 };

const isoOf = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad2(m)}-${pad2(d)}` : "";
};
const todayISO = (now) => `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
const shiftISO = (iso, days) => { const t = new Date(iso + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + days); return t.toISOString().slice(0, 10); };

const NOT_AN_IPO = new RegExp(CFG.URLS.NOT_AN_IPO, "i");
const BLOCK = "div|p|li|ul|ol|h[1-6]|section|article|header|footer|main|aside|tr|table|nav|button|dl|dt|dd";
const ENTRY_LINK = /<a\b[^>]*?\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi;
const SLUG_OF = /\/(?:ipo|sme-ipo)\/([a-z0-9][a-z0-9-]*)\/?(?:[?#].*)?$/i;
const MARK_A = "\u0001", MARK_B = "\u0002";

// "Tue, 8 Dec 2026" / "8 December 2026" / "Tuesday 8th Dec, 2026 Market Holiday"
const DATE_LINE = /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b\s*(.*)$/i;
// "Milestone Gears MAINBOARD OPEN" / "Mother Agri Food BSE SME OPEN" — name, segment badge, status word
const ENTRY_TEXT = /^(.+?)\s+(MAIN\s*-?\s*BOARD|(?:BSE|NSE)\s+SME|SME)\s+([A-Za-z]+)$/i;
const IGNORE_LINE = /^(?:today|tomorrow|yesterday|\d+\s+events?|add reminder|no events?|loading.*)$/i;
const HOLIDAY_WORD = /market\s+holiday|trading\s+holiday/i;

const clean = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();

// HTML -> lines. Entry links become ONE marked line each ("\u0001slug\u0002text"); block tags and buttons break lines.
// Only script / style / svg / comments are dropped — <template> and hidden blocks are kept, because a page that
// streams its content in may carry the events there.
function toLines(html) {
  let s = String(html == null ? "" : html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1\s*>/gi, " ");
  s = s.replace(ENTRY_LINK, (all, href, inner) => {
    const m = SLUG_OF.exec(String(href || "").trim());
    if (!m || NOT_AN_IPO.test(m[1])) return all;
    const text = clean(M.decodeEntities(String(inner).replace(/<[^>]*>/g, " ")).replace(/ /g, " "));
    return text ? `\n${MARK_A}${m[1].toLowerCase()}${MARK_B}${text}\n` : " ";
  });
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(new RegExp(`</?(?:${BLOCK})\\b[^>]*>`, "gi"), "\n").replace(/<[^>]*>/g, " ");
  s = M.decodeEntities(s).replace(/ /g, " ");
  return s.split("\n").map(clean).filter(Boolean);
}

function boardOf(badge) {
  const b = clean(badge).toUpperCase();
  if (/SME/.test(b)) return { board: "SME", exchange: /^(BSE|NSE)\s+SME$/.test(b) ? b : "" };
  return { board: "Mainboard", exchange: "" };
}
const kindOf = (word) => C.KINDS[String(word || "").toUpperCase()] || "other";

// One entry link's text -> event fields, or null when it is not "<name> <badge> <status>".
function parseEntry(slug, text) {
  const m = ENTRY_TEXT.exec(clean(text));
  if (!m) return null;
  const name = M.scrub(m[1]);
  if (!name || name.length < 2) return null;
  const b = boardOf(m[2]);
  const kind = kindOf(m[3]);
  return { kind, slug, marketId: slug, name, board: b.board, exchange: b.exchange, label: kind === "other" ? clean(m[3]).toLowerCase() : "" };
}

const sortEvents = (a, b) => a.date.localeCompare(b.date) || (KIND_ORDER[a.kind] ?? 5) - (KIND_ORDER[b.kind] ?? 5) || String(a.name || a.label).localeCompare(String(b.name || b.label));

// The calendar page -> { events, days }. Never throws on odd input.
function parseCalendar(html) {
  const events = [], seen = new Set();
  let cur = "", daysSeen = 0, holiday = null;
  const add = (ev) => { const id = `${ev.date}|${ev.kind}|${ev.slug || ev.label}`; if (seen.has(id)) return; seen.add(id); events.push({ id, estimated: false, ...ev }); };
  const flushHoliday = () => { if (holiday) { add({ date: holiday.date, kind: "holiday", name: "", slug: "", marketId: "", board: "", exchange: "", label: holiday.label || "Market holiday" }); holiday = null; } };
  try {
    for (const line of toLines(html)) {
      if (line.charCodeAt(0) === 1) {                                              // an entry link
        flushHoliday();
        const i = line.indexOf(MARK_B);
        const ev = cur && i > 0 ? parseEntry(line.slice(1, i), line.slice(i + 1)) : null;
        if (ev) add({ date: cur, ...ev });
        continue;
      }
      const d = DATE_LINE.exec(line);
      const mon = d && MONTHS[d[2].slice(0, 3).toLowerCase()];
      if (d && mon && isoOf(+d[3], mon, +d[1])) {
        flushHoliday();
        cur = isoOf(+d[3], mon, +d[1]); daysSeen++;
        if (HOLIDAY_WORD.test(d[4] || "")) holiday = { date: cur, label: "" };
        continue;
      }
      if (!cur || IGNORE_LINE.test(line)) continue;
      if (HOLIDAY_WORD.test(line)) { flushHoliday(); holiday = { date: cur, label: "" }; continue; }
      if (holiday && !holiday.label && line.length <= 80) { holiday.label = line; flushHoliday(); }
    }
    flushHoliday();
  } catch (_) { /* a page we cannot read is "no events", never an error */ }
  return { events: events.sort(sortEvents), days: daysSeen };
}

// ---------------------------------------------------------------------------
// Fallback: the same calendar built from the Live market list rows (and the exchange holiday list).
// ---------------------------------------------------------------------------
function deriveEvents(rows, holidayRows, now = new Date()) {
  const today = todayISO(now);
  const from = shiftISO(today, -C.DERIVE_BEFORE_DAYS), to = shiftISO(today, C.DERIVE_AFTER_DAYS);
  const events = [], seen = new Set();
  const add = (ev) => { if (!ev.date || ev.date < from || ev.date > to) return; const id = `${ev.date}|${ev.kind}|${ev.slug || ev.label}`; if (seen.has(id)) return; seen.add(id); events.push({ id, estimated: false, ...ev }); };
  for (const r of rows || []) {
    if (!r || !r.name) continue;
    const slug = r.slug || r.marketId || "";
    const board = r.board === "SME" ? "SME" : r.board === "Mainboard" ? "Mainboard" : "";
    const exchange = board === "SME" && /^(BSE|NSE)\s+SME$/i.test(String(r.exchange || "")) ? String(r.exchange).toUpperCase() : "";
    const base = { name: M.scrub(r.name), slug, marketId: r.marketId || slug, board, exchange, label: "" };
    add({ ...base, date: r.openDate, kind: "open" });
    add({ ...base, date: r.closeDate, kind: "closing" });
    add({ ...base, date: r.allotmentDate, kind: "allotment", estimated: !!r.datesEstimated });
    add({ ...base, date: r.listingDate, kind: r.status === "Listed" || (r.listingDate && r.listingDate <= today) ? "listed" : "listing", estimated: !!r.datesEstimated });
  }
  for (const h of holidayRows || []) {
    if (h && h.date) add({ date: h.date, kind: "holiday", name: "", slug: "", marketId: "", board: "", exchange: "", label: clean(h.description) || "Market holiday" });
  }
  return events.sort(sortEvents);
}

// ---------------------------------------------------------------------------
// Service
//   liveRows()    -> Live market list rows        (optional; enables the fallback calendar)
//   holidayRows() -> exchange holiday rows        (optional; used by the fallback calendar only)
//   db            -> only to mark events whose IPO is already in My IPOs
// ---------------------------------------------------------------------------
function createService({ fetchImpl, now = () => new Date(), debugDir, db, liveRows, holidayRows } = {}) {
  const doFetch = fetchImpl || require("./net-fetch").defaultFetch;
  let cache = null;                 // { at, events, fetchedAt, source, warning }
  let fail = null;                  // { at, message }
  let inflight = null;

  async function http(url) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), C.TIMEOUT_MS);
    try {
      const res = await doFetch(url, { signal: ctl.signal, headers: { "User-Agent": CFG.TUNING.USER_AGENT, Accept: "text/html,application/xhtml+xml,*/*", "Accept-Language": "en-IN,en;q=0.9" } });
      if (!res || !res.ok) throw new Error(`The IPO calendar source returned HTTP ${res && res.status}.`);
      return await res.text();
    } catch (e) {
      if (e && e.name === "AbortError") throw new Error(`The IPO calendar source timed out after ${C.TIMEOUT_MS / 1000}s.`);
      if (e && /HTTP \d+/.test(String(e.message))) throw e;
      const detail = [e && e.message, e && e.cause && (e.cause.code || e.cause.message)].filter(Boolean).join(" — ");
      throw new Error("Cannot reach the IPO calendar source (" + (M.scrub(detail) || "unknown network error") + ").");     // scrub: the raw error can name the site
    } finally { clearTimeout(t); }
  }
  function saveDebug(name, html) {
    if (!debugDir) return "";
    try { fs.mkdirSync(debugDir, { recursive: true }); const f = path.join(debugDir, name.replace(/[^a-z0-9._-]/gi, "_") + ".html"); fs.writeFileSync(f, html); return f; } catch (_) { return ""; }
  }

  async function derived() {
    if (typeof liveRows !== "function") return [];
    const rows = await liveRows();
    let hol = [];
    try { if (typeof holidayRows === "function") hol = await holidayRows(); } catch (_) { hol = []; }
    return deriveEvents(rows, hol, now());
  }

  async function download() {
    let pageErr = null, html = "", page = null;
    try { html = await http(C.PAGE); page = parseCalendar(html); } catch (e) { pageErr = e; }
    if (page && page.events.filter(e => e.kind !== "holiday").length >= C.MIN_EVENTS_OK) {
      return { events: page.events, fetchedAt: now().toISOString(), source: "calendar", warning: "" };
    }
    let alt = [], altErr = null;
    try { alt = await derived(); } catch (e) { altErr = e; }
    if (alt.some(e => e.kind !== "holiday")) {
      const saved = html ? saveDebug("ipo-calendar-page", html) : "";
      const why = pageErr ? pageErr.message : "The calendar page loaded but no events were recognised in it" + (saved ? ` (raw page saved to ${saved})` : "");
      return { events: alt, fetchedAt: now().toISOString(), source: "live", warning: `${why.replace(/[.\s]+$/, "")} — showing the dates of the Live market list instead; allotment and listing dates are estimates.` };
    }
    if (html && !pageErr) {
      const saved = saveDebug("ipo-calendar-page", html);
      throw new Error("The IPO calendar page loaded but no events were recognised — its layout may have changed (see IPO_CALENDAR in main/config/market-urls.js)." + (saved ? ` Raw page saved to ${saved}.` : ""));
    }
    throw pageErr || altErr || new Error("The IPO calendar source returned nothing.");
  }

  // Mark events whose IPO is already saved in My IPOs. Never throws.
  async function decorate(c, stale, warning) {
    let ipos = [];
    try { ipos = db ? await db.list("ipos", { limit: 1e9 }) : []; } catch (_) { ipos = []; }
    const events = c.events.map(e => {
      if (!e.slug) return { ...e, existingIpoId: null };
      let ex = null;
      try { ex = M.findExisting({ marketId: e.marketId || e.slug, name: e.name }, ipos); } catch (_) { ex = null; }
      return { ...e, existingIpoId: ex ? ex.ipoId : null };
    });
    return { events, fetchedAt: c.fetchedAt, stale, warning: warning != null ? warning : c.warning, source: c.source };
  }

  // -> { events, fetchedAt, stale, warning, source }. Throws only when there is nothing at all to show.
  async function list({ force = false } = {}) {
    const t = Date.now();
    if (!force && cache && t - cache.at < C.CACHE_MS) return decorate(cache, false);
    if (!force && fail && t - fail.at < C.FAIL_HOLD_MS) {
      if (cache) return decorate(cache, true, fail.message);
      throw new Error(fail.message);
    }
    if (!inflight) inflight = download().finally(() => { inflight = null; });
    try {
      const r = await inflight;
      cache = { at: Date.now(), ...r }; fail = null;
      return decorate(cache, false);
    } catch (e) {
      fail = { at: Date.now(), message: e.message };
      if (cache) { cache.at = 0; return decorate(cache, true, e.message); }       // no longer "fresh": served as stale until a download works
      throw e;
    }
  }

  return { list, _clearCache() { cache = null; fail = null; inflight = null; } };
}

module.exports = { parseCalendar, parseEntry, deriveEvents, toLines, sortEvents, createService };
