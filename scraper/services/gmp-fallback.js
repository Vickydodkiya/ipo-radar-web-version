// ============================================================================
// main/services/gmp-fallback.js
// BACKUP grey-market-premium (GMP) source.
//
// The primary "Live market" feed (services/market-data.js) is the only source of IPO
// details. This module reads a second public GMP table and is used for exactly two things:
//
//   1. fillRows(rows)   – a live card that came back WITHOUT a GMP gets it from here.
//   2. fillDetail(d)    – an IPO whose GMP history is empty gets its GMP from here.
//   3. list()           – feeds the "GMP Board" page (every IPO in the table).
//
// Safety rules (the main app must never be affected by this file):
//   * fillRows / fillDetail NEVER throw and never reject — any problem returns quietly.
//   * A GMP the primary feed already provided is never overwritten.
//   * Network use is lazy: the table is only downloaded when something actually needs it,
//     cached, and after a failure it is not retried for FAIL_HOLD_MS (Refresh bypasses that).
//   * Every value is validated; an unmatched or ambiguous IPO name is skipped, never guessed.
//   * The page is read as text lines through the same tolerant HTML reader the primary
//     feed uses, so a markup/class-name change does not matter — only the printed headers.
//
// Pure helpers are exported for unit tests; network goes through the injectable `fetchImpl`.
// ============================================================================

const fs = require("fs");
const path = require("path");
const CFG = require("../config/market-urls");
const M = require("./market-data");
const { GMP_FALLBACK: G } = CFG;

const pad2 = (n) => String(n).padStart(2, "0");
const round = (n, d = 2) => { const k = Math.pow(10, d); return Math.round(n * k) / k; };
const cellsOf = (line) => String(line).split("\t");
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// ---------------------------------------------------------------------------
// Small parsers
// ---------------------------------------------------------------------------
// "-₹5", "₹-5", "− 5", "(5)" -> negative; plain "24", "₹1,024.50" -> positive. null when no number at all.
function money(text) {
  const t = String(text == null ? "" : text).replace(/[−–—]/g, "-");
  const m = t.match(/(-)?\s*(?:₹|rs\.?)?\s*(-)?\s*(\d[\d,]*(?:\.\d+)?)/i);
  if (!m) return null;
  const v = parseFloat(m[3].replace(/,/g, ""));
  if (!Number.isFinite(v)) return null;
  return m[1] || m[2] ? -v : v;
}

// "8-Dec" / "8 Dec" / "8-Dec-2026" -> ISO. The table prints no year, so choose the year that puts the
// date closest to `now` (an IPO schedule is always within a few months of today).
function dayMonth(text, now = new Date()) {
  const m = String(text || "").match(/(\d{1,2})(?:st|nd|rd|th)?[\s\-/]+([A-Za-z]{3,9})\.?(?:[\s\-/,]+(\d{4}))?/);
  if (!m) return "";
  const mon = MON[m[2].slice(0, 3).toLowerCase()];
  const day = +m[1];
  if (!mon || day < 1 || day > 31) return "";
  if (m[3]) return `${m[3]}-${pad2(mon)}-${pad2(day)}`;
  let best = "", bestGap = Infinity;
  for (const y of [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1]) {
    const gap = Math.abs(new Date(y, mon - 1, day, 12).getTime() - now.getTime());
    if (gap < bestGap) { bestGap = gap; best = `${y}-${pad2(mon)}-${pad2(day)}`; }
  }
  return best;
}
const timeOf = (text) => { const m = String(text || "").match(/\b(\d{1,2}):(\d{2})\b/); return m ? `${pad2(m[1])}:${m[2]}` : ""; };

