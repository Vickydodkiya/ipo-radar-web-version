require("./_env");
const test = require("node:test");
const assert = require("node:assert");
const eh = require("../scraper/services/exchange-holidays");
const wd = require("../scraper/services/working-days");

const NOW = new Date(2026, 9, 15, 10, 0);

// The JSON the exchange's calendar page loads (segment keys: CM = equities, FO = derivatives …).
const feed = (extra = []) => ({
  CM: [
    { Sr_no: 1, tradingDate: "26-Jan-2026", weekDay: "Monday", description: "Republic Day", morning_session: "", evening_session: "" },
    { Sr_no: 2, tradingDate: "20-Oct-2026", weekDay: "Tuesday", description: "Dussehra", morning_session: "", evening_session: "" },
    { Sr_no: 3, tradingDate: "08-Nov-2026", weekDay: "Sunday", description: "Diwali Laxmi Pujan", morning_session: "", evening_session: "06:00 PM to 07:15 PM" },
    { Sr_no: 4, tradingDate: "25-Dec-2026", weekDay: "Friday", description: "Christmas", morning_session: "", evening_session: "" },
    ...extra
  ],
  FO: [{ tradingDate: "01-Jan-2026", weekDay: "Thursday", description: "Other segment only" }],
  CD: []
});

const calendarPage = `<html><body><h1>Trading holidays</h1><table>
<tr><th>Sr. No.</th><th>Date</th><th>Day</th><th>Description</th></tr>
<tr><td><div>1</div></td><td><div>26-Jan-2026</div></td><td><div>Monday</div></td><td><div>Republic Day</div></td></tr>
<tr><td>2</td><td>20-Oct-2026</td><td>Tuesday</td><td>Dussehra</td></tr></table></body></html>`;

test("isoFromText: the date formats the exchange and its page use", () => {
  assert.strictEqual(eh.isoFromText("26-Jan-2026"), "2026-01-26");
  assert.strictEqual(eh.isoFromText("20 October 2026"), "2026-10-20");
  assert.strictEqual(eh.isoFromText("Dec 25, 2026"), "2026-12-25");
  assert.strictEqual(eh.isoFromText("2026-11-10"), "2026-11-10");
  assert.strictEqual(eh.isoFromText("10/11/2026"), "2026-11-10");
  assert.strictEqual(eh.isoFromText("31-Feb-2026"), "");
  assert.strictEqual(eh.isoFromText("nothing"), "");
});

test("parseHolidayJson: reads the equities segment, derives the weekday, keeps session notes", () => {
  const rows = eh.parseHolidayJson(feed());
  assert.deepStrictEqual(rows.map(r => r.date), ["2026-01-26", "2026-10-20", "2026-11-08", "2026-12-25"]);
  assert.strictEqual(rows[1].description, "Dussehra");
  assert.strictEqual(rows[2].session, "06:00 PM to 07:15 PM");
  assert.ok(rows.every(r => r.year === 2026));
  assert.ok(!rows.some(r => /Other segment/.test(r.description)), "other segments are ignored");
  assert.strictEqual(eh.parseHolidayJson({ CM: [{ tradingDate: "26-Jan-2026" }] })[0].weekDay, "Monday");   // computed when missing
  assert.deepStrictEqual(eh.parseHolidayJson(null), []);
  assert.deepStrictEqual(eh.parseHolidayJson({ CM: [{ tradingDate: "garbage" }, null, 5] }), []);
});

test("parseHolidayHtml: div-wrapped table cells, embedded JSON and plain text lines", () => {
  const t = eh.parseHolidayHtml(calendarPage);
  assert.deepStrictEqual(t.map(r => [r.date, r.description, r.weekDay]), [["2026-01-26", "Republic Day", "Monday"], ["2026-10-20", "Dussehra", "Tuesday"]]);
  const j = eh.parseHolidayHtml(`<script>window.__DATA__={"CM":[{"tradingDate":"25-Dec-2026","weekDay":"Friday","description":"Christmas"}]}</script>`);
  assert.deepStrictEqual(j.map(r => r.date), ["2026-12-25"]);
  const p = eh.parseHolidayHtml("<div>1. 26-Jan-2026 Monday Republic Day</div><div>2. 20-Oct-2026 Tuesday Dussehra</div>");
  assert.deepStrictEqual(p.map(r => [r.date, r.description]), [["2026-01-26", "Republic Day"], ["2026-10-20", "Dussehra"]]);
  assert.deepStrictEqual(eh.parseHolidayHtml(""), []);
});

// A fetch double that behaves like the real feed: refuses the JSON until the calendar page has handed out a cookie.
function fakeNet({ blockFeed = false, htmlOnly = false, status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, cookie: (opts.headers || {}).Cookie || "", referer: (opts.headers || {}).Referer || "" });
    const res = (body, st = 200, headers = {}) => ({ ok: st >= 200 && st < 300, status: st, headers: { getSetCookie: () => headers.cookies || [], get: () => null }, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
    if (/holiday-master/.test(url)) {
      if (blockFeed || htmlOnly) return res("denied", 401);
      if (!/nsit=abc/.test((opts.headers || {}).Cookie || "")) return res("denied", 401);
      return res(feed(), status);
    }
    return res(calendarPage, 200, { cookies: ["nsit=abc; Path=/; HttpOnly", "nseappid=xyz; Path=/"] });
  };
  return { fetchImpl, calls };
}

test("fetchExchangeHolidays: cookie warm-up first, then the JSON feed with the page as referer", async () => {
  const net = fakeNet();
  const r = await eh.fetchExchangeHolidays({ fetchImpl: net.fetchImpl, wait: async () => {} });
  assert.strictEqual(r.via, "feed");
  assert.strictEqual(r.rows.length, 4);
  assert.match(net.calls[0].url, /exchange-communication-holidays/);
  assert.match(net.calls[1].url, /holiday-master/);
  assert.match(net.calls[1].cookie, /nsit=abc/);
  assert.match(net.calls[1].referer, /exchange-communication-holidays/);
});

