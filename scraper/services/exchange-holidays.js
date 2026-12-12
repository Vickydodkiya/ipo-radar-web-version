// ============================================================================
// main/services/exchange-holidays.js
// Stock-exchange trading holidays: fetched from the exchange's own calendar and
// saved in the database (collection `exchange_holidays`), then used for every
// "next working day" calculation (refund / credit / listing dates of an IPO).
//
//   fetchExchangeHolidays()   network: cookie warm-up -> JSON feed -> page-text fallback
//   parseHolidayJson / parseHolidayHtml / isoFromText   pure parsers (unit-tested)
//   createHolidayService()    DB-backed store: sync(), dates(), list(), status()
//
// Holiday set used by the app = built-in list (config/market-holidays.js)
//                             ∪ synced calendar (database)
//                             ∪ the user's own `market.holidays` setting.
// A failed sync never breaks anything — the other two sources still apply.
// ============================================================================

const CFG = require("../config/market-urls");
const { defaultFetch } = require("./net-fetch");

const EX = CFG.EXCHANGE_HOLIDAYS;
const COLL = "exchange_holidays";
const META_KEY = "exchangeHolidaysSync";
const UA = CFG.TUNING.USER_AGENT;
const pad2 = (n) => String(n).padStart(2, "0");

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const monthNo = (s) => MONTHS[String(s || "").slice(0, 3).toLowerCase()] || 0;
const DAYS = /^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*$/i;

function validISO(y, m, d) {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return "";
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return "";
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

// "26-Jan-2026" | "26 January 2026" | "2026-01-26" | "26/01/2026" | "Jan 26, 2026" -> "2026-01-26" ("" when none).
function isoFromText(text) {
  const s = String(text == null ? "" : text).replace(/ /g, " ").trim();
  let m = s.match(/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/);
  if (m) return validISO(+m[1], +m[2], +m[3]);
  m = s.match(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)?[\s\-\/.]+([A-Za-z]{3,9})\.?[\s\-\/.,]+(\d{4})(?!\d)/);
  if (m && monthNo(m[2])) return validISO(+m[3], monthNo(m[2]), +m[1]);
  m = s.match(/(?<![\w\d])([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)/);
  if (m && monthNo(m[1])) return validISO(+m[3], monthNo(m[1]), +m[2]);
  m = s.match(/(?<!\d)(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})(?!\d)/);
  if (m) return validISO(+m[3], +m[2], +m[1]);                                     // day first (India)
  return "";
}

function rowOf(date, description, weekDay, session) {
  const iso = isoFromText(date);
  if (!iso) return null;
  const desc = String(description || "").replace(/\s+/g, " ").trim();
  let wd = String(weekDay || "").trim();
  if (!DAYS.test(wd)) wd = "";
  if (!wd) wd = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date(iso + "T00:00:00Z").getUTCDay()];
  return { date: iso, year: +iso.slice(0, 4), weekDay: wd.charAt(0).toUpperCase() + wd.slice(1).toLowerCase(), description: desc, session: String(session || "").replace(/\s+/g, " ").trim() };
}