// "Mehta Hitech IPOU" / "Mehta Hitech IPO U" / "X Ltd. IPO SME O" -> { name, badge, isSme }
function parseName(cell) {
  let s = String(cell || "").replace(/\s+/g, " ").trim();
  let isSme = false, badge = "";
  // "Aditya Creative Ornaments NSE SMEU" / "... NSE SME U": the exchange, "SME" and the status letter run together. Needs the NSE/BSE in front, so a name such as "SMEC Ltd" is never touched.
  const glued = s.match(/\b(?:NSE|BSE)\s+SME(?:\s?(CT|LT|LP|LN|U|O|C|L))?(?![A-Za-z])/);
  if (glued) { isSme = true; badge = glued[1] || ""; s = s.replace(glued[0], " ").replace(/\s+/g, " ").trim(); }
  else if (/\bSME\b/.test(s)) { isSme = true; s = s.replace(/\bSME\b/g, " ").replace(/\s+/g, " ").trim(); }
  const m = s.match(/^(.*?)\s*\bIPO\s*(CT|LT|LP|LN|U|O|C|L)?\s*$/);
  if (m) { s = m[1].trim(); badge = m[2] || badge; }
  s = s.replace(/\s*\b(?:IPO)\b\s*$/i, "").replace(/[\s,.-]+$/, "").trim();
  return { name: s, badge, isSme };
}

// "₹203 (30.90%) 166 ↓ / 203 ↑"  ->  { gmp: 203, percent: 30.9, low: 166, high: 203 }
function parseGmpCell(cell) {
  const s = String(cell || "").replace(/\s+/g, " ").trim();
  const out = { gmp: null, percent: null, low: null, high: null };
  if (!s || /^[-–—]+$/.test(s) || /^n\/?a$/i.test(s)) return out;
  const range = s.match(/(-?[\d,.]+)\s*↓\s*\/?\s*(-?[\d,.]+)\s*↑/);
  const head = range ? s.slice(0, range.index) : s;
  const pm = head.match(/\(\s*([+\-−–]?\s*[\d.]+)\s*%\s*\)/);
  if (pm) out.percent = money(pm[1]);
  const first = money(head.replace(/\([^)]*\)/g, " "));
  if (first != null) out.gmp = first;
  if (range) { out.low = money(range[1]); out.high = money(range[2]); }
  if (out.percent != null && Math.abs(out.percent) > 1000) out.percent = null;      // garbage guard
  return out;
}

// "3-Dec GMP: 203"  ->  { date, gmp }   (history point the table prints inside the date cells)
function parseDateCell(cell, now) {
  const s = String(cell || "");
  const date = dayMonth(s, now);
  const g = s.match(/GMP\s*:?\s*([+\-−–]?\s*(?:₹)?\s*[\d,.]+)/i);
  return { date, gmp: g ? money(g[1]) : null };
}

const ratingOf = (cell) => { const n = (String(cell || "").match(/🔥/g) || []).length; return n || null; };
const timesOf = (cell) => { const m = String(cell || "").match(/([\d,]+(?:\.\d+)?)\s*[x×]/i); return m ? parseFloat(m[1].replace(/,/g, "")) : null; };

// ---------------------------------------------------------------------------
// Report page -> rows
// ---------------------------------------------------------------------------
const stripArrows = (s) => String(s || "").replace(/[↑↓⇅⇵▲▼△▽]/g, "").replace(/\s+/g, " ").trim();

function columnMap(cells) {
  const map = {};
  cells.forEach((c, i) => {
    // The real header reads "🔥Rating" — an icon before the word. Leading symbols are dropped so "^rating" still matches (it did not, and the whole Rating column was lost).
    const t = stripArrows(c).toLowerCase().replace(/^[^\p{L}\p{N}]+/u, "");
    for (const [field, pats] of Object.entries(G.COLUMNS)) {
      if (field in map) continue;
      if (pats.some(re => re.test(t))) { map[field] = i; break; }
    }
  });
  return map;
}
const isHeader = (cells) => { const m = columnMap(cells); return "name" in m && "gmp" in m && Object.keys(m).length >= 5; };