test("fetchExchangeHolidays: falls back to the page text; neutral error when nothing works", async () => {
  const page = await eh.fetchExchangeHolidays({ fetchImpl: fakeNet({ htmlOnly: true }).fetchImpl, wait: async () => {} });
  assert.strictEqual(page.via, "page");
  assert.deepStrictEqual(page.rows.map(r => r.date), ["2026-01-26", "2026-10-20"]);
  const down = async () => { throw new Error("getaddrinfo ENOTFOUND"); };
  await assert.rejects(() => eh.fetchExchangeHolidays({ fetchImpl: down, wait: async () => {} }), e => e.code === "HOLIDAYS_UNAVAILABLE" && /still used/.test(e.message));
});

// In-memory stand-in for the db façade (list/get/insert/remove with upsert-on-id, like the real adapters).
function memDb() {
  const t = { exchange_holidays: new Map(), meta: new Map() };
  const idOf = { exchange_holidays: "holidayId", meta: "key" };
  return {
    t,
    list: async (c, o = {}) => [...t[c].values()].sort((a, b) => String(a.date || "").localeCompare(String(b.date || ""))),
    get: async (c, id) => t[c].get(id) || null,
    insert: async (c, r) => { t[c].set(r[idOf[c]], { ...(t[c].get(r[idOf[c]]) || {}), ...r }); return r; },
    remove: async (c, id) => t[c].delete(id)
  };
}

test("holiday service: sync saves to the DB, re-sync updates in place, vanished rows are removed", async () => {
  const db = memDb();
  const settings = { get: () => ["2026-11-12"] };
  let payload = feed();
  const fetchImpl = async (url) => ({ ok: true, status: 200, headers: { getSetCookie: () => ["nsit=abc"] }, text: async () => (/holiday-master/.test(url) ? JSON.stringify(payload) : calendarPage) });
  const svc = eh.createHolidayService({ db, settings, fetchImpl, now: () => NOW });

  assert.strictEqual((await svc.status()).stale, true);
  const r1 = await svc.sync();
  assert.deepStrictEqual([r1.skipped, r1.added, r1.removed, r1.count], [false, 4, 0, 4]);
  assert.strictEqual(db.t.exchange_holidays.get("2026-10-20").description, "Dussehra");
  assert.strictEqual(db.t.exchange_holidays.get("2026-10-20").exchange, "NSE");
  assert.deepStrictEqual(await svc.dates(), ["2026-01-26", "2026-10-20", "2026-11-08", "2026-11-12", "2026-12-25"]);   // DB + user's own setting
  assert.deepStrictEqual((await svc.status()).years, [2026]);

  assert.strictEqual((await svc.sync()).skipped, true, "fresh calendar: no network");
  payload = feed([{ tradingDate: "14-Dec-2026", weekDay: "Monday", description: "New holiday" }]);
  payload.CM = payload.CM.filter(r => r.tradingDate !== "25-Dec-2026");                  // exchange dropped one
  const r2 = await svc.sync({ force: true });
  assert.deepStrictEqual([r2.added, r2.removed], [1, 1]);
  assert.ok(db.t.exchange_holidays.has("2026-12-14") && !db.t.exchange_holidays.has("2026-12-25"));
  const st = await svc.status();
  assert.strictEqual(st.stale, false); assert.strictEqual(st.lastOk, true); assert.ok(st.lastSyncAt);
  assert.strictEqual((await svc.list({ year: 2026 })).length, 4);
});

test("holiday service: a failed sync keeps the saved calendar, reports a neutral error and backs off", async () => {
  const db = memDb();
  let n = 0;
  const bad = async () => { n++; return { ok: false, status: 403, headers: { getSetCookie: () => [] }, text: async () => "no" }; };
  const svc = eh.createHolidayService({ db, settings: { get: () => [] }, fetchImpl: bad, now: () => NOW });
  await db.insert("exchange_holidays", { holidayId: "2026-10-20", date: "2026-10-20", year: 2026, source: "exchange" });
  await assert.rejects(() => svc.sync({ force: true }), /exchange holiday calendar/);
  const st = await svc.status();
  assert.match(st.lastError, /exchange holiday calendar/); assert.strictEqual(st.lastOk, false);
  assert.ok(db.t.exchange_holidays.has("2026-10-20"), "saved rows survive a failed sync");
  const calls = n;
  assert.strictEqual((await svc.sync()).skipped, true, "backs off for an hour after a failure");
  assert.strictEqual(n, calls);
  assert.strictEqual(await svc.syncInBackground().then(() => "ok"), "ok", "background sync never throws");
});

test("synced holidays drive the working-day maths", async () => {
  const db = memDb();
  const fetchImpl = async (url) => ({ ok: true, status: 200, headers: { getSetCookie: () => ["nsit=abc"] }, text: async () => (/holiday-master/.test(url) ? JSON.stringify(feed([{ tradingDate: "19-Oct-2026", weekDay: "Monday", description: "Special closure" }])) : "") });
  const svc = eh.createHolidayService({ db, settings: { get: () => [] }, fetchImpl, now: () => NOW });
  await svc.sync({ force: true });
  const extra = await svc.dates();
  assert.strictEqual(wd.nextWorkingDay("2026-10-16"), "2026-10-19");                      // built-in list only
  assert.strictEqual(wd.nextWorkingDay("2026-10-16", extra), "2026-10-21");               // 19th (synced) and 20th (built-in) skipped
});