function dedupe(rows) {
  const by = new Map();
  for (const r of rows) if (r && !by.has(r.date)) by.set(r.date, r);
  return [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// ---- JSON feed -----------------------------------------------------------------
// { CM: [{ tradingDate: "26-Jan-2026", weekDay: "Monday", description: "Republic Day", morning_session: "", evening_session: "" }, …], FO: […], … }
function parseHolidayJson(json, segments = EX.SEGMENTS) {
  let list = [];
  if (Array.isArray(json)) list = json;
  else if (json && typeof json === "object") {
    for (const k of segments) if (Array.isArray(json[k]) && json[k].length) { list = json[k]; break; }
    if (!list.length && Array.isArray(json.data)) list = json.data;
    if (!list.length && Array.isArray(json.holidays)) list = json.holidays;
  }
  const rows = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const date = r.tradingDate || r.holidayDate || r.date || r.Date || r.trading_date;
    const desc = r.description || r.Description || r.holiday || r.name || r.reason || "";
    const wd = r.weekDay || r.weekday || r.day || r.Day || "";
    const ses = [r.morning_session, r.evening_session].filter(Boolean).join(" / ");
    const row = rowOf(date, desc, wd, ses);
    if (row) rows.push(row);
  }
  return dedupe(rows);
}

// ---- Page text fallback ----------------------------------------------------------
const stripTags = (h) => String(h || "").replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ").replace(/<[^>]*>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

function parseHolidayHtml(html) {
  const raw = String(html || "");
  const rows = [];
  // 1) JSON embedded in the page ("tradingDate":"26-Jan-2026" … "description":"Republic Day")
  const re = /"(?:tradingDate|holidayDate)"\s*:\s*"([^"]+)"[^{}]*?"description"\s*:\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(raw))) { const r = rowOf(m[1], m[2], "", ""); if (r) rows.push(r); }
  // 2) table rows:  Sr. No | Date | Day | Description
  raw.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi, (all, inner) => {
    const cells = []; inner.replace(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi, (x, c) => { cells.push(stripTags(c)); return x; });
    const di = cells.findIndex(c => isoFromText(c));
    if (di < 0) return all;
    const wd = cells.find(c => DAYS.test(c)) || "";
    const desc = cells.filter((c, i) => i !== di && c !== wd && /[A-Za-z]{3,}/.test(c) && !isoFromText(c)).sort((a, b) => b.length - a.length)[0] || "";
    const r = rowOf(cells[di], desc, wd, ""); if (r) rows.push(r);
    return all;
  });
  // 3) plain text lines:  "26-Jan-2026 Monday Republic Day"
  if (!rows.length) {
    const text = raw.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ").replace(/<\/(?:p|div|li|tr|h\d|br)\s*>|<br\s*\/?>/gi, "\n");
    for (const line of stripTagsKeepLines(text)) {
      const iso = isoFromText(line); if (!iso) continue;
      const dm = line.match(/\d{1,2}[\s\-\/]+[A-Za-z]{3,9}[\s\-\/,.]+\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{4}/);
      const rest = line.replace(dm ? dm[0] : "", " ").replace(/\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b/gi, " ").replace(/^\W*\d+\W+/, "").replace(/\s+/g, " ").trim();
      const r = rowOf(iso, rest, "", ""); if (r) rows.push(r);
    }
  }
  return dedupe(rows);
}
function stripTagsKeepLines(t) { return t.split("\n").map(stripTags).filter(Boolean); }

// ---- Network -----------------------------------------------------------------------
async function fetchExchangeHolidays({ fetchImpl, timeoutMs = EX.TIMEOUT_MS, wait = (ms) => new Promise(r => setTimeout(r, ms)) } = {}) {
  const doFetch = fetchImpl || defaultFetch;
  const jar = new Map();                                                           // cookies, for runtimes whose fetch has no cookie jar
  const absorb = (res) => {
    try {
      const h = res && res.headers; if (!h) return;
      const list = typeof h.getSetCookie === "function" ? h.getSetCookie() : (typeof h.get === "function" && h.get("set-cookie") ? [h.get("set-cookie")] : []);
      for (const c of list) { const kv = String(c).split(";")[0]; const i = kv.indexOf("="); if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
    } catch (_) { /* cookie handling is best effort */ }
  };
  const get = async (url, headers) => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const h = { "User-Agent": UA, "Accept-Language": "en-IN,en;q=0.9", ...headers };
      if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      const res = await doFetch(url, { signal: ctl.signal, credentials: "include", headers: h });
      absorb(res);
      return res;
    } finally { clearTimeout(t); }
  };

  const problems = [];
  let pageHtml = "";
  // 1) open the public calendar page: it sets the session cookie the JSON feed insists on
  try {
    const r = await get(EX.PAGE, { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" });
    if (r && r.ok) pageHtml = await r.text(); else problems.push(`calendar page HTTP ${r && r.status}`);
  } catch (e) { problems.push("calendar page: " + (e && e.name === "AbortError" ? "timed out" : (e && e.message) || "unreachable")); }

  // 2) the JSON feed (a second try after a short pause — the first call right after the cookie is sometimes refused)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await get(EX.API, { Accept: "application/json, text/plain, */*", Referer: EX.PAGE, "X-Requested-With": "XMLHttpRequest" });
      if (r && r.ok) {
        const txt = await r.text();
        let json = null; try { json = JSON.parse(txt); } catch (_) { problems.push("calendar feed was not JSON"); }
        const rows = json ? parseHolidayJson(json) : [];
        if (rows.length) return { rows, via: "feed", problems };
        if (json) problems.push("calendar feed had no holidays");
      } else problems.push(`calendar feed HTTP ${r && r.status}`);
    } catch (e) { problems.push("calendar feed: " + (e && e.name === "AbortError" ? "timed out" : (e && e.message) || "unreachable")); }
    if (attempt === 0) await wait(800);
  }

  // 3) whatever the page itself printed
  if (pageHtml) {
    const rows = parseHolidayHtml(pageHtml);
    if (rows.length) return { rows, via: "page", problems };
  }
  const err = new Error("Could not read the exchange holiday calendar (" + [...new Set(problems)].join("; ") + "). The built-in and your saved holidays are still used.");
  err.code = "HOLIDAYS_UNAVAILABLE";
  throw err;
}

