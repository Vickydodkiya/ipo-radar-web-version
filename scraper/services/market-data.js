// ============================================================================
// main/services/market-data.js
// "Live market" feed for the IPO view.
//
// The source publishes NO public API; its pages are server-rendered HTML. This
// module reads those pages and turns them into the app's own IPO shape. It never
// depends on markup class names — it converts a page to plain-text lines (keeping
// the h1–h4 headings as section boundaries) and finds values by their printed
// LABEL ("Lot size", "Qualified Institutional Buyers (QIBs)", …). Labels, URLs and
// tuning knobs all come from main/config/market-urls.js, so when the site changes
// wording or paths you edit that one file.
//
//   list()            home page(s)  -> card rows for the "Live market" grid.
//                     ONLY IPOs whose open + close dates are announced are kept;
//                     filter tabs, "coming soon" and TBA cards are dropped.
//   details(slug)     the IPO's own page + its subscription page + its GMP page
//                     -> everything shown in the overlay (basic details, timeline,
//                        GMP observations, subscription, lots, reservation,
//                        valuation, financials, company, contact …)
//   prepareCreate()   details -> a new `ipos` record (app schema names). Built from
//                     the IPO's own detail pages, never from the list cards.
//   update()          details -> a safe PATCH of an existing `ipos` record
//
// Dates: refund / unblock-funds / demat-credit date is ALWAYS "next working day
// after the allotment date" (weekends + exchange holidays skipped — see
// services/working-days.js), whatever the page says.
//
// Pure helpers (htmlToLines, parse*, to*Record, …) are exported for unit tests;
// network access only happens through the injectable `fetchImpl`.
// Every failure surfaces as an Error to the UI; manual IPO entry is unaffected.
// Nothing in here names the source site in any user-visible text.
// ============================================================================

const fs = require("fs");
const path = require("path");
const CFG = require("../config/market-urls");
const { URLS, LABELS, CATEGORY_PATTERNS, FINANCIAL_ROWS, TUNING } = CFG;
const { nextWorkingDay, addWorkingDays } = require("./working-days");

// ---------------------------------------------------------------------------
// Tiny helpers
// ---------------------------------------------------------------------------
const pad2 = (n) => String(n).padStart(2, "0");
const MON = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };
const monthNo = (s) => MON[String(s || "").slice(0, 3).toLowerCase()] || 0;
// Local calendar date (the user's own "today"), NOT the UTC date — an IPO that opens
// on the 14th must read "Open" from 00:00 IST, not from 05:30 IST.
const todayISO = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const round = (n, d = 2) => { const k = Math.pow(10, d); return Math.round(n * k) / k; };
const uniq = (arr) => [...new Set(arr)];

// Number from text: handles ₹, commas (Indian grouping), unicode minus, "(12.3)" negatives, "₹6.66/-".
function parseNum(s) {
  if (s == null) return 0;
  let t = String(s).replace(/&#8377;|₹|Rs\.?|,|\s/g, "").replace(/[−–—]/g, "-");
  const neg = /^\(.*\)$/.test(t);
  const m = t.match(/-?\d+(?:\.\d+)?/);
  if (!m) return 0;
  const x = parseFloat(m[0]);
  return Number.isFinite(x) ? (neg ? -Math.abs(x) : x) : 0;
}
const hasNum = (s) => /\d/.test(String(s || ""));
// Like parseNum but null when the text has no number at all ("-", "N/A", "").
const numOrNull = (s) => (hasNum(s) ? parseNum(s) : null);

// The source's own name / address must never reach the UI or the saved records.
// The brand is the site's own host label (e.g. "example" for www.example.com), matched loosely ("Example", "EX-AMPLE").
const SITE_HOST = (() => { try { return new URL(URLS.SITE).hostname.replace(/^www\./, ""); } catch (_) { return ""; } })();
const BRAND_LABEL = SITE_HOST.split(".")[0];
const rxEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BRAND_LOOSE = BRAND_LABEL.length >= 4 ? BRAND_LABEL.split("").map(rxEsc).join("[\\s-]?") : "";
const BRAND_TEST = SITE_HOST ? new RegExp((BRAND_LOOSE ? `${BRAND_LOOSE}\\b|` : "") + rxEsc(SITE_HOST), "i") : /(?!)/;
const BRAND_ALL = SITE_HOST ? new RegExp(`(?:https?:\\/\\/)?(?:www\\.)?${rxEsc(SITE_HOST)}\\S*` + (BRAND_LOOSE ? `|\\b${BRAND_LOOSE}\\b` : ""), "gi") : /(?!)/g;
const hasBrand = (s) => BRAND_TEST.test(String(s || ""));
const scrub = (s) => String(s == null ? "" : s).replace(BRAND_ALL, "").replace(/\s{2,}/g, " ").trim();
const cleanLines = (lines) => (lines || []).filter(l => !hasBrand(l)).map(l => l.replace(/\u0001/g, ""));

// ---------------------------------------------------------------------------
// Dates — accepts "2026-10-13", "13-10-2026", "13-10-26", "13 Oct 2026", "13th Oct 2026",
// "Oct 13, 2026", "13 Oct 2026, 8:30 AM IST".
// ---------------------------------------------------------------------------
const DATE_RES = [
  /(\d{4})-(\d{2})-(\d{2})/,                                                   // iso
  /(\d{1,2})[-/](\d{1,2})[-/](\d{4})/,                                         // dd-mm-yyyy
  /(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{4})/,          // 13 Oct 2026
  /([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/,                // Oct 13, 2026
  /(?<![\d/-])(\d{1,2})[-/](\d{1,2})[-/](\d{2})(?![\d/-])/                      // dd-mm-yy
];
function findDate(text) {
  const s = String(text == null ? "" : text);
  let m = s.match(DATE_RES[0]); if (m) return { iso: `${m[1]}-${m[2]}-${m[3]}`, index: m.index, len: m[0].length };
  m = s.match(DATE_RES[1]);     if (m) return { iso: `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`, index: m.index, len: m[0].length };
  m = s.match(DATE_RES[2]);     if (m && monthNo(m[2])) return { iso: `${m[3]}-${pad2(monthNo(m[2]))}-${pad2(m[1])}`, index: m.index, len: m[0].length };
  m = s.match(DATE_RES[3]);     if (m && monthNo(m[1])) return { iso: `${m[3]}-${pad2(monthNo(m[1]))}-${pad2(m[2])}`, index: m.index, len: m[0].length };
  m = s.match(DATE_RES[4]);     if (m && +m[2] >= 1 && +m[2] <= 12) return { iso: `20${m[3]}-${pad2(m[2])}-${pad2(m[1])}`, index: m.index, len: m[0].length };
  return null;
}
const toISODate = (v) => { const d = findDate(v); return d ? d.iso : ""; };
// "8:30 AM" / "20:15" -> "08:30" / "20:15"
function findTime(text) {
  const m = String(text || "").match(/(\d{1,2}):(\d{2})\s*([AaPp][Mm])?/);
  if (!m) return "";
  let h = parseInt(m[1], 10); const mi = m[2];
  if (m[3]) { const pm = /p/i.test(m[3]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
  return `${pad2(h)}:${mi}`;
}

// ---------------------------------------------------------------------------
// HTML -> text lines. Table cells are joined with TAB so a row stays on one
// line ("Lot size\t55 shares"); block elements start new lines. No DOM needed.
// ---------------------------------------------------------------------------
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', ndash: "–", mdash: "—", times: "×", rupee: "₹", minus: "−", hellip: "…" };
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch (_) { return " "; }
    }
    return Object.prototype.hasOwnProperty.call(ENT, e.toLowerCase()) ? ENT[e.toLowerCase()] : m;
  });
}
const BLOCK = "tr|p|div|li|ul|ol|h[1-6]|section|article|table|thead|tbody|tfoot|header|footer|main|aside|dl|dt|dd|form|details|summary|figure|figcaption|blockquote|nav|option";
const stripNoise = (html) => String(html == null ? "" : html)
  .replace(/<!--[\s\S]*?-->/g, " ")
  .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, " ");

// A table row is ONE line however its cells are built — the source wraps cell text in <div>/<span>
// blocks, and treating those as line breaks used to split every row across several lines.
function collapseRows(s) {
  return s.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi, (m, inner) => {
    const cells = [];
    inner.replace(/<t([dh])\b[^>]*>([\s\S]*?)<\/t\1\s*>/gi, (mm, k, c) => { cells.push(c.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()); return mm; });
    if (!cells.length) return m;
    while (cells.length && !cells[0]) cells.shift();                 // leading icon / spacer cells
    if (!cells.length) return "\n";
    return "\n" + cells.map((c, i) => (c || (i ? "\u2013" : ""))).join("\t") + "\n";   // an empty inner cell keeps its column
  });
}
// Safety net for non-<table> grids that put every cell on its own line:
// "Label" followed by value-only lines ("₹88", "-₹2", "32%", "1.04x", "-") becomes one tab-joined row.
const VALUE_LINE = /^(?:[-–—]|n\/?a|[+\-−–]?\s*(?:₹|rs\.?)?\s*[+\-−–]?\(?[\d,]+(?:\.\d+)?\)?\s*(?:x|×|%|cr\.?|crores?|lakhs?)?)$/i;
function mergeValueRuns(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const label = ln.indexOf("\t") < 0 && ln.charCodeAt(0) !== 1 && /[A-Za-z]/.test(ln) && ln.length <= 70 && !VALUE_LINE.test(ln);
    if (label) {
      let j = i + 1; const vals = [];
      while (j < lines.length && vals.length < 8 && lines[j].indexOf("\t") < 0 && VALUE_LINE.test(lines[j])) { vals.push(lines[j]); j++; }
      if (vals.length) { out.push([ln, ...vals].join("\t")); i = j - 1; continue; }
    }
    out.push(ln);
  }
  return out;
}

function htmlToLines(html) {
  let s = collapseRows(stripNoise(html));
  s = s.replace(/<\/(td|th)\s*>/gi, "\t")
       .replace(/<br\s*\/?>/gi, "\n")
       .replace(/(<\/(?:span|b|strong|em|i|a|label|small|bdi)>)\s*(?=<(?:span|b|strong|em|i|a|label|small|bdi)\b)/gi, "$1 ")
       .replace(new RegExp(`</?(?:${BLOCK})\\b[^>]*>`, "gi"), "\n")
       .replace(/<[^>]*>/g, "");
  s = decodeEntities(s).replace(/ /g, " ");
  const out = [];
  for (const raw of s.split("\n")) {
    const cells = raw.split("\t").map(c => c.replace(/[ \r\f\v]+/g, " ").trim()).filter(Boolean);
    if (cells.length) out.push(cells.join("\t"));
  }
  return mergeValueRuns(out);
}
const cellsOf = (line) => String(line).split("\t");

// Page -> { lines, headings, section(re), own(re), all(re) }.
//   lines     every text line of the page, in order (headings included as plain lines)
//   section() lines under the first heading whose text matches `re`, INCLUDING its sub-sections
//   own()     only the lines before the next heading of any level
//   all()     the concatenated sections of every heading that matches
const HM = "\u0001";
function htmlToDoc(html, { stripChrome = true } = {}) {
  let s = stripNoise(html);
  if (stripChrome) s = s.replace(/<(nav|footer|dialog)\b[\s\S]*?<\/\1\s*>/gi, " ");
  s = s.replace(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (m, l, inner) => `\n${HM}${l}${HM}${inner.replace(/<[^>]*>/g, " ")}\n`);
  const raw = htmlToLines(s);
  const lines = [], headings = [];
  for (const ln of raw) {
    if (ln.charCodeAt(0) === 1) {
      const level = +ln[1];
      const title = scrub(ln.slice(3).replace(/\s+/g, " "));
      headings.push({ level, title, idx: lines.length });
      lines.push(title);
    } else lines.push(ln);
  }
  const endOf = (h, anyLevel) => {
    const next = headings.find(x => x.idx > h.idx && (anyLevel || x.level <= h.level));
    return next ? next.idx : lines.length;
  };
  const find = (re) => headings.find(h => re.test(h.title));
  return {
    lines, headings,
    section(re) { const h = find(re); return h ? lines.slice(h.idx + 1, endOf(h, false)) : []; },
    own(re)     { const h = find(re); return h ? lines.slice(h.idx + 1, endOf(h, true)) : []; },
    all(re)     { return headings.filter(h => re.test(h.title)).flatMap(h => lines.slice(h.idx + 1, endOf(h, false))); },
    sections(re){ return headings.filter(h => re.test(h.title)).map(h => lines.slice(h.idx + 1, endOf(h, false))); },
    has(re)     { return !!find(re); }
  };
}