function parseGmpReport(html, now = new Date()) {
  const lines = M.htmlToLines(html);
  let map = null;
  const rows = [];
  const seen = new Set();
  for (const line of lines) {
    const cells = cellsOf(line);
    if (cells.length < 6) continue;
    if (isHeader(cells)) { map = columnMap(cells); continue; }
    const col = map || Object.fromEntries(G.DEFAULT_ORDER.map((k, i) => [k, i]));
    const at = (k) => (k in col ? cells[col[k]] : undefined);
    const nm = parseName(at("name"));
    if (!nm.name || nm.name.length < 2 || !/[A-Za-z]{2}/.test(nm.name)) continue;
    // A data row has a GMP cell shaped like a premium (₹…, a % or a dash) — filters out stray text rows.
    const gcell = String(at("gmp") == null ? "" : at("gmp"));
    if (!/₹|%|^\s*[-–—]\s*$|\d/.test(gcell)) continue;
    const g = parseGmpCell(gcell);
    const o = parseDateCell(at("open"), now), c = parseDateCell(at("close"), now);
    const a = parseDateCell(at("allotment"), now), l = parseDateCell(at("listing"), now);
    const upd = String(at("updated") || "");
    const price = (String(at("price") || "").match(/\d[\d,]*(?:\.\d+)?/g) || []).map(x => parseFloat(x.replace(/,/g, ""))).filter(Number.isFinite);
    const sizeM = String(at("size") || "").match(/([\d,]+(?:\.\d+)?)/);
    const lotM = String(at("lot") || "").match(/\d[\d,]*/);
    const issuePrice = price.length ? Math.max(...price) : 0;
    const lotSize = lotM ? parseInt(lotM[0].replace(/,/g, ""), 10) : 0;
    const history = [o, c, a, l].filter(x => x.date && isNum(x.gmp)).map(x => ({ date: x.date, gmp: x.gmp }));
    const row = {
      key: normName(nm.name), name: nm.name, isSme: nm.isSme, board: nm.isSme ? "SME" : "Mainboard", badge: nm.badge,
      gmp: g.gmp, gmpPercent: g.percent, gmpLow: g.low, gmpHigh: g.high,
      // Rating = the 🔥 run of the mapped column; if the header could not be mapped, the row's own cell made only of 🔥 is the rating.
      rating: ratingOf(at("rating")) || ratingOf(cells.find(c => /^(?:🔥\s*)+$/.test(String(c).trim()))), subscription: timesOf(at("sub")),
      price: issuePrice, issueSizeCr: sizeM ? parseFloat(sizeM[1].replace(/,/g, "")) : 0, lotSize,
      openDate: o.date, closeDate: c.date, allotmentDate: a.date, listingDate: l.date,
      updatedDate: dayMonth(upd, now), updatedTime: timeOf(upd),
      anchor: /✅|✔|\byes\b/i.test(String(at("anchor") || "")),
      history
    };
    if (row.gmpPercent == null && isNum(row.gmp) && row.price > 0) row.gmpPercent = round(row.gmp / row.price * 100, 2);
    row.status = G.BADGES[nm.badge] || statusFromDates(row, now);
    row.estListing = isNum(row.gmp) && row.price > 0 ? round(row.price + row.gmp, 2) : 0;
    row.perLot = isNum(row.gmp) && row.lotSize > 0 ? Math.round(row.gmp * row.lotSize) : 0;
    const id = row.key + "|" + row.openDate;
    if (!row.key || seen.has(id)) continue;
    seen.add(id);
    rows.push(row);
  }
  return rows;
}

function statusFromDates(r, now = new Date()) {
  const t = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  if (r.listingDate && t >= r.listingDate) return "Listed";
  if (r.allotmentDate && t >= r.allotmentDate) return "Allotted";
  if (r.closeDate && t > r.closeDate) return "Closed";
  if (r.openDate && t >= r.openDate) return "Open";
  return "Upcoming";
}

// ---------------------------------------------------------------------------
// Name matching (same normalisation idea as market-data.js)
// ---------------------------------------------------------------------------
function normName(s) {
  return String(s || "").toLowerCase().replace(/\([^)]*\)/g, " ")
    .replace(/\b(ipo|ltd|limited|sme|nse|bse|pvt|private|the|manufacturing business|india)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}
const mmdd = (iso) => (/^\d{4}-(\d{2}-\d{2})$/.exec(iso || "") || [])[1] || "";