// ---- Database-backed service ---------------------------------------------------------
function createHolidayService({ db, settings, fetchImpl, now = () => new Date(), logger } = {}) {
  const log = (lvl, ...a) => { try { logger && logger[lvl] && logger[lvl](...a); } catch (_) {} };
  let inflight = null;
  let cache = null;                                                                // { at, dates }

  const userDates = () => {
    try { const v = settings && typeof settings.get === "function" ? settings.get("market.holidays") : null; return Array.isArray(v) ? v.map(String).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)) : []; }
    catch (_) { return []; }
  };
  async function rows() { try { return db ? await db.list(COLL, { limit: 1e9, sortBy: "date" }) : []; } catch (_) { return []; } }
  async function readMeta() {
    try { const r = db && await db.get("meta", META_KEY); return r && r.value ? JSON.parse(r.value) : {}; } catch (_) { return {}; }
  }
  async function writeMeta(obj) { try { if (db) await db.insert("meta", { key: META_KEY, value: JSON.stringify(obj) }); } catch (e) { log("warn", "[holidays] meta write failed", e); } }

  // Every extra holiday known to the database + the user's setting ("YYYY-MM-DD"); working-days.js adds the built-in list.
  async function dates() {
    if (cache && Date.now() - cache.at < 30000) return cache.dates;
    const all = new Set([...(await rows()).map(r => r.date), ...userDates()]);
    cache = { at: Date.now(), dates: [...all].sort() };
    return cache.dates;
  }

  async function status() {
    const r = await rows(); const meta = await readMeta();
    const years = [...new Set(r.map(x => x.year))].sort();
    const y = now().getFullYear();
    const age = meta.at ? (now().getTime() - new Date(meta.at).getTime()) / 86400000 : Infinity;
    return {
      count: r.length, years, exchange: EX.EXCHANGE,
      lastSyncAt: meta.at || "", lastOk: meta.ok !== false && !!meta.at, lastError: meta.ok === false ? (meta.error || "") : "", via: meta.via || "",
      stale: !meta.at || age > EX.STALE_DAYS || !years.some(v => v >= y)
    };
  }

  async function list({ year } = {}) {
    const r = await rows();
    return year ? r.filter(x => x.year === +year) : r;
  }

  // Fetch -> upsert by date -> drop rows the exchange no longer lists for the years it returned.
  async function sync({ force = false } = {}) {
    if (!db) throw new Error("Database not ready.");
    if (inflight) return inflight;
    inflight = (async () => {
      const before = await status();
      if (!force && !before.stale) return { skipped: true, ...before };
      if (!force) {                                                                // after a failure, don't hammer the exchange: wait an hour
        const meta = await readMeta();
        if (meta.failedAt && now().getTime() - new Date(meta.failedAt).getTime() < 3600000) return { skipped: true, ...before };
      }
      const at = now().toISOString();
      try {
        const { rows: fetched, via } = await fetchExchangeHolidays({ fetchImpl });
        const existing = new Map((await rows()).map(r => [r.date, r]));
        const years = new Set(fetched.map(r => r.year));
        const keep = new Set(fetched.map(r => r.date));
        let added = 0, changed = 0, removed = 0;
        for (const r of fetched) {
          const prev = existing.get(r.date);
          if (!prev) added++; else if (prev.description !== r.description) changed++;
          await db.insert(COLL, { holidayId: r.date, date: r.date, year: r.year, weekDay: r.weekDay, description: r.description, session: r.session, exchange: EX.EXCHANGE, segment: "CM", source: "exchange", fetchedAt: at });
        }
        for (const [date, prev] of existing) if (years.has(prev.year) && !keep.has(date) && prev.source !== "manual") { await db.remove(COLL, prev.holidayId); removed++; }
        cache = null;
        await writeMeta({ at, ok: true, via, count: fetched.length, added, changed, removed });
        log("info", "[holidays] synced", { via, count: fetched.length, added, changed, removed });
        return { skipped: false, added, changed, removed, fetched: fetched.length, ...(await status()) };
      } catch (e) {
        await writeMeta({ at: (await readMeta()).at || "", ok: false, error: String((e && e.message) || e).slice(0, 300), failedAt: at });
        log("warn", "[holidays] sync failed", e);
        throw e;
      }
    })().finally(() => { inflight = null; });
    return inflight;
  }

  // Fire-and-forget refresh used on start-up / when the live market opens. Never throws.
  function syncInBackground() { return sync({ force: false }).catch(() => null); }

  return { sync, syncInBackground, dates, list, status, _clearCache() { cache = null; } };
}

module.exports = { isoFromText, parseHolidayJson, parseHolidayHtml, fetchExchangeHolidays, createHolidayService, COLL };