// ---------------------------------------------------------------------------
// Label lookup
// ---------------------------------------------------------------------------
const normLabel = (s) => String(s || "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[:：]\s*$/, "").replace(/\s+/g, " ").trim();
const ALL_LABELS = new Set(Object.values(LABELS).flat().map(normLabel));
// Does `line` begin with one of `aliases`? Returns { rest } (value on the same line) or null.
function matchLabel(line, aliases) {
  const cells = cellsOf(line);
  const first = normLabel(cells[0]);
  for (const a of aliases) {
    const al = normLabel(a);
    if (first === al) return { rest: cells.slice(1).join(" ").trim() };
    // "Label: value" inside a single cell
    const m = cells[0].match(/^([^:：]{2,40})[:：]\s*(.+)$/);
    if (m && normLabel(m[1]) === al) return { rest: [m[2], ...cells.slice(1)].join(" ").trim() };
    // "Label value…" in one cell, only for distinctive (long) labels
    if (al.length >= 6 && first.startsWith(al + " ") && cells.length === 1) return { rest: cells[0].slice(a.length).replace(/^[\s:：-]+/, "").trim() };
  }
  return null;
}
// Every value printed for any alias (value may be on the same line or the next 1-2 lines).
function getValues(lines, aliases, ok = (v) => !!v) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = matchLabel(lines[i], aliases);
    if (!m) continue;
    if (m.rest && ok(m.rest)) { out.push(m.rest); continue; }
    for (let j = i + 1; j <= i + 2 && j < lines.length; j++) {
      if (ALL_LABELS.has(normLabel(cellsOf(lines[j])[0]))) break;          // next line is another label — no value here
      const v = cellsOf(lines[j]).join(" ").trim();
      if (v && ok(v)) { out.push(v); break; }
    }
  }
  return out;
}
const getValue = (lines, aliases, ok = (v) => !!v) => getValues(lines, aliases, ok)[0] || "";
const hasDate = (v) => !!findDate(v);
// First value found in any of the scopes (most specific scope first).
const pick = (scopes, aliases, ok) => { for (const sc of scopes) { if (!sc || !sc.length) continue; const v = getValue(sc, aliases, ok); if (v) return v; } return ""; };

// ---------------------------------------------------------------------------
// Field parsers
// ---------------------------------------------------------------------------
function parsePriceBand(v) {
  const s = String(v || "");
  const tentative = /tentative|expected/i.test(s);
  const m = s.match(/₹?\s*([\d,]+(?:\.\d+)?)\s*(?:[-–—]|to)\s*₹?\s*([\d,]+(?:\.\d+)?)/i);
  if (m) { const a = parseNum(m[1]), b = parseNum(m[2]); return { low: Math.min(a, b), high: Math.max(a, b), tentative }; }
  const one = s.match(/₹\s*([\d,]+(?:\.\d+)?)/) || s.match(/^\s*([\d,]+(?:\.\d+)?)\b/);
  if (one) { const p = parseNum(one[1]); return { low: p, high: p, tentative }; }
  return { low: 0, high: 0, tentative };
}
function parseIssueSize(v) {
  const s = String(v || "");
  const sh = s.match(/([\d,]{4,})\s*(?:equity\s*)?shares/i);
  const cr = s.match(/₹\s*([\d,]+(?:\.\d+)?)\s*(?:Cr|crore)/i) || s.match(/([\d,]+(?:\.\d+)?)\s*(?:Cr|crore)\b/i);
  return { shares: sh ? parseNum(sh[1]) : 0, crore: cr ? parseNum(cr[1]) : 0 };
}
function exchangeOf(v) {
  const s = String(v || "");
  const sme = /\bSME\b/i.test(s);
  const hasN = /\bNSE\b/i.test(s), hasB = /\bBSE\b/i.test(s);
  const list = [hasB ? "BSE" : "", hasN ? "NSE" : ""].filter(Boolean).join(", ");
  return { exchange: sme && list ? `${list} SME` : list, isSme: sme };
}

// ---- Mainboard / SME segment badge of a LIST card ----------------------------
// The site prints the segment as a small badge on every card: "Mainboard", or "NSE SME" / "BSE SME", with the status chip
// ("Live", "Pre-Apply", "Allotment Out" ...) on the same line. That one badge is copied as the card's board — no detail page is
// opened for it. Everything else on a card is NOT a segment badge and is ignored: the company name, the "BSE, NSE" exchange chip,
// the status chip, "Tentative Dates & Price", the "Apply" / "Check Allotment" / "View ... IPO" buttons, footer links.
// Only a line that BEGINS with the badge counts, so a name such as "SMEC Ltd" or a footer link "Current SME IPO" can never match.
const BADGE_SME = /^(?:(?:NSE|BSE)(?:\s*[,/&]\s*(?:NSE|BSE))?\s+)?SME\b/;
const BADGE_MAIN = /^Main\s*-?\s*board\b/i;
const EXCHANGE_ONLY = /^(?:BSE|NSE)(?:\s*[,/&]\s*(?:BSE|NSE))*$/i;
function exchangeList(v) {
  const s = String(v || "");
  return [/\bBSE\b/i.test(s) ? "BSE" : "", /\bNSE\b/i.test(s) ? "NSE" : ""].filter(Boolean).join(", ");
}
// lines: the card's text lines (heading text already removed); name: the card's own name (a line that starts with it is the name, never a badge).
// -> { board: "SME" | "Mainboard" | "", exchange: "BSE, NSE" | "" }
function segmentBadge(lines, name = "") {
  const nm = String(name || "").trim().toLowerCase();
  let exchangeOnly = "";
  for (const raw of lines || []) {
    const s = String(raw || "").replace(/\s+/g, " ").trim();
    if (!s) continue;
    if (EXCHANGE_ONLY.test(s)) { exchangeOnly = exchangeOnly || exchangeList(s); continue; }
    if (nm && s.toLowerCase().startsWith(nm)) continue;                             // the company's own name line
    const sme = BADGE_SME.exec(s);
    if (sme) {
      if (/\bMain\s*-?\s*board\b/i.test(s.slice(sme[0].length))) continue;        // "SME Mainboard ..." = a filter bar, not a badge
      return { board: "SME", exchange: exchangeList(s) || exchangeOnly };
    }
    const mb = BADGE_MAIN.exec(s);
    if (mb) {
      if (/\bSME\b/.test(s.slice(mb[0].length))) continue;                         // "Mainboard SME All" = the page's filter bar
      return { board: "Mainboard", exchange: exchangeList(s) || exchangeOnly };
    }
  }
  return { board: "", exchange: exchangeOnly };
}

// ---- GMP observations -------------------------------------------------------
const DATE_START = /^(?:\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\.?,?\s+\d{4}|[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}[-/]\d{1,2}[-/]\d{4}|\d{4}-\d{2}-\d{2})/;
const MONEY = /([+\-−–])?\s*₹\s*(-?[\d,]+(?:\.\d+)?)/g;
const PCT = /([+\-−–])?\s*(\d+(?:\.\d+)?)\s*%/;
const sgn = (sign, n) => (sign && /[\-−–]/.test(sign) ? -Math.abs(n) : n);
// Only the DATE, the GMP amount and the GMP % are read from a row. The page's "Change" and
// "Indicative" columns are re-derived (change = GMP minus the previous quote; indicative =
// upper price band + GMP — the page itself defines it that way) because their cells come in
// many shapes ("+₹2", "− ₹2", "₹0", "—") and used to shift the columns.
const CONT_LINE = /^[\s+\-−–—₹\d,.%()xX]*$|^\s*(?:IST|AM|PM)\s*$/;
function parseGmpObservations(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const first = cellsOf(lines[i])[0];
    if (!DATE_START.test(first) || !findDate(first)) continue;
    // A row whose cells were split over several lines continues until the next row starts.
    let text = lines[i].replace(/\t/g, "  ");
    for (let j = i + 1; j < lines.length && j <= i + 8; j++) {
      if (DATE_START.test(cellsOf(lines[j])[0]) || !CONT_LINE.test(lines[j].replace(/\t/g, " "))) break;
      text += "  " + lines[j].replace(/\t/g, "  ");
    }
    const d = findDate(text);
    const rest = text.slice(d.index + d.len);
    const moneys = []; let m; const re = new RegExp(MONEY.source, "g");
    while ((m = re.exec(rest))) moneys.push({ at: m.index, v: sgn(m[1], parseNum(m[2])) });
    if (!moneys.length) continue;
    const pm = PCT.exec(rest);
    const before = pm ? moneys.filter(x => x.at < pm.index) : moneys.slice(0, Math.max(1, moneys.length - 1));
    const after = pm ? moneys.filter(x => x.at > pm.index) : [];
    const gmp = (before[0] || moneys[0]).v;
    let change = before.length > 1 ? before[1].v : null;
    let indicative = after.length ? after[0].v : null;
    if (!pm && moneys.length >= 3) { change = moneys[1].v; indicative = moneys[moneys.length - 1].v; }
    else if (!pm && moneys.length === 2) { if (Math.abs(moneys[1].v) > Math.abs(gmp) * 2) indicative = moneys[1].v; else change = moneys[1].v; }
    out.push({
      date: d.iso, time: findTime(rest.split(/[+\-−–]?\s*₹/)[0]),
      gmp, change, gmpPercent: pm ? sgn(pm[1], parseFloat(pm[2])) : null, indicativePrice: indicative
    });
  }
  return mergeObservations(out);
}
// Fill / correct the derived columns once the price band is known.
function reconcileObservations(obs, priceHigh) {
  const list = (obs || []).map(o => ({ ...o }));
  list.forEach((o, i) => {
    if (priceHigh > 0) {
      o.indicativePrice = priceHigh + o.gmp;
      if (o.gmpPercent == null) o.gmpPercent = round(o.gmp / priceHigh * 100, 2);
    }
    if (i > 0) o.change = round(o.gmp - list[i - 1].gmp, 2);
    else if (!Number.isFinite(o.change)) o.change = null;
    if (!Number.isFinite(o.indicativePrice)) o.indicativePrice = null;
    if (o.gmpPercent == null) o.gmpPercent = 0;
  });
  return list;
}
// De-duplicate, sort oldest -> newest, and drop an un-timed row when the same day has timed rows.
function mergeObservations(...lists) {
  const all = lists.flat().filter(Boolean);
  const timedDays = new Set(all.filter(o => o.time).map(o => o.date));
  const seen = new Set();
  return all.filter(o => {
    if (!o.time && timedDays.has(o.date)) return false;
    const k = o.date + " " + o.time + " " + o.gmp;
    if (seen.has(k)) return false; seen.add(k); return true;
  }).sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
}
// One point per day (the last observation of the day) — the shape the app stores in `gmpHistory`.
function dailySeries(obs) {
  const byDay = new Map();
  for (const o of obs || []) { const p = byDay.get(o.date); if (!p || (o.time || "") >= (p.time || "")) byDay.set(o.date, o); }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date))
    .map(o => ({ date: o.date, gmp: o.gmp, time: o.time || "", gmpPercent: o.gmpPercent, indicativePrice: o.indicativePrice }));
}