// The one fallback row that is the same IPO as (name, openISO) — or null. Never guesses between several.
function matchRow(rows, name, openISO) {
  const n = normName(name);
  if (!n || !rows || !rows.length) return null;
  const sameDate = (r) => !openISO || !r.openDate || mmdd(r.openDate) === mmdd(openISO);
  let hits = rows.filter(r => r.key === n);
  if (hits.length > 1) hits = hits.filter(sameDate);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return null;
  // Loose: one name is the beginning of the other (e.g. "Hd Fire Protect" vs "Hd Fire Protect Industries"); needs a date to agree.
  hits = rows.filter(r => {
    const a = r.key, b = n, short = a.length <= b.length ? a : b, long = a.length <= b.length ? b : a;
    return short.length >= 7 && long.startsWith(short);
  }).filter(r => openISO && r.openDate && mmdd(r.openDate) === mmdd(openISO));
  return hits.length === 1 ? hits[0] : null;
}

// ---------------------------------------------------------------------------
// Applying a fallback row to the primary feed's shapes (pure; no throws on odd input)
// ---------------------------------------------------------------------------
function applyToCard(card, fb) {
  if (!card || !fb || !isNum(fb.gmp)) return false;
  if (card.gmpAmount || card.gmpPercent) return false;                               // never overwrite the primary feed's GMP
  const percent = isNum(fb.gmpPercent) ? fb.gmpPercent : 0;
  if (!fb.gmp && !percent) return false;
  const price = card.price || fb.price || 0;
  const lot = card.lotSize || fb.lotSize || 0;
  card.gmpAmount = fb.gmp;
  card.gmpPercent = round(percent, 2);
  card.estListing = price > 0 ? price + fb.gmp : 0;
  card.expectedProfit = lot > 0 ? Math.round(lot * fb.gmp) : 0;
  card.gmpSource = "backup";
  card.gmpUpdated = fb.updatedDate ? `${fb.updatedDate}${fb.updatedTime ? " " + fb.updatedTime : ""}` : "";
  return true;
}