// ---- Investor categories -------------------------------------------------------
// "Qualified Institutional Buyers (QIBs)" -> qib, "bHNI (>10 Lakhs)" -> bhni, "Retail Individual Investors (RIIs)" -> retail …
const catKeyOf = (label) => {
  const full = String(label || "").toLowerCase().replace(/\s+/g, " ").replace(/^[\s\-–—•·▪]+/, "").trim();
  if (!full) return "";
  const bare = full.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  for (const l of bare && bare !== full ? [bare, full] : [full]) for (const [key, re] of CATEGORY_PATTERNS) if (re.test(l)) return key;
  return "";
};
const TIMES = /^([\d,]+(?:\.\d+)?)\s*[x×]$/i;
const timesOf = (c) => { const m = String(c || "").trim().match(TIMES); return m ? parseNum(m[1]) : null; };
// Day-wise cell: "1.04x", or "11.41x (bHNI 10.81x / sHNI 12.62x)" — the leading figure is the column's value, the bracket is extra detail.
function dayCell(c) {
  const t = String(c || "").trim();
  const m = t.match(/^([\d,]+(?:\.\d+)?)\s*[x×](?:\s*[\(\[].*)?$/i);
  if (!m) return null;
  const extra = {};
  for (const e of t.matchAll(/\b([bs])[\s-]?(?:hni|nii)s?\s*[:=-]?\s*([\d,]+(?:\.\d+)?)\s*[x×]/gi)) extra[e[1].toLowerCase() === "b" ? "bhni" : "shni"] = parseNum(e[2]);
  return { v: parseNum(m[1]), extra };
}

// ---- Subscription ------------------------------------------------------------
// Handles every layout the source uses:
//   * summary rows        "Qualified Institutional Buyers (QIBs) | 1.01x"
//   * "No. of Shares"     Category | Offer | Applied | Times
//   * "Application wise"  Category | Reserve | Applied | Times
//   * "In Crores"         Category | Offered | Demand | Times   (+ FIIs / DIIs / Mutual Funds / Others)
//   * "Day-wise"          As on | QIB | NII | bHNI | sHNI | Retail | Total
const DAY_DEFAULT_COLS = { 4: ["qib", "nii", "retail", "total"], 5: ["qib", "nii", "retail", "employee", "total"], 6: ["qib", "nii", "bhni", "shni", "retail", "total"], 7: ["qib", "nii", "bhni", "shni", "retail", "employee", "total"] };
const SUB_KEYS = ["qib", "nii", "bhni", "shni", "retail", "employee", "shareholder", "total"];
function parseSubscription(lines) {
  const sum = {}, shares = {}, apps = {}, crore = {};
  const dayWise = [];
  let kind = "summary", header = null, dayCols = null, found = 0, totalApplications = 0;
  const put = (obj, key, val) => { if (key && !(key in obj)) obj[key] = val; };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], cells = cellsOf(line), c0 = cells[0], low = line.toLowerCase();

    // table / block markers -------------------------------------------------
    if (/day[-\s]?wise/.test(low) && !/\d\.\d/.test(low)) { kind = "day"; dayCols = null; continue; }
    if (cells.length <= 2 && /no\.?\s*of\s*shares/.test(low))       { kind = "shares"; header = null; continue; }
    if (cells.length <= 2 && /application[-\s]*wise|by number of applications/.test(low)) { kind = "apps"; header = null; continue; }
    if (cells.length <= 2 && /in\s+crores?|\(cr\.?\)/.test(low))    { kind = "crore"; header = null; continue; }
    if (/total applications/.test(low)) { const n = hasNum(line) ? parseNum((line.match(/[\d,]{3,}/) || [""])[0]) : 0; if (n) totalApplications = n; continue; }

    // header rows -------------------------------------------------------------
    if (kind === "day" && cells.length >= 3 && /^as\s*on|^date/i.test(c0)) {
      const cols = cells.slice(1).map(c => catKeyOf(c));
      dayCols = cols.every(Boolean) && cols.length >= 3 ? cols : null; continue;
    }
    if (kind !== "summary" && kind !== "day" && cells.length >= 3 && /\btimes?\b/i.test(line) && !catKeyOf(c0)) {
      header = cells.slice(1).map(c => /times?/i.test(c) ? "times" : /offer|reserve|shares?\s+offered/i.test(c) ? "offer" : /appl|demand|bid/i.test(c) ? "applied" : "x");
      continue;
    }

    // day-wise rows ------------------------------------------------------------
    if (kind === "day" && /^day\s*\d+/i.test(c0)) {
      const vals = []; const labelParts = []; const extras = {};
      for (const c of cells) { const t = dayCell(c); if (t) { vals.push(t.v); Object.assign(extras, t.extra); } else if (!vals.length) labelParts.push(c); }
      const cols = dayCols && dayCols.length === vals.length ? dayCols : DAY_DEFAULT_COLS[vals.length];
      if (!cols) continue;
      const label = labelParts.join(", ");
      const d = findDate(label);
      const row = { day: (label.match(/^day\s*(\d+)/i) || [])[1] ? +label.match(/^day\s*(\d+)/i)[1] : dayWise.length + 1, date: d ? d.iso : "", time: d ? findTime(label.slice(d.index + d.len)) : "", label: label.replace(/\s+/g, " ") };
      cols.forEach((k, idx) => { row[k] = vals[idx]; });
      for (const k of ["bhni", "shni"]) if (extras[k] != null && row[k] == null) row[k] = extras[k];
      dayWise.push(row); found++; continue;
    }

    // category rows ---------------------------------------------------------------
    const key = catKeyOf(c0);
    const extra = /^(?:fiis?|diis?|mutual funds?|others?)$/i.test(normLabel(c0)) ? normLabel(c0).replace(/s$/, "") : "";
    if (!key && !extra) continue;
    if (/\(\s*(?:min|max)\s*\)/i.test(c0)) continue;                               // lot-table rows
    const nums = cells.slice(1).map(c => ({ t: timesOf(c), n: numOrNull(c) }));

    if (kind === "summary") {
      if (!key || key === "anchor" || key === "marketMaker") continue;
      const wide = nums.map(x => x.n).filter(x => x != null);
      if (wide.length >= 3) put(shares, key, { offer: wide[0], applied: wide[1], times: wide[wide.length - 1] });   // "Offered | Bid for | Times" table without a marker line
      let val = nums.map(x => x.t).find(x => x != null);
      if (val == null && cells.length === 1) val = timesOf(lines[i + 1]);          // label on one line, value on the next
      if (val == null) { const m = c0.match(/^[^:：]+[:：]\s*([\d,]+(?:\.\d+)?)\s*[x×]$/i); if (m) val = parseNum(m[1]); }
      if (val != null) { put(sum, key, val); found++; }
      continue;
    }
    // table rows (shares / apps / crore)
    const target = kind === "shares" ? shares : kind === "apps" ? apps : crore;
    const ns = nums.map(x => x.n).filter(x => x != null);
    if (!ns.length) continue;
    let rec;
    if (header && header.length === nums.length) {
      rec = {};
      header.forEach((h, idx) => { if (h !== "x" && nums[idx].n != null) rec[h] = nums[idx].n; });
    } else if (ns.length >= 3) rec = { offer: ns[0], applied: ns[1], times: ns[ns.length - 1] };
    else if (ns.length === 2) rec = { applied: ns[0], times: ns[1] };
    else rec = { times: ns[0] };
    put(target, key || extra, rec);
    if (kind === "shares" && key && rec.times != null) found++;
  }

  // category-wise multiples: summary rows first, then the "No. of Shares" table's Times column
  const cat = {};
  for (const k of SUB_KEYS) {
    if (k in sum) cat[k] = sum[k];
    else if (shares[k] && shares[k].times != null) cat[k] = shares[k].times;
  }
  if (!Object.keys(cat).length && !dayWise.length) {
    // Last resort: "QIB … 1.04x" pairs anywhere in the text, whatever the layout.
    const flat = lines.join("  ").replace(/\t/g, "  ");
    const re = /(qibs?|qualified institutional\w*|b[\s-]?(?:hni|nii)s?|s[\s-]?(?:hni|nii)s?|(?:non[-\s]?institutional\w*|niis?|hnis?)|retail(?: individual\w*)?|employees?|total)\b[^\d]{0,24}?([\d,]+(?:\.\d+)?)\s*[x×]/gi;
    let mm;
    while ((mm = re.exec(flat))) { const k = catKeyOf(mm[1]); if (k && k in { qib: 1, nii: 1, bhni: 1, shni: 1, retail: 1, employee: 1, total: 1 } && !(k in cat)) cat[k] = parseNum(mm[2]); }
    if (!Object.keys(cat).length) return null;
  }
  const out = { ...cat };
  if (Object.keys(shares).length) out.shares = shares;
  if (Object.keys(apps).length) out.applications = apps;
  if (Object.keys(crore).length) out.crore = crore;
  if (dayWise.length) out.dayWise = dayWise;
  if (totalApplications) out.totalApplications = totalApplications;
  const asOfLine = lines.find(l => /(?:last\s+updated|as\s+of|as\s+on)/i.test(l) && findDate(l) && !/^day\s*\d/i.test(l));
  if (asOfLine) { const d = findDate(asOfLine); out.asOf = d.iso; out.asOfTime = findTime(asOfLine.slice(d.index + d.len)); }
  else if (dayWise.length) { const last = dayWise[dayWise.length - 1]; out.asOf = last.date; out.asOfTime = last.time; }
  return out;
}
// Back-compat name used by older callers/tests.
const parseSubscriptionLines = parseSubscription;

// ---- Reservation + lot table -------------------------------------------------
function parseReservation(lines) {
  const out = {};
  for (const line of lines) {
    const cells = cellsOf(line);
    if (cells.length < 2) continue;
    const key = catKeyOf(cells[0]);
    if (!key || key in out) continue;
    if (/\(\s*(?:min|max)\s*\)/i.test(cells[0])) continue;                    // lot-table rows
    const vals = cells.slice(1);
    if (vals.some(c => TIMES.test(c.trim()))) continue;                          // subscription row, not reservation
    let percent = 0; const nums = [];
    for (const c of vals) {
      const pm = c.match(/(\d+(?:\.\d+)?)\s*%/);
      if (pm && !percent) percent = parseFloat(pm[1]);
      const rest = c.replace(/\(?\s*\d+(?:\.\d+)?\s*%\s*\)?/g, " ");
      const n = rest.match(/\d[\d,]*(?:\.\d+)?/);
      if (n) nums.push(parseNum(n[0]));
    }
    if (!nums.length && !percent) continue;
    out[key] = { shares: nums[0] || 0, percent, maxAllottees: nums[1] || 0 };
  }
  const total = out.total && out.total.shares;
  if (total) for (const v of Object.values(out)) if (!v.percent && v.shares) v.percent = round(v.shares / total * 100, 2);
  return Object.keys(out).length ? out : null;
}
function parseLotTable(lines) {
  const rows = [];
  for (const line of lines) {
    const cells = cellsOf(line);
    const m = cells[0].match(/^(retail|s-?\s?hni|b-?\s?hni)\s*\(\s*(min|max)\s*\)/i);
    if (!m) continue;
    const nums = cells.slice(1).join(" ").match(/[\d,]+(?:\.\d+)?/g) || [];
    if (nums.length < 2) continue;
    const cat = /retail/i.test(m[1]) ? "retail" : /^s/i.test(m[1]) ? "shni" : "bhni";
    rows.push({ category: cat, bound: m[2].toLowerCase(), lots: parseNum(nums[0]), shares: parseNum(nums[1]), amount: parseNum(nums[2] || 0) });
  }
  return rows;
}