function applyToDetail(d, fb, now = new Date()) {
  if (!d || !fb || !isNum(fb.gmp)) return false;
  const have = d.gmp && ((d.gmp.observations && d.gmp.observations.length) || d.gmp.current);
  if (have) return false;
  const price = d.priceHigh || fb.price || 0;
  const pts = (fb.history || []).map(h => ({ date: h.date, time: "", gmp: h.gmp, change: null, gmpPercent: null, indicativePrice: null }));
  if (fb.updatedDate) pts.push({ date: fb.updatedDate, time: fb.updatedTime || "", gmp: fb.gmp, change: null, gmpPercent: null, indicativePrice: null });
  const obs = M.reconcileObservations(M.mergeObservations(pts), price);
  const last = obs.length ? obs[obs.length - 1] : null;
  d.gmp = {
    observations: obs, current: fb.gmp,
    percent: isNum(fb.gmpPercent) ? fb.gmpPercent : (price > 0 ? round(fb.gmp / price * 100, 2) : 0),
    indicative: price > 0 ? price + fb.gmp : 0,
    asOf: (last && last.date) || fb.updatedDate || "", asOfTime: (last && last.time) || fb.updatedTime || "",
    min: isNum(fb.gmpLow) ? Math.min(fb.gmpLow, ...obs.map(o => o.gmp)) : (obs.length ? Math.min(...obs.map(o => o.gmp)) : fb.gmp),
    max: isNum(fb.gmpHigh) ? Math.max(fb.gmpHigh, ...obs.map(o => o.gmp)) : (obs.length ? Math.max(...obs.map(o => o.gmp)) : fb.gmp),
    source: "backup"
  };
  d.gmpDaily = M.dailySeries(obs);
  d.gmpSource = "backup";
  return true;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------
function createService({ fetchImpl, now = () => new Date(), debugDir } = {}) {
  const doFetch = fetchImpl || require("./net-fetch").defaultFetch;
  let cache = null;                 // { at, rows, fetchedAt }
  let fail = null;                  // { at, message }
  let inflight = null;

  async function http(url) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), G.TIMEOUT_MS);
    try {
      const res = await doFetch(url, { signal: ctl.signal, headers: { "User-Agent": CFG.TUNING.USER_AGENT, Accept: "text/html,application/xhtml+xml,*/*", "Accept-Language": "en-IN,en;q=0.9" } });
      if (!res || !res.ok) throw new Error(`The backup GMP source returned HTTP ${res && res.status}.`);
      return await res.text();
    } catch (e) {
      if (e && e.name === "AbortError") throw new Error(`The backup GMP source timed out after ${G.TIMEOUT_MS / 1000}s.`);
      if (e && /HTTP \d+/.test(String(e.message))) throw e;
      const detail = [e && e.message, e && e.cause && (e.cause.code || e.cause.message)].filter(Boolean).join(" — ");
      throw new Error("Cannot reach the backup GMP source (" + (detail || "unknown network error") + ").");
    } finally { clearTimeout(t); }
  }
  function saveDebug(name, html) {
    if (!debugDir) return "";
    try { fs.mkdirSync(debugDir, { recursive: true }); const f = path.join(debugDir, name.replace(/[^a-z0-9._-]/gi, "_") + ".html"); fs.writeFileSync(f, html); return f; } catch (_) { return ""; }
  }

  async function download() {
    let lastErr = null, firstHtml = "";
    for (const url of G.PAGES) {
      try {
        const html = await http(url);
        firstHtml = firstHtml || html;
        const rows = parseGmpReport(html, now());
        if (rows.length >= G.MIN_ROWS_OK) return { rows, fetchedAt: now().toISOString() };
      } catch (e) { lastErr = e; }
    }
    if (firstHtml) {
      const saved = saveDebug("gmp-backup-page", firstHtml);
      throw new Error("The backup GMP page loaded but no IPO rows were recognised — its layout may have changed (see GMP_FALLBACK in main/config/market-urls.js)." + (saved ? ` Raw page saved to ${saved}.` : ""));
    }
    throw lastErr || new Error("The backup GMP source returned nothing.");
  }

  // -> { rows, fetchedAt, stale, warning }. Throws only when there is nothing at all to show.
  async function list({ force = false } = {}) {
    const t = Date.now();
    if (!force && cache && t - cache.at < G.CACHE_MS) return { rows: cache.rows, fetchedAt: cache.fetchedAt, stale: false, warning: "" };
    if (!force && fail && t - fail.at < G.FAIL_HOLD_MS) {
      if (cache) return { rows: cache.rows, fetchedAt: cache.fetchedAt, stale: true, warning: fail.message };
      throw new Error(fail.message);
    }
    if (!inflight) inflight = download().finally(() => { inflight = null; });
    try {
      const r = await inflight;
      cache = { at: Date.now(), rows: r.rows, fetchedAt: r.fetchedAt }; fail = null;
      return { rows: r.rows, fetchedAt: r.fetchedAt, stale: false, warning: "" };
    } catch (e) {
      fail = { at: Date.now(), message: e.message };
      if (cache) return { rows: cache.rows, fetchedAt: cache.fetchedAt, stale: true, warning: e.message };
      throw e;
    }
  }

  // Fill GMP into cards that have none. Never throws.
  async function fillRows(cards, { force = false } = {}) {
    const out = { filled: 0, error: "" };
    try {
      const need = (cards || []).filter(c => c && c.status !== "Listed" && !(c.gmpAmount || c.gmpPercent));
      if (!need.length) return out;
      const { rows } = await list({ force });
      for (const c of need) {
        try { if (applyToCard(c, matchRow(rows, c.name, c.openDate))) out.filled++; } catch (_) { /* skip this card */ }
      }
    } catch (e) { out.error = (e && e.message) || "backup GMP unavailable"; }
    return out;
  }

  // Fill GMP into an IPO detail record that has none. Never throws; resolves to true when it filled something.
  async function fillDetail(d, { force = false } = {}) {
    try {
      if (!d || !d.name) return false;
      if (d.gmp && ((d.gmp.observations && d.gmp.observations.length) || d.gmp.current)) return false;
      const { rows } = await list({ force });
      return applyToDetail(d, matchRow(rows, d.name, d.dates && d.dates.open), now());
    } catch (_) { return false; }
  }

  return { list, fillRows, fillDetail, _clearCache() { cache = null; fail = null; inflight = null; } };
}

module.exports = { parseGmpReport, parseName, parseGmpCell, parseDateCell, dayMonth, money, normName, matchRow, applyToCard, applyToDetail, statusFromDates, createService };