// ---- Financials --------------------------------------------------------------
const FIN_COL = /\b(?:\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4}|(?:FY|Mar|Jun|Sep|Dec)[-\s]?\d{2,4}|FY\s?\d{4}-\d{2})\b/g;
const FIN_PERIOD = /^(?:\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4}|(?:FY|F\.Y\.?)\s?\d{2,4}(?:[-–/]\d{2,4})?|(?:Mar|Jun|Sep|Dec)[a-z]*[-\s']?\d{2,4}|Q[1-4]\s?(?:FY)?\s?\d{2,4}|(?:19|20)\d{2}[-–](?:\d{2}|\d{4}))\b/i;
const FIN_KEY_BY_LABEL = (() => { const m = new Map(); for (const [k, al] of Object.entries(FINANCIAL_ROWS)) for (const a of al) m.set(normLabel(a), k); return m; })();
const finKey = (label) => FIN_KEY_BY_LABEL.get(normLabel(label)) || normLabel(label).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const finNum = (v) => (/^[-–—]$/.test(String(v).trim()) || !hasNum(v)) ? null : parseNum(v);
// periods across the top, one metric per row
function finByColumns(lines) {
  for (let i = 0; i < lines.length; i++) {
    let cols = lines[i].match(FIN_COL) || [];
    let next = i + 1;
    if (cols.length === 1 && cellsOf(lines[i]).length === 1) {                      // columns on separate lines
      while (next < lines.length && cellsOf(lines[next]).length === 1 && (lines[next].match(FIN_COL) || []).length === 1 && lines[next].length < 16) { cols.push(lines[next].match(FIN_COL)[0]); next++; }
    }
    if (cols.length < 2) continue;
    const rows = [];
    for (let j = next; j < lines.length && j < next + 20; j++) {
      const cells = cellsOf(lines[j]);
      const label = cells[0];
      const vals = cells.slice(1).join(" ").match(/\(?-?[\d,]+(?:\.\d+)?\)?|(?<![\w])[-–](?![\w])/g) || [];
      if (vals.length < cols.length || !/[A-Za-z]/.test(label)) { if (rows.length && !/\d/.test(lines[j])) break; continue; }
      rows.push({ key: finKey(label), label: scrub(label), values: vals.slice(0, cols.length).map(v => /^[-–]$/.test(v) ? null : parseNum(v)) });
    }
    if (rows.length) return { columns: cols, rows };
  }
  return null;
}
// one period per row, metrics across the top ("Period | Assets | Revenue | PAT | Reserves")
function finByRows(lines) {
  for (let i = 1; i < lines.length; i++) {
    const cells = cellsOf(lines[i]);
    if (cells.length < 3 || !FIN_PERIOD.test(cells[0].trim())) continue;
    let h = i - 1; while (h >= 0 && cellsOf(lines[h]).length < 3 && i - h < 3) h--;
    let head = h >= 0 ? cellsOf(lines[h]) : [];
    if (head.length < 3) {                                                          // header cells printed one per line
      const seq = [];
      for (let k = i - 1; k >= 0 && seq.length < cells.length; k--) {
        const c = lines[k];
        if (cellsOf(c).length !== 1 || c.length > 40 || !/[A-Za-z]{2,}/.test(c)) break;
        seq.unshift(c);
      }
      head = seq.length === cells.length ? seq : seq.length === cells.length - 1 ? ["", ...seq] : [];
    }
    if (head.length < 3 || head.slice(1).some(c => hasNum(c) && !/[A-Za-z]{3,}/.test(c))) continue;
    const periods = [], data = [];
    for (let j = i; j < lines.length && j < i + 12; j++) {
      const c = cellsOf(lines[j]);
      if (c.length < 3 || !FIN_PERIOD.test(c[0].trim())) break;
      periods.push(c[0].replace(/\s+/g, " ").trim()); data.push(c.slice(1).map(finNum));
    }
    if (periods.length < 1) continue;
    const metrics = head.slice(1).map((label, idx) => ({ key: finKey(label), label: scrub(label), values: data.map(r => (r[idx] == null ? null : r[idx])) }))
      .filter(m => m.values.some(v => v != null));
    if (metrics.length) return { columns: periods, rows: metrics };
  }
  return null;
}
function parseFinancials(lines) { return finByColumns(lines) || finByRows(lines); }

// ---- Valuation ---------------------------------------------------------------
const VAL_KEYS = [
  ["eps",        /\beps\b|earnings? per share/],
  ["pe",         /\bp\s*\/\s*e\b|\bpe\b(?!\w)|price\s*(?:\/|to)\s*earnings?/],
  ["pb",         /\bp\s*\/\s*b\b|price\s*(?:\/|to)\s*book/],
  ["ronw",       /\bro\s?nw\b|return on net ?worth/],
  ["roe",        /\broe\b|return on equity/],
  ["roce",       /\broce\b|return on capital/],
  ["patMargin",  /pat\s*margin|net profit margin/],
  ["marketCap",  /market\s*cap/],
  ["debtEquity", /debt\s*(?:\/|to)\s*equity|\bd\s*\/\s*e\b/]
];
const VAL_NUM = "([+\\-−–]?\\s*(?:₹|rs\\.?)?\\s*[\\d,]+(?:\\.\\d+)?)";
function parseValuation(lines) {
  const acc = {};
  const isLabel = (l) => { const c = cellsOf(l)[0].toLowerCase().replace(/\s+/g, " ").trim(); return c.length <= 60 && VAL_KEYS.some(([, re]) => re.test(c)); };
  for (let i = 0; i < lines.length; i++) {
    const cells = cellsOf(lines[i]);
    const label = cells[0].toLowerCase().replace(/\s+/g, " ").trim();
    if (label.length > 60) continue;
    const hit = VAL_KEYS.find(([, re]) => re.test(label));
    if (!hit) continue;
    const key = hit[0];
    // the value text: rest of the line, else the next lines until another label / heading
    let valueText = cells.slice(1).join("  ");
    for (let j = i + 1; !hasNum(valueText) && j <= i + 3 && j < lines.length; j++) {
      if (isLabel(lines[j]) || lines[j].charCodeAt(0) === 1) break;
      valueText = cellsOf(lines[j]).join("  ");
    }
    valueText = valueText.replace(/N\/A/gi, " ");
    if (!hasNum(valueText)) continue;
    const cur = acc[key] || (acc[key] = {});
    const pre  = valueText.match(new RegExp("pre[-\\s]?(?:ipo)?\\W{0,3}" + VAL_NUM, "i"));
    const post = valueText.match(new RegExp("post[-\\s]?(?:ipo)?\\W{0,3}" + VAL_NUM, "i"));
    if (pre || post) { if (pre && cur.pre == null) cur.pre = parseNum(pre[1]); if (post && cur.post == null) cur.post = parseNum(post[1]); continue; }
    const v = parseNum(valueText);
    if (/\bpost\b/.test(label)) { if (cur.post == null) cur.post = v; }
    else if (/\bpre\b/.test(label)) { if (cur.pre == null) cur.pre = v; }
    else if (cur.value == null) cur.value = v;
  }
  const out = {};
  for (const [k, c] of Object.entries(acc)) {
    if (c.pre != null || c.post != null) out[k] = { ...(c.pre != null ? { pre: c.pre } : {}), ...(c.post != null ? { post: c.post } : {}) };
    else if (c.value != null) out[k] = c.value;
  }
  return Object.keys(out).length ? out : null;
}

// ---- Company / text sections ----------------------------------------------------
// Text lines -> { paragraphs: [..], rows: [[cells]] } (multi-cell lines are table rows).
function textBlock(lines, { max = 60 } = {}) {
  const paragraphs = [], rows = [];
  for (const raw of cleanLines(lines)) {
    const cells = cellsOf(raw).map(scrub).filter(Boolean);
    if (!cells.length) continue;
    if (cells.length > 1) rows.push(cells);
    else if (cells[0].length > 1 && paragraphs[paragraphs.length - 1] !== cells[0]) paragraphs.push(cells[0]);
    if (paragraphs.length + rows.length >= max) break;
  }
  return paragraphs.length || rows.length ? { paragraphs, rows } : null;
}
function parseTable(lines) {
  const rows = cleanLines(lines).map(l => cellsOf(l).map(scrub)).filter(c => c.length >= 3);
  if (rows.length < 2) return null;
  const headerIdx = rows.findIndex(r => r.slice(1).every(c => !/\d/.test(c)));
  const header = headerIdx >= 0 ? rows[headerIdx] : null;
  const body = rows.filter((r, i) => i !== headerIdx);
  return { columns: header, rows: body };
}
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE_RE = /(?:\+?\d[\d\s().-]{7,}\d)/;
const SITE_RE  = /(?:https?:\/\/)?(?:www\.)[\w-]+(?:\.[\w-]+)+(?:\/\S*)?/i;
function parseContact(lines) {
  const ls = cleanLines(lines);
  if (!ls.length) return null;
  const out = { address: "", phone: "", email: "", website: "", lines: [] };
  const addr = [];
  for (const raw of ls) {
    const cells = cellsOf(raw).map(scrub).filter(Boolean);
    if (!cells.length) continue;
    const label = cells.length > 1 ? cells[0] : (cells[0].match(/^([A-Za-z ]{3,20})[:：]\s*/) || [])[1] || "";
    const value = cells.length > 1 ? cells.slice(1).join(" ") : cells[0].replace(/^[A-Za-z ]{3,20}[:：]\s*/, "");
    const text = cells.join(" ");
    out.lines.push(text);
    if (/e-?mail/i.test(label) || (!label && EMAIL_RE.test(text))) { const m = value.match(EMAIL_RE); if (m && !out.email) out.email = m[0]; continue; }
    if (/web|site|url/i.test(label) || (!label && SITE_RE.test(text) && !EMAIL_RE.test(text))) { const m = value.match(SITE_RE); if (m && !out.website) out.website = m[0].replace(/^https?:\/\//i, "").replace(/\/$/, ""); continue; }
    if (/phone|tel|mobile|contact no/i.test(label) || (!label && PHONE_RE.test(text) && !/[A-Za-z]{4,}/.test(text))) { const m = value.match(PHONE_RE); if (m && !out.phone) out.phone = m[0].trim(); continue; }
    if (/^(?:contact details|registrar contact details|contact information)$/i.test(text)) continue;
    if (/address/i.test(label)) { addr.push(value); continue; }
    if (!label || cells.length === 1) addr.push(value || text);
  }
  out.address = uniq(addr).join(", ");
  return out.address || out.phone || out.email || out.website ? out : null;
}

// Several headings can match one pattern (a FAQ "reservation" question, the real table…): use the
// section that actually yields the most recognised rows.
function bestSection(sections, fn) {
  let best = [], top = 0;
  for (const sec of sections || []) {
    let score = 0;
    try { const v = fn(sec); score = v ? Object.keys(v.rows ? v.rows : v).length : 0; } catch (_) { score = 0; }
    if (score > top) { best = sec; top = score; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Timeline dates
// ---------------------------------------------------------------------------
const addDaysISO = (iso, n) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ""); if (!m) return ""; const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n)); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`; };
// "13 Oct" / "Oct 13" with no year (timeline widgets often omit it) — year comes from `refYear`.
function findDateLoose(text, refYear) {
  const f = findDate(text); if (f) return f;
  const s = String(text || "");
  let m = s.match(/(?<![\d\w])(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?(?![\w])/);
  if (m && monthNo(m[2]) && +m[1] >= 1 && +m[1] <= 31) return { iso: `${refYear}-${pad2(monthNo(m[2]))}-${pad2(m[1])}`, index: m.index, len: m[0].length };
  m = s.match(/(?<![\w])([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?![\w\d])/);
  if (m && monthNo(m[1]) && +m[2] >= 1 && +m[2] <= 31) return { iso: `${refYear}-${pad2(monthNo(m[1]))}-${pad2(m[2])}`, index: m.index, len: m[0].length };
  return null;
}
// The wording of the page's own timeline widget ("Open", "Close", "Allotment", "Refund", "Listing" …).
const TIMELINE_LABELS = [
  ["open",      /^(?:ipo\s+)?(?:open|opens|opening|bidding\s+opens?|issue\s+opens?)(?:\s+date)?$/],
  ["close",     /^(?:ipo\s+)?(?:close|closes|closed|closing|bidding\s+closes?|issue\s+closes?)(?:\s+date)?$/],
  ["anchor",    /^anchor(?:\s+(?:bidding|allotment))?(?:\s+date)?$/],
  ["allotment", /^(?:basis\s+of\s+)?allotment(?:\s+(?:date|finali[sz]ation))?$/],
  ["refund",    /^(?:initiation\s+of\s+)?refunds?(?:\s+(?:date|initiation))?$/],
  ["credit",    /^(?:credit\s+of\s+shares(?:\s+to\s+demat)?|shares?\s+credit|demat\s+credit)(?:\s+date)?$/],
  ["listing",   /^(?:ipo\s+)?listing(?:\s+date)?$/]
];
// Label / date pairs inside the timeline block, whether the date comes after its label or before it.
function timelineDates(lines, refYear) {
  const toks = [];
  for (const line of lines || []) for (const cell of cellsOf(line)) {
    const text = cell.trim(); if (!text) continue;
    const head = text.split(/[:：]/)[0];
    const lab = TIMELINE_LABELS.find(([, re]) => re.test(normLabel(head)));
    const d = text.length <= 60 ? findDateLoose(text, refYear) : null;
    toks.push({ text, key: lab ? lab[0] : "", date: d ? d.iso : "", only: !lab && !!d });
  }
  const out = {};
  let fwd = 0, back = 0;
  toks.forEach((t, i) => { if (t.key && !t.date) { if (toks[i + 1] && toks[i + 1].only) fwd++; if (toks[i - 1] && toks[i - 1].only) back++; } });
  const dateFirst = back > fwd;
  toks.forEach((t, i) => {
    if (!t.key || out[t.key]) return;
    let iso = t.date;                                                              // "Open: 13 Oct 2026" in one cell
    if (!iso) { const n = dateFirst ? toks[i - 1] : toks[i + 1]; if (n && n.only) iso = n.date; }
    if (iso) out[t.key] = iso;
  });
  return out;
}
// Keep only dates that make sense together (open <= close <= allotment <= listing, SEBI-sized gaps).
// A stray date picked up from other text must never turn an open issue into a "Listed" one.
function sanitizeDates(dt = {}) {
  const o = { ...dt };
  for (const k of Object.keys(o)) if (!/^\d{4}-\d{2}-\d{2}$/.test(o[k] || "")) o[k] = "";
  if (o.open && o.close && o.close < o.open) { o.open = ""; o.close = ""; }
  const base = o.close || o.open;
  if (o.anchor && o.open && o.anchor > o.open) o.anchor = "";
  if (o.allotment && ((o.close && o.allotment < o.close) || (base && o.allotment > addDaysISO(base, 14)))) o.allotment = "";
  const after = o.allotment || o.close;
  if (o.listing && ((after && o.listing < after) || (base && o.listing > addDaysISO(base, 21)))) o.listing = "";
  if (o.refund && ((o.allotment && o.refund < o.allotment) || (base && o.refund > addDaysISO(base, 21)))) o.refund = "";
  if (o.credit && ((o.allotment && o.credit < o.allotment) || (base && o.credit > addDaysISO(base, 21)))) o.credit = "";
  return o;
}

// ---------------------------------------------------------------------------
// Detail page -> structured object
// ---------------------------------------------------------------------------
function parseDetail(html, { slug = "" } = {}) {
  const raw = String(html || "");
  const doc = htmlToDoc(raw);
  const lines = doc.lines;
  const title = scrub(decodeEntities((raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || ""));
  const h1 = scrub(htmlToLines((raw.match(/<h1\b[\s\S]*?<\/h1>/i) || [""])[0]).join(" "));
  const nameSrc = h1 || title;
  const aliasName = scrub((title.match(/\(([^)]+?)\s+IPO\)/i) || [])[1] || "");
  const name = scrub(nameSrc.replace(/\([^)]*\)/g, " ").replace(/\s*\bIPO\b.*$/i, " ").replace(/\b(?:GMP|Date|Details|Subscription|Allotment|Status)\b.*$/i, " ")).replace(/\s+/g, " ").trim();

  const d = { slug, name, aliasName, _fields: 0 };
  const count = (v) => { if (v && !(Array.isArray(v) && !v.length)) d._fields++; return v; };
  const flat = lines.join(" ");

  // scopes: the most specific block first, the whole page as the fallback
  const S = {
    details:  doc.all(/\bIPO details\b/i).concat(doc.all(/\bessentials\b/i)),
    timeline: doc.section(/\btimeline\b/i),
    lots:     doc.section(/lot size/i),
    reserve:  bestSection(doc.sections(/reservation|quota/i), parseReservation),
    gmp:      doc.all(/\bGMP\b/i),
    val:      bestSection(doc.sections(/valuations?|ratios|key metrics/i), parseValuation),
    fin:      bestSection(doc.sections(/financials?/i), parseFinancials),
    promo:    doc.section(/promoters?/i)
  };
  // Everything from the first "subscription" heading onwards (detail page: the live block;
  // subscription page: all of its tables). Skips the GMP block above it so "Last updated" is the right one.
  const subHead = doc.headings.find(h => /subscription/i.test(h.title));
  const subLines = subHead ? lines.slice(subHead.idx) : lines;
  const safe = (fn, fallback = null) => { try { const v = fn(); return v == null ? fallback : v; } catch (_) { return fallback; } };
  const scopes = (...own) => [...own.filter(x => x && x.length), lines];

  // ---- basics ---------------------------------------------------------------
  const band = parsePriceBand(count(pick(scopes(S.details), LABELS.priceBand, hasNum)));
  d.priceLow = band.low; d.priceHigh = band.high; d.tentative = band.tentative;
  const lotV = count(pick(scopes(S.details), LABELS.lotSize, hasNum));
  d.lotSize = Math.floor(parseNum((String(lotV).match(/[\d,]+/) || [""])[0]));
  if (/tentative|expected/i.test(lotV)) d.tentative = true;
  d.faceValue = parseNum(count(pick(scopes(S.details), LABELS.faceValue, hasNum)).replace(/per.*/i, ""));

  // issue size: shares come from the details table, ₹ Cr from any row
  const issueVals = getValues(S.details, LABELS.issueSize, hasNum).concat(getValues(lines, LABELS.issueSize, hasNum));
  const issueParsed = issueVals.map(parseIssueSize);
  d.issueShares = (issueParsed.find(x => x.shares) || {}).shares || 0;
  d.issueSizeCr = (issueParsed.find(x => x.crore) || {}).crore || 0;
  count(issueVals[0]);
  const fresh = parseIssueSize(pick(scopes(S.details), LABELS.freshIssue, hasNum));
  const ofs = parseIssueSize(pick(scopes(S.details), LABELS.offerForSale, hasNum));
  if (fresh.shares || fresh.crore) d.freshIssue = fresh;
  if (ofs.shares || ofs.crore) d.offerForSale = ofs;
  d.issueKind = (fresh.shares || fresh.crore) && (ofs.shares || ofs.crore) ? "Fresh issue + Offer for sale"
    : (ofs.shares || ofs.crore) ? "Offer for sale" : (fresh.shares || fresh.crore) ? "Fresh issue" : "";
  d.issueSizeEstimated = false;
  if (!d.issueSizeCr && d.issueShares && d.priceHigh) { d.issueSizeCr = round(d.issueShares * d.priceHigh / 1e7, 2); d.issueSizeEstimated = true; }
  d.retailPortion = parseNum(count(pick(scopes(S.details), LABELS.retailPortion, hasNum)));
  d.minInvestment = parseNum(pick(scopes(), LABELS.minInvestment, hasNum));
  d.registrar = scrub(count(pick(scopes(S.details), LABELS.registrar)));
  d.leadManagers = scrub(count(pick(scopes(S.details), LABELS.leadManagers))).replace(/\s*,\s*/g, ", ");
  d.issueType = scrub(pick(scopes(S.details), LABELS.issueType)) || ((flat.match(/\b(book[-\s]?built)\b/i) || [])[1] ? "Book built" : "");
  const listingAt = pick(scopes(S.details), LABELS.listingAt, (v) => /\b(BSE|NSE)\b/i.test(v));
  const ex = exchangeOf([listingAt, d.issueType, title, h1].join(" "));
  d.exchange = exchangeOf(listingAt + (ex.isSme ? " SME" : "")).exchange || ex.exchange;
  d.isSme = ex.isSme || /\bSME\b/i.test(d.issueType);
  d.board = d.isSme ? "SME" : "Mainboard";
  d.drhpApproved = toISODate(getValue(lines, LABELS.drhpApproved, hasDate));
  d.promoterHoldingPre = parseNum(pick(scopes(S.promo), LABELS.promoterPre, hasNum));
  d.promoterHoldingPost = parseNum(pick(scopes(S.promo), LABELS.promoterPost, hasNum));
  const incV = scrub(getValue(lines, LABELS.incorporated, hasNum));
  d.incorporated = incV && incV.length <= 30 ? incV : ((flat.match(/\b(?:founded|incorporated|established)\s+in\s+((?:19|20)\d{2})\b/i) || [])[1] || "");
  d.employees = scrub(getValue(lines, LABELS.employees, hasNum));

  // ---- timeline: the timeline widget first, then explicit labels, then the "IPO dates" range ----
  const refYear = (() => { const m = flat.match(/\b(20\d{2})\b/); return m ? +m[1] : new Date().getFullYear(); })();
  const tl = safe(() => timelineDates(S.timeline, refYear), {});
  const explicit = (key) => toISODate(pick(scopes(S.details, S.timeline), LABELS[key], hasDate));
  d.dates = {
    open: tl.open || explicit("openDate"), close: tl.close || explicit("closeDate"),
    allotment: tl.allotment || explicit("allotmentDate"), refund: tl.refund || explicit("refundDate"), credit: tl.credit || explicit("creditDate"),
    listing: tl.listing || explicit("listingDate"), anchor: tl.anchor || toISODate(getValue(lines, LABELS.anchorDate, hasDate))
  };
  if (!d.dates.open || !d.dates.close) {                                           // "IPO Dates | Oct 13, 2026 – Oct 15, 2026"
    const r = parseCardRange(getValue(lines, LABELS.ipoDates, hasNum), new Date());
    if (r.open && !d.dates.open) d.dates.open = r.open;
    if (r.close && !d.dates.close) d.dates.close = r.close;
  }
  d.dates = sanitizeDates(d.dates);
  Object.values(d.dates).forEach(v => v && d._fields++);
  if (/tentative/i.test(flat.slice(0, 20000)) && !d.dates.close) d.tentative = true;

  // ---- after listing --------------------------------------------------------------
  d.listingPrice = parseNum(pick(scopes(), LABELS.listingPrice, hasNum));
  d.closingDayPrice = parseNum(getValue(lines, LABELS.closingDayPrice, hasNum));
  const lc = getValue(lines, LABELS.lastClose, hasNum);
  if (lc) { const pm = lc.match(/\(\s*([+\-−–]?[\d.]+)\s*%\s*\)/); d.lastClose = { price: parseNum(lc.replace(/\(.*$/, "")), percent: pm ? parseNum(pm[1]) : 0, asOf: toISODate(lc), asOfTime: findTime(lc.slice(((findDate(lc) || {}).index || 0))) }; }
  d.high52 = parseNum(getValue(lines, LABELS.high52, hasNum));
  d.low52 = parseNum(getValue(lines, LABELS.low52, hasNum));
  const lg = getValue(lines, LABELS.listingGain, hasNum);
  d.listingGainPercent = /%/.test(lg) ? parseNum(lg) : 0;

  // ---- GMP --------------------------------------------------------------------------
  const obs = reconcileObservations(parseGmpObservations(lines), d.priceHigh);
  const gmp = { observations: obs, current: 0, percent: 0, indicative: 0, asOf: "", asOfTime: "", min: null, max: null };
  if (obs.length) { const last = obs[obs.length - 1]; Object.assign(gmp, { current: last.gmp, percent: last.gmpPercent, indicative: last.indicativePrice, asOf: last.date, asOfTime: last.time }); }
  else {
    const g = (flat.match(/GMP\s*(?:today|:)\s*:?\s*([+\-−–])?\s*₹\s*(-?[\d,.]+)/i) || flat.match(/Last recorded GMP\s*:?\s*([+\-−–])?\s*₹\s*(-?[\d,.]+)/i));
    if (g) gmp.current = sgn(g[1], parseNum(g[2]));
  }
  const rg = flat.match(/ranged from\s*₹\s*(-?[\d,.]+)\s*to\s*₹\s*(-?[\d,.]+)/i);
  if (rg) { gmp.min = parseNum(rg[1]); gmp.max = parseNum(rg[2]); }
  else if (obs.length) { gmp.min = Math.min(...obs.map(o => o.gmp)); gmp.max = Math.max(...obs.map(o => o.gmp)); }
  const upd = (S.gmp.length ? S.gmp : lines).find(l => /last\s+updated/i.test(l) && findDate(l));
  if (upd && !gmp.asOf) { gmp.asOf = findDate(upd).iso; gmp.asOfTime = findTime(upd.slice(findDate(upd).index + findDate(upd).len)); }
  if (!gmp.percent && gmp.current && d.priceHigh) gmp.percent = round(gmp.current / d.priceHigh * 100, 2);
  if (!gmp.indicative && d.priceHigh && (gmp.current || obs.length)) gmp.indicative = d.priceHigh + gmp.current;
  d.gmp = gmp; if (obs.length || gmp.current) d._fields++;

  // ---- other blocks ---------------------------------------------------------------------
  d.subscription = safe(() => parseSubscription(subLines)); if (d.subscription) d._fields++;
  d.reservation = safe(() => parseReservation(S.reserve.length ? S.reserve : lines)); if (d.reservation) d._fields++;
  d.lotTable = safe(() => parseLotTable(S.lots.length ? S.lots : lines), []); if (d.lotTable.length) d._fields++;
  d.financials = safe(() => parseFinancials(S.fin.length ? S.fin : lines)); if (d.financials) d._fields++;
  d.valuation = safe(() => parseValuation(S.val.length ? S.val : lines)); if (d.valuation) d._fields++;

  // ---- company (each block is optional and can never break the rest of the page) ----------------
  d.promoters = safe(() => {
    const own = doc.own(/promoters?\b/i).filter(l => !/holding|^percentage$/i.test(cellsOf(l)[0]) && !/^[\d.,\s%]+$/.test(l));
    return scrub(cleanLines(own).filter(l => cellsOf(l).length === 1 && !/^promoters?\b/i.test(l)).join(", "));
  }, "");
  d.about = safe(() => textBlock(doc.own(/^about\b(?!\s+us)/i)));
  d.objectives = safe(() => textBlock(doc.own(/issue objectives|objects? of the (?:issue|offer)|use of proceeds/i)));
  d.anchorInvestors = safe(() => textBlock(doc.own(/anchor investors?/i)));
  d.strengths = safe(() => textBlock(doc.own(/^strengths?$/i)));
  d.risks = safe(() => textBlock(doc.own(/^risks?$/i)));
  d.peers = safe(() => parseTable(doc.section(/peers?/i)));
  d.contact = safe(() => {
    const c = { company: parseContact(doc.own(/^contact details$/i)), registrar: parseContact(doc.own(/registrar contact/i)) };
    return c.company || c.registrar ? c : null;
  });
  for (const k of ["about", "objectives", "anchorInvestors", "strengths", "risks", "peers", "contact"]) if (d[k]) d._fields++;
  return d;
}

// Lot table when the site doesn't print one: SEBI retail cap ₹2L, sHNI up to ₹10L, bHNI above.
function computeLotTable(lotSize, price) {
  if (!(lotSize > 0 && price > 0)) return [];
  const lotAmt = lotSize * price;
  const retailMax = Math.max(1, Math.floor(200000 / lotAmt));
  const shniMin = retailMax + 1;
  const shniMax = Math.max(shniMin, Math.floor(1000000 / lotAmt));
  const bhniMin = shniMax + 1;
  const row = (category, bound, lots) => ({ category, bound, lots, shares: lots * lotSize, amount: round(lots * lotAmt, 0), computed: true });
  return [row("retail", "min", 1), row("retail", "max", retailMax), row("shni", "min", shniMin), row("shni", "max", shniMax), row("bhni", "min", bhniMin)];
}

// ---------------------------------------------------------------------------
// Merge detail page + subscription page + GMP page into one record for the overlay.
// ---------------------------------------------------------------------------
function mergeSubscription(...subs) {
  const list = subs.filter(Boolean);
  if (!list.length) return null;
  const stamp = (s) => (s.asOf || "") + (s.asOfTime || "");
  // freshest first; ties keep the given order (subscription page before detail page)
  const ordered = list.map((s, i) => ({ s, i })).sort((a, b) => stamp(b.s).localeCompare(stamp(a.s)) || a.i - b.i).map(x => x.s);
  const out = {};
  for (const s of ordered) for (const [k, v] of Object.entries(s)) if (!(k in out) && v != null && !(Array.isArray(v) && !v.length)) out[k] = v;
  for (const k of ["dayWise", "shares", "applications", "crore"]) {                // keep the richest of each detail block
    const best = list.map(s => s[k]).filter(Boolean).sort((a, b) => (Array.isArray(b) ? b.length : Object.keys(b).length) - (Array.isArray(a) ? a.length : Object.keys(a).length))[0];
    if (best) out[k] = best;
  }
  return out;
}

function mergeDetails(slug, parts, now = new Date(), holidays = []) {
  const { detail: a = {}, subscription: b = {}, gmp: c = {} } = parts;
  const d = { ...a };
  for (const src of [b, c]) {
    for (const k of ["name", "priceLow", "priceHigh", "lotSize", "issueShares", "issueSizeCr", "registrar", "leadManagers", "faceValue", "exchange", "minInvestment", "listingPrice"]) if (!d[k] && src[k]) d[k] = src[k];
    d.dates = { ...(d.dates || {}) };
    for (const k of Object.keys(src.dates || {})) if (!d.dates[k] && src.dates[k]) d.dates[k] = src.dates[k];
  }
  d.slug = slug;
  d.subscription = mergeSubscription(b.subscription, a.subscription);

  const obs = reconcileObservations(mergeObservations(a.gmp?.observations || [], c.gmp?.observations || []), d.priceHigh);
  const base = a.gmp && (a.gmp.observations?.length || a.gmp.current) ? a.gmp : (c.gmp || a.gmp || {});
  d.gmp = { ...base, observations: obs };
  if (obs.length) {
    const last = obs[obs.length - 1];
    Object.assign(d.gmp, { current: last.gmp, percent: last.gmpPercent, indicative: last.indicativePrice, asOf: last.date, asOfTime: last.time });
    const lows = [...obs.map(o => o.gmp)], rng = [c.gmp && c.gmp.min, a.gmp && a.gmp.min].filter(x => x != null);
    d.gmp.min = Math.min(...lows, ...(rng.length ? rng : [Infinity]));
    d.gmp.max = Math.max(...obs.map(o => o.gmp), ...[c.gmp && c.gmp.max, a.gmp && a.gmp.max].filter(x => x != null));
  }
  d.gmpDaily = dailySeries(obs);
  const lotsA = a.lotTable && a.lotTable.length ? a.lotTable : (b.lotTable && b.lotTable.length ? b.lotTable : null);
  d.lotTable = lotsA || computeLotTable(d.lotSize, d.priceHigh);
  d.lotTableComputed = !lotsA;
  if (!d.reservation) d.reservation = b.reservation || c.reservation || null;
  if (!d.issueSizeCr && d.issueShares && d.priceHigh) { d.issueSizeCr = round(d.issueShares * d.priceHigh / 1e7, 2); d.issueSizeEstimated = true; }
  if (!d.minInvestment && d.lotSize && d.priceHigh) d.minInvestment = Math.round(d.lotSize * d.priceHigh);

  // Dates. Refund / unblock-funds / demat-credit = NEXT WORKING DAY after allotment.
  const dt = d.dates = sanitizeDates({ ...(d.dates || {}) });
  dt.refund = dt.allotment ? nextWorkingDay(dt.allotment, holidays) : "";
  dt.credit = dt.refund;
  d.datesEstimated = {};
  if (!dt.allotment && dt.close) { dt.allotment = nextWorkingDay(dt.close, holidays); d.datesEstimated.allotment = true; dt.refund = nextWorkingDay(dt.allotment, holidays); dt.credit = dt.refund; d.datesEstimated.refund = true; }
  if (!dt.listing && dt.close) { dt.listing = addWorkingDays(dt.close, 3, holidays); d.datesEstimated.listing = true; }

  // A listing price only means something once the issue has actually listed (the real or the
  // SEBI-cycle listing date has arrived) and only when it is in a believable range for the price band.
  const today = todayISO(now);
  const listed = dt.listing ? today >= dt.listing : !dt.close;
  const plausible = (v) => v > 0 && d.priceHigh > 0 && v >= d.priceHigh * 0.2 && v <= d.priceHigh * 6;
  if (!(listed && plausible(d.listingPrice))) {
    d.listingPrice = 0; d.closingDayPrice = 0; d.listingGainPercent = 0; d.lastClose = null; d.high52 = 0; d.low52 = 0;
  } else {
    if (!plausible(d.closingDayPrice)) d.closingDayPrice = 0;
    // Listing gain from the printed listing price (more reliable than parsing a % sentence).
    d.listingGainPercent = round((d.listingPrice - d.priceHigh) / d.priceHigh * 100, 2);
  }

  d.status = deriveStatus(dt, d.listingPrice > 0, now);
  return d;
}

function deriveStatus(dates = {}, listed = false, now = new Date()) {
  const t = todayISO(now);
  if (listed || (dates.listing && t >= dates.listing)) return "Listed";
  if (dates.allotment && t >= dates.allotment) return "Allotted";
  if (dates.close && t > dates.close) return "Closed";
  if (dates.open && t >= dates.open) return "Open";
  return "Upcoming";
}

// ---------------------------------------------------------------------------
// List page (cards)
// ---------------------------------------------------------------------------
const MONTHS_RANGE = /([A-Z][a-z]{2,8})\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?\s*(?:[–—-]|to)\s*(?:([A-Z][a-z]{2,8})\.?\s+)?(\d{1,2})(?:,?\s*(\d{4}))?/;
function parseCardRange(text, now) {
  const m = String(text).match(MONTHS_RANGE);
  if (!m || !monthNo(m[1])) return { open: "", close: "" };
  const m1 = monthNo(m[1]), m2 = m[4] ? monthNo(m[4]) : m1;
  let y2 = m[6] ? +m[6] : (m[3] ? +m[3] : now.getFullYear());
  let y1 = m[3] ? +m[3] : y2;
  if (!m[6] && m2 < m1) y2 = y1 + 1;
  if (!m[3] && m1 > m2 && !m[6]) y1 = y2 - 1;
  return { open: `${y1}-${pad2(m1)}-${pad2(+m[2])}`, close: `${y2}-${pad2(m2)}-${pad2(+m[5])}` };
}
const titleFromSlug = (slug) => String(slug).replace(/-ipo$/, "").split("-").map(w => w ? w[0].toUpperCase() + w.slice(1) : w).join(" ");
const NOT_AN_IPO = new RegExp(URLS.NOT_AN_IPO, "i");
const GENERIC_NAME = /^(?:ipo|ipos|current|upcoming|listed|mainboard|sme|all|view|apply|pre-?apply|coming soon)(?:\s+ipo)?$/i;

function parseCardListingPrice(text, priceBandHigh = 0) {
  const t = String(text || "");
  const patterns = [
    /(?:list(?:ing)?\s+price|list\s+price)\b[^\d]{0,30}(?:₹\s*)?([\d,.]+)(?:\s*\([A-Za-z]+\))?/i,
    /(?:list(?:ing)?\s+day\s+price|listing\s+(?:open|on|at)|listed\s+(?:on|at)|list(?:ed)?\s+(?:on|at))\b[^\d]{0,30}(?:₹\s*)?([\d,.]+)(?:\s*\([A-Za-z]+\))?/i,
    /(?:listing\s+at|listing\s+on|listed\s+at|listed\s+on)\b[^\d]{0,30}(?:₹\s*)?([\d,.]+)(?:\s*\([A-Za-z]+\))?/i
  ];
  for (const re of patterns) {
    const match = t.match(re);
    if (!match) continue;
    const price = parseNum(match[1]);
    const gainPercent = priceBandHigh > 0 && price > 0 ? round((price - priceBandHigh) / priceBandHigh * 100, 2) : 0;
    return {
      price: price > 0 && priceBandHigh > 0 && price >= priceBandHigh * 0.2 && price <= priceBandHigh * 6 ? price : 0,
      gainPercent
    };
  }
  return { price: 0, gainPercent: 0 };
}

function parseCard(slug, chunkHtml, now = new Date(), holidays = []) {
  const lines = htmlToLines(chunkHtml);
  const t = lines.join("  ");
  const head = (String(chunkHtml).match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i) || [])[1];
  const alt = (String(chunkHtml).match(/\b(?:alt|title)="([^"]{3,80})"/i) || [])[1];
  const name = scrub((head && htmlToLines(head).join(" ").replace(/\s*IPO\s*$/i, "").trim())
            || (alt && decodeEntities(alt).replace(/\b(?:logo|ipo)\b/ig, "").replace(/\s+/g, " ").trim())
            || titleFromSlug(slug));
  const band = parsePriceBand((t.match(/₹\s*[\d,.]+\s*(?:[–—-]|to)\s*₹?\s*[\d,.]+/) || [""])[0]);
  const lotM = t.match(/\bLot(?:\s*size)?\b[^\d]{0,14}(\d[\d,]*)/i) || t.match(/(\d[\d,]*)\s*(?:shares\s*)?\/\s*lot/i);
  const crM = t.match(/₹\s*([\d,.]+)\s*(?:Cr|crore)/i);
  const sharesM = t.match(/([\d,]{7,})\s*shares/i);
  const prem = t.match(/Exp\.?\s*(?:Premium)?[^₹\d]{0,14}(-|−)?\s*₹\s*([\d,.]+)\s*\(\s*([+\-−]?[\d.]+)\s*%\s*\)/i);
  const subM = t.match(/Sub(?:scribed|scription)?[^\d]{0,14}([\d,.]+)\s*[x×]/i);
  const range = parseCardRange(t, now);
  // Board = the card's own segment badge (see segmentBadge). Heading text and the "<a href=...>" residue the chunk starts with are dropped first.
  const badgeHtml = String(chunkHtml).replace(/^href="[^"]*"[^>]*>/i, "").replace(/<h[1-6]\b[\s\S]*?<\/h[1-6]>/gi, "\n");
  const badge = segmentBadge(htmlToLines(badgeHtml), name);
  const exList = badge.exchange || exchangeList(t.slice(0, 400));
  const exch = { isSme: badge.board === "SME", exchange: badge.board === "SME" && exList ? `${exList} SME` : exList };
  const price = band.high;
  const gmpAmount = prem ? (prem[1] ? -1 : 1) * parseNum(prem[2]) : 0;
  const gmpPercent = prem ? parseFloat(String(prem[3]).replace("−", "-")) : 0;
  const lotSize = lotM ? Math.floor(parseNum(lotM[1])) : 0;
  const listingInfo = parseCardListingPrice(t, price);
  let listingPrice = listingInfo.price;
  let listingGainPercent = listingInfo.gainPercent;
  if (!(price > 0 && listingPrice >= price * 0.2 && listingPrice <= price * 6)) { listingPrice = 0; listingGainPercent = 0; }
  const issueEst = !crM && !!(sharesM && price);
  const issueSize = crM ? parseNum(crM[1]) : (sharesM && price ? round(parseNum(sharesM[1]) * price / 1e7, 2) : 0);
  // Allotment / listing are not printed on the card. They follow SEBI's T+1 / T+3 working-day cycle, so show them as estimates.
  const allotmentDate = range.close ? nextWorkingDay(range.close, holidays) : "";
  const listingDate = range.close ? addWorkingDays(range.close, 3, holidays) : "";
  let status = deriveStatus({ open: range.open, close: range.close, allotment: allotmentDate, listing: listingDate }, false, now);
  if (listingPrice > 0 && listingDate && todayISO(now) >= listingDate) status = "Listed";
  else if (listingPrice > 0 && status !== "Listed") { listingPrice = 0; listingGainPercent = 0; }  // not listed yet — whatever was printed is not a listing price
  if (listingPrice > 0 && price > 0 && !listingGainPercent) listingGainPercent = round((listingPrice - price) / price * 100, 2);
  return {
    marketId: slug, slug, name, isSme: exch.isSme, board: badge.board, exchange: exch.exchange,
    status, price, priceLow: band.low, lotSize, issueSize, issueSizeEstimated: issueEst,
    minInvestment: lotSize && price ? Math.round(lotSize * price) : 0,
    gmpAmount, gmpPercent: round(gmpPercent, 2),
    estListing: price > 0 ? price + gmpAmount : 0,
    expectedProfit: lotSize > 0 && gmpAmount ? Math.round(lotSize * gmpAmount) : 0,
    subscriptionText: subM ? `${subM[1]}x` : "",
    subscription: subM ? parseNum(subM[1]) : 0,
    openDate: range.open, closeDate: range.close,
    allotmentDate, refundDate: allotmentDate ? nextWorkingDay(allotmentDate, holidays) : "", listingDate, datesEstimated: true,
    listingPrice, listingGainPercent, tentative: /tentative/i.test(t)
  };
}

// A card is kept only when it is a real IPO with its open AND close dates announced.
function isUsableCard(r) {
  if (!r || !r.slug || NOT_AN_IPO.test(r.slug)) return false;
  if (!r.name || GENERIC_NAME.test(r.name)) return false;
  if (!r.openDate || !r.closeDate) return false;                                   // TBA / "coming soon"
  if (r.closeDate < r.openDate) return false;
  if (r.tentative && !TUNING.INCLUDE_TENTATIVE) return false;
  return true;
}

// Fold a duplicate of the same IPO into `prev`: empty fields are filled, nothing already known is overwritten. The board is taken whole
// (the first card that printed a badge wins) and isSme always follows it — a stray `false -> true` flip can no longer happen.
function mergeCardRow(prev, row) {
  for (const k of Object.keys(row)) if (k !== "isSme" && (!prev[k] || prev[k] === 0) && row[k]) prev[k] = row[k];
  prev.isSme = prev.board === "SME";
  return prev;
}

function parseListPage(html, now = new Date(), holidays = []) {
  const raw = String(html || "");
  const hits = [];
  for (const pat of URLS.CARD_LINK_PATTERNS) {
    const re = new RegExp(pat, "gi"); let m;
    while ((m = re.exec(raw))) {
      const slug = m[1].toLowerCase();
      if (NOT_AN_IPO.test(slug)) continue;                                          // filter / category tabs
      hits.push({ slug, pos: m.index, end: m.index + m[0].length });
    }
  }
  hits.sort((a, b) => a.pos - b.pos);
  // group consecutive hits of the same slug (logo link + name link + "View" link)
  const groups = [];
  for (const h of hits) {
    const g = groups[groups.length - 1];
    if (g && g.slug === h.slug) g.last = h.end; else groups.push({ slug: h.slug, first: h.pos, last: h.end });
  }
  const rows = new Map();
  groups.forEach((g, i) => {
    const nextStart = i + 1 < groups.length ? groups[i + 1].first : raw.length;
    // Stop at the end of this card's container / the next section heading so the NEXT block's text never leaks in.
    const tail = raw.slice(g.last, Math.min(nextStart, g.last + 900));
    const stop = tail.search(/<\/li>|<\/article>|<h[12]\b|<\/section>/i);
    const end = stop >= 0 ? g.last + stop : Math.min(nextStart, g.last + 900);
    const row = parseCard(g.slug, raw.slice(g.first, end), now, holidays);
    // Only a real card (name + announced open/close dates) may speak for an IPO. A footer / menu link to the same slug has no dates,
    // so whatever text trails it can never reach the merged row.
    if (!isUsableCard(row)) return;
    const prev = rows.get(g.slug);
    if (!prev) rows.set(g.slug, row); else mergeCardRow(prev, row);
  });
  return [...rows.values()];
}

// ---------------------------------------------------------------------------
// Mapping to the app's `ipos` schema
// ---------------------------------------------------------------------------
const norm = (s) => String(s || "").toLowerCase().replace(/\b(ipo|ltd|limited|sme|nse|bse|pvt|private|manufacturing business|india)\b/g, "").replace(/[^a-z0-9]/g, "");

// NII ("HNI") multiple the app stores. Prefer the printed NII figure; otherwise weight bHNI / sHNI by shares offered.
function hniOf(sub) {
  if (!sub) return null;
  if (sub.nii != null) return sub.nii;
  if (sub.bhni != null && sub.shni != null) {
    const ob = sub.shares && sub.shares.bhni && sub.shares.bhni.offer, os = sub.shares && sub.shares.shni && sub.shares.shni.offer;
    if (ob && os) return round((sub.bhni * ob + sub.shni * os) / (ob + os), 2);
  }
  return null;
}
function subscriptionForApp(sub, prev) {
  prev = prev || {};
  const keep = (v, old) => (v != null ? v : (old || 0));
  if (!sub) return { qib: prev.qib || 0, hni: prev.hni || 0, retail: prev.retail || 0, employee: prev.employee || 0, shareholder: prev.shareholder || 0, dayWise: prev.dayWise || [] };
  return {
    qib: keep(sub.qib, prev.qib), hni: keep(hniOf(sub), prev.hni), retail: keep(sub.retail, prev.retail),
    employee: keep(sub.employee, prev.employee), shareholder: keep(sub.shareholder, prev.shareholder),
    dayWise: sub.dayWise && sub.dayWise.length ? sub.dayWise : (prev.dayWise || [])
  };
}
const retailMaxLots = (d) => { const r = (d.lotTable || []).find(x => x.category === "retail" && x.bound === "max"); return r ? r.lots : 1; };

// Everything that has no dedicated column is kept here (JSON) so nothing scraped is lost.
function marketDetailsFor(d, now = new Date()) {
  const dates = d.dates || {};
  return {
    source: "market", slug: d.slug, fetchedAt: now.toISOString(),
    tentative: !!d.tentative, board: d.board, exchange: d.exchange, aliasName: d.aliasName || "", issueType: d.issueType || "", issueKind: d.issueKind || "",
    issueShares: d.issueShares || 0, issueSizeEstimated: !!d.issueSizeEstimated, freshIssue: d.freshIssue || null, offerForSale: d.offerForSale || null,
    retailPortion: d.retailPortion || 0, minInvestment: d.minInvestment || 0, drhpApproved: d.drhpApproved || "", promoters: d.promoters || "",
    promoterHoldingPre: d.promoterHoldingPre || 0, promoterHoldingPost: d.promoterHoldingPost || 0,
    incorporated: d.incorporated || "", employees: d.employees || "",
    dates: { open: dates.open || "", close: dates.close || "", allotment: dates.allotment || "", refund: dates.refund || "", credit: dates.credit || "", listing: dates.listing || "", anchor: dates.anchor || "" },
    datesEstimated: d.datesEstimated || {},
    gmp: { current: d.gmp.current, percent: d.gmp.percent, indicative: d.gmp.indicative, asOf: d.gmp.asOf, asOfTime: d.gmp.asOfTime, min: d.gmp.min, max: d.gmp.max, observations: (d.gmp.observations || []).slice(-TUNING.MAX_GMP_OBS), ...(d.gmp.source ? { source: d.gmp.source } : {}) },
    subscription: d.subscription || null, reservation: d.reservation || null,
    lotTable: d.lotTable || [], lotTableComputed: !!d.lotTableComputed,
    financials: d.financials || null, valuation: d.valuation || null,
    lastClose: d.lastClose || null, high52: d.high52 || 0, low52: d.low52 || 0,
    about: d.about || null, objectives: d.objectives || null, anchorInvestors: d.anchorInvestors || null,
    strengths: d.strengths || null, risks: d.risks || null, peers: d.peers || null, contact: d.contact || null
  };
}

function toIpoRecord(d, now = new Date()) {
  const dates = d.dates || {};
  const real = (k) => (d.datesEstimated && d.datesEstimated[k] ? "" : dates[k] || "");       // never persist an estimated date
  const rec = {
    name: d.name, code: "", importCode: "", marketId: d.slug,
    price: d.priceHigh, priceBandLow: d.priceLow, priceBandHigh: d.priceHigh,
    lotSize: d.lotSize || 1, minLots: 1, maxLotsRetail: retailMaxLots(d),
    issueSize: d.issueSizeCr || 0, faceValue: d.faceValue || 0,
    status: d.status, statusMode: "auto",
    openDate: dates.open, closeDate: dates.close, allotmentDate: real("allotment"), refundDate: real("allotment") ? dates.refund : "", listingDate: real("listing"),
    subscription: subscriptionForApp(d.subscription, null),
    gmpPercent: d.gmp.percent || 0, gmpHistory: d.gmpDaily || [],
    listingPrice: d.listingPrice || 0, closingDayPrice: d.closingDayPrice || 0, listingGainPercent: d.listingGainPercent || 0,
    registrar: d.registrar || "", leadManagers: d.leadManagers || "",
    exchange: d.exchange || "", board: d.board || "",
    marketDetails: marketDetailsFor(d, now),
    notes: `Created from Live market on ${todayISO(now)}.` + (d.tentative ? " Dates / price band / lot size are TENTATIVE — use Update from Live market once they are final." : "")
  };
  for (const k of ["openDate", "closeDate", "allotmentDate", "refundDate", "listingDate"]) if (!rec[k]) delete rec[k];
  return rec;
}

// PATCH for an existing IPO. Live fields always refresh; static fields (price band,
// lot, registrar …) only fill blanks — or replace values that were saved while the
// source still marked them tentative. Names, codes, notes and status are never touched.
function toIpoPatch(d, existing, now = new Date()) {
  const dates = d.dates || {};
  const est = d.datesEstimated || {};
  const wasTentative = !!(existing.marketDetails && existing.marketDetails.tentative);
  const patch = { marketId: d.slug, gmpPercent: d.gmp.percent || 0, marketDetails: marketDetailsFor(d, now) };
  const set = (k, v) => { if (v && v !== existing[k]) patch[k] = v; };
  const fill = (k, v, empty = (x) => !x) => { if (v && (empty(existing[k]) || wasTentative) && v !== existing[k]) patch[k] = v; };
  // An ESTIMATED date (page printed none) is never written over a saved value or stored.
  for (const [k, v, key] of [["openDate", dates.open], ["closeDate", dates.close], ["allotmentDate", dates.allotment, "allotment"], ["refundDate", dates.refund, "refund"], ["listingDate", dates.listing, "listing"]]) {
    if (key && est[key]) continue;
    set(k, v);
  }
  fill("price", d.priceHigh); fill("priceBandLow", d.priceLow); fill("priceBandHigh", d.priceHigh);
  fill("lotSize", d.lotSize); fill("issueSize", d.issueSizeCr); fill("faceValue", d.faceValue);
  fill("registrar", d.registrar); fill("leadManagers", d.leadManagers);
  fill("exchange", d.exchange); fill("board", d.board);
  fill("maxLotsRetail", retailMaxLots(d), (x) => !x || x <= 1);
  set("listingPrice", d.listingPrice); set("closingDayPrice", d.closingDayPrice);
  if (d.listingGainPercent) set("listingGainPercent", d.listingGainPercent);
  if (d.subscription) patch.subscription = subscriptionForApp(d.subscription, existing.subscription || {});
  if (d.gmpDaily && d.gmpDaily.length) patch.gmpHistory = d.gmpDaily;
  return patch;
}

function findExisting(live, ipos) {
  const list = ipos || [];
  const id = live.marketId || live.slug;
  if (id) { const byId = list.find(i => i.marketId && String(i.marketId) === String(id)); if (byId) return byId; }
  const n = norm(live.name);
  if (!n) return null;
  return list.find(i => norm(i.name) === n) || null;
}

// ---------------------------------------------------------------------------
// Service (network + cache)
// ---------------------------------------------------------------------------
const STATUS_ORDER = { Open: 0, Upcoming: 1, Closed: 2, Allotted: 3, Listed: 4 };
const byOrder = (a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9)
  || (a.status === "Open" || a.status === "Upcoming" ? (a.openDate || "").localeCompare(b.openDate || "") : (b.openDate || "").localeCompare(a.openDate || ""))
  || a.name.localeCompare(b.name);

// `gmpFallback` (optional) = services/gmp-fallback.js. It is only ever asked to fill a GMP the source left empty,
// every call is guarded here AND never throws inside, so the live feed behaves exactly as before without it.
function createService({ db, settings, fetchImpl, now = () => new Date(), debugDir, holidaySource, onOpen, gmpFallback } = {}) {
  const doFetch = fetchImpl || require("./net-fetch").defaultFetch;
  // Extra exchange holidays: the synced calendar in the database (+ the user's own list) when a source is wired in,
  // otherwise just the `market.holidays` setting. working-days.js adds the built-in list on top.
  const settingsHolidays = () => { try { const v = settings && typeof settings.get === "function" ? settings.get("market.holidays") : null; return Array.isArray(v) ? v : []; } catch (_) { return []; } };
  const holidays = async () => { if (typeof holidaySource === "function") { try { const v = await holidaySource(); if (Array.isArray(v)) return v; } catch (_) { /* fall through */ } } return settingsHolidays(); };
  let listCache = null;            // { at, rows }
  const detailCache = new Map();   // slug -> { at, data }

  async function http(url) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TUNING.TIMEOUT_MS);
    try {
      const res = await doFetch(url, { signal: ctl.signal, headers: { "User-Agent": TUNING.USER_AGENT, Accept: "text/html,application/xhtml+xml,*/*", "Accept-Language": "en-IN,en;q=0.9", Referer: URLS.SITE + "/" } });
      if (!res.ok) throw new Error(`The market data source returned HTTP ${res.status}.`);
      return await res.text();
    } catch (e) {
      if (e && e.name === "AbortError") throw new Error(`The market data source timed out after ${TUNING.TIMEOUT_MS / 1000}s. Check your internet connection / firewall.`);
      if (e && /HTTP \d+/.test(String(e.message))) throw e;
      const detail = [e && e.message, e && e.cause && (e.cause.code || e.cause.message)].filter(Boolean).join(" — ");
      throw new Error("Cannot reach the market data source (" + scrub(detail || "unknown network error") + "). Check your internet connection.");
    } finally { clearTimeout(t); }
  }
  function saveDebug(name, html) {
    if (!debugDir) return "";
    try { fs.mkdirSync(debugDir, { recursive: true }); const f = path.join(debugDir, name.replace(/[^a-z0-9._-]/gi, "_") + ".html"); fs.writeFileSync(f, html); return f; } catch (_) { return ""; }
  }

  // Backup GMP for cards the source printed no premium for. Best-effort: any failure leaves the rows untouched.
  async function backupGmp(rows, force) {
    if (!gmpFallback || typeof gmpFallback.fillRows !== "function") return 0;
    try { const r = await gmpFallback.fillRows(rows, { force }); return (r && r.filled) || 0; }
    catch (_) { return 0; }
  }

  async function decorate(rows, at, stale = false, warning = "") {
    const ipos = db ? await db.list("ipos", { limit: 1e9 }) : [];
    return { fetchedAt: new Date(at).toISOString(), stale, warning, source: "Live market",
      rows: rows.map(r => {
        const ex = findExisting(r, ipos);
        // For an IPO already in "My IPOs" the app's own saved listing price / gain is the truth — the list card carries it along.
        const own = ex && Number(ex.listingPrice) > 0 ? { existingListingPrice: Number(ex.listingPrice), existingListingGain: Number(ex.listingGainPercent) || 0 } : {};
        const board = r.board || (ex && (ex.board === "SME" || ex.board === "Mainboard") ? ex.board : "");   // a card with no badge borrows the saved record's board — never a guess
        return { ...r, board, isSme: board === "SME", existingIpoId: ex ? ex.ipoId : null, ...own };
      }) };
  }

  async function list({ force = false } = {}) {
    if (!force && listCache && Date.now() - listCache.at < TUNING.LIST_CACHE_MS) return decorate(listCache.rows, listCache.at, false);
    const n = now();
    try { if (typeof onOpen === "function") onOpen(); } catch (_) { /* e.g. refresh the holiday calendar in the background */ }
    const hol = await holidays();
    const pages = await Promise.allSettled(URLS.LIST_PAGES.map(u => http(u)));
    const merged = new Map(); let lastErr = null, anyOk = false, firstHtml = "";
    pages.forEach(p => {
      if (p.status === "rejected") { lastErr = p.reason; return; }
      anyOk = true; firstHtml = firstHtml || p.value;
      for (const r of parseListPage(p.value, n, hol)) {
        const prev = merged.get(r.slug);
        if (!prev) merged.set(r.slug, r); else mergeCardRow(prev, r);
      }
    });
    const rows = [...merged.values()].sort(byOrder);
    if (!rows.length) {
      const saved = anyOk ? saveDebug("list-page", firstHtml) : "";
      const err = anyOk ? new Error("The live market page loaded but no IPOs with announced dates were recognised — the page layout may have changed (see CARD_LINK_PATTERNS in main/config/market-urls.js)." + (saved ? ` Raw page saved to ${saved}.` : ""))
                        : (lastErr || new Error("The market data source returned nothing."));
      if (listCache) return decorate(listCache.rows, listCache.at, true, err.message);
      throw err;
    }
    await backupGmp(rows, force);                                                   // fills only cards with no GMP; never throws
    listCache = { at: Date.now(), rows };
    return decorate(rows, listCache.at);
  }

  async function details(marketId, { force = false } = {}) {
    const slug = String(marketId || "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error("Invalid IPO identifier.");
    const c = detailCache.get(slug);
    if (!force && c && Date.now() - c.at < TUNING.DETAIL_CACHE_MS) return c.data;
    const urls = { detail: CFG.url(URLS.DETAIL_PAGE, { slug }), subscription: CFG.url(URLS.SUBSCRIPTION_PAGE, { slug }), gmp: CFG.url(URLS.GMP_PAGE, { slug }) };
    const [rd, rs, rg] = await Promise.allSettled([http(urls.detail), http(urls.subscription), http(urls.gmp)]);
    if (rd.status === "rejected") throw rd.reason;
    const warnings = [];
    const detail = parseDetail(rd.value, { slug });
    let subscription = {}, gmp = {};
    if (rs.status === "fulfilled") subscription = parseDetail(rs.value, { slug }); else warnings.push("Subscription page unavailable: " + scrub(rs.reason.message));
    if (rg.status === "fulfilled") gmp = parseDetail(rg.value, { slug }); else warnings.push("GMP history unavailable: " + scrub(rg.reason.message));
    if (detail._fields < TUNING.MIN_FIELDS_OK) {
      const saved = saveDebug("detail-" + slug, rd.value);
      warnings.push(`Only ${detail._fields} fields were recognised on the IPO page — the page layout may have changed; update LABELS in main/config/market-urls.js.` + (saved ? ` Raw page saved to ${saved}.` : ""));
    }
    const data = mergeDetails(slug, { detail, subscription, gmp }, now(), await holidays());
    if (!data.name) data.name = titleFromSlug(slug);
    if (gmpFallback && typeof gmpFallback.fillDetail === "function" && data.status !== "Listed") {
      let used = false;
      try { used = await gmpFallback.fillDetail(data, { force }); } catch (_) { used = false; }
      if (used) warnings.push("GMP is shown from the backup source (the main source had none).");
    }
    if (!data.priceHigh) warnings.push("Price band not published yet.");
    if (!data.subscription && data.status !== "Upcoming") warnings.push("Live subscription figures are not published yet.");
    data.warnings = warnings.map(scrub); data.fetchedAt = now().toISOString();
    detailCache.set(slug, { at: Date.now(), data });
    return data;
  }

  async function prepareCreate(marketId) {
    const d = await details(marketId, { force: true });          // always the IPO's own pages — never the list cards
    const ipos = await db.list("ipos", { limit: 1e9 });
    const ex = findExisting({ marketId: d.slug, name: d.name }, ipos);
    if (ex) { const e = new Error(`"${ex.name}" is already in your IPOs.`); e.code = "ALREADY_EXISTS"; e.ipoId = ex.ipoId; throw e; }
    return { record: toIpoRecord(d, now()), warnings: d.warnings };
  }

  async function update(marketId, ipoId) {
    const ex = await db.get("ipos", ipoId);
    if (!ex) throw new Error("IPO not found.");
    const d = await details(marketId, { force: true });
    const patch = toIpoPatch(d, ex, now());
    const saved = await db.update("ipos", ipoId, patch);
    return { saved, changed: Object.keys(patch).filter(k => k !== "marketDetails"), warnings: d.warnings };
  }

  return { list, details, prepareCreate, update, _clearCache() { listCache = null; detailCache.clear(); } };
}

module.exports = {
  reconcileObservations, sanitizeDates, timelineDates, findDateLoose, collapseRows, mergeValueRuns,
  htmlToLines, htmlToDoc, decodeEntities, parseNum, toISODate, findDate, findTime, getValue, getValues, matchLabel, scrub, catKeyOf,
  parsePriceBand, parseIssueSize, parseGmpObservations, mergeObservations, dailySeries, parseSubscription, parseSubscriptionLines, parseReservation, parseLotTable,
  parseFinancials, parseValuation, parseContact, parseDetail, parseCard, parseCardRange, parseListPage, isUsableCard, segmentBadge, computeLotTable, mergeDetails, mergeSubscription, deriveStatus,
  toIpoRecord, toIpoPatch, marketDetailsFor, subscriptionForApp, findExisting, createService
};
