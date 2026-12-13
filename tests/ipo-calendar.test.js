require("./_env");
// IPO event calendar (main/services/ipo-calendar.js): page parser, fallback built from the Live market list, cached service.
const test = require("node:test");
const assert = require("node:assert");
const c = require("../scraper/services/ipo-calendar");

const NOW = new Date(2026, 11, 8, 10, 0);                       // 8 Dec 2026, 10:00 local

// ---- page builders: the same page in two markups (entry as spans / entry as nested divs) --------------------------------
const entry = (slug, name, badge, status, shape = 1) => shape === 1
  ? `<a href="https://www.sampleipo.test/ipo/${slug}"><span>${name}</span><span>${badge}</span><span>${status}</span></a>`
  : `<a class="ev" href="/ipo/${slug}"><div><div>${name}</div><div class="b">${badge}</div></div><div>${status}</div></a>`;
const day = (hdr, body, extra = "") => `<section><div class="h"><h3><span>${hdr}</span>${extra}</h3><span>3 events</span><button>Add Reminder</button></div>${body}</section>`;
const page = (shape = 1) => `<html><body><nav><a href="/ipo/current-ipo">Current</a><a href="/sme-ipo/current-ipo">SME</a></nav>
  <h1>IPO Calendar 2026</h1><div class="tabs"><button>All<b>76</b></button><button>Mainboard<b>49</b></button><button>SME<b>27</b></button></div><p>Loading events...</p>
  ${day("Tue, 8 Dec 2026", entry("milestone-gears-ipo", "Milestone Gears", "MAINBOARD", "OPEN", shape) + entry("mother-agri-food-ipo", "Mother Agri Food", "BSE SME", "OPEN", shape) + entry("a-j-packaging-ipo", "A J Packaging", "NSE SME", "LISTED", shape), `<span class="t">Today</span>`)}
  ${day("Wed, 9 Dec 2026", entry("integris-medtech-ipo", "Integris Medtech", "MAINBOARD", "CLOSING", shape) + entry("encube-ethicals-ipo", "Encube Ethicals", "MAINBOARD", "ALLOTMENT", shape) + entry("tmc-transformers-india-ipo", "Tmc Transformers (India)", "MAINBOARD", "LISTING", shape))}
  <section><h3>Fri, 25 Dec 2026</h3><div>Market Holiday</div><div>Christmas</div></section>
  <footer><a href="/ipo/oyo-ipo">Oravel Stays (OYO IPO)</a><a href="/sme-ipo/current-ipo">Current SME IPO</a><a href="/ipo/current-ipo">Current IPO</a></footer></body></html>`;
const summary = (events) => events.map(e => `${e.date} ${e.kind} ${e.name || e.label} ${e.board}${e.exchange ? " " + e.exchange : ""}`);
const EXPECT = [
  "2026-12-08 open Milestone Gears Mainboard", "2026-12-08 open Mother Agri Food SME BSE SME", "2026-12-08 listed A J Packaging SME NSE SME",
  "2026-12-09 closing Integris Medtech Mainboard", "2026-12-09 allotment Encube Ethicals Mainboard", "2026-12-09 listing Tmc Transformers (India) Mainboard",
  "2026-12-25 holiday Christmas "
];

test("parseCalendar reads days, events, status words, boards, exchanges and holidays — in either markup", () => {
  for (const shape of [1, 2]) {
    const r = c.parseCalendar(page(shape));
    assert.deepStrictEqual(summary(r.events), EXPECT, "markup " + shape);
    assert.strictEqual(r.days, 3);
    const e = r.events[0];
    assert.strictEqual(e.slug, "milestone-gears-ipo"); assert.strictEqual(e.marketId, "milestone-gears-ipo"); assert.strictEqual(e.estimated, false);
  }
});

test("parseCalendar: footer / menu links, the filter tabs and 'Add Reminder' never become events; the same entry seen twice counts once", () => {
  const r = c.parseCalendar(page());
  assert.ok(!r.events.some(e => /oyo|current/i.test(e.slug + e.name)));
  // React-style streaming: the content sits both in a <template> and in a hidden block
  const body = page();
  const twice = `<html><body><template id="B:0">${body}</template><div hidden id="S:0">${body}</div><script>self.__next_f.push([1,"x"])</script></body></html>`;
  assert.deepStrictEqual(summary(c.parseCalendar(twice).events), EXPECT);
});

test("parseCalendar: dates in other spellings, weekday-less headings, a holiday on the heading line, unknown status words", () => {
  const html = `<div><h4>25th December 2026 Market Holiday</h4><p>Christmas Day</p>
    <h4>Mon 28 Dec, 2026</h4>${entry("x-ipo", "X Co", "main board", "OPENS")}${entry("y-ipo", "Y Co", "NSE SME", "REFUND")}${entry("z-ipo", "Z Co", "MAINBOARD", "OPEN")}
    <h4>31 Feb 2026</h4>${entry("bad-ipo", "Bad Date", "MAINBOARD", "OPEN")}</div>`;
  const r = c.parseCalendar(html);
  const byKey = Object.fromEntries(r.events.map(e => [e.date + e.kind + (e.slug || ""), e]));
  assert.strictEqual(byKey["2026-12-25holiday"].label, "Christmas Day");
  assert.strictEqual(byKey["2026-12-28openx-ipo"].board, "Mainboard");               // "OPENS" and "main board" are understood
  assert.strictEqual(byKey["2026-12-28otheray-ipo"], undefined);
  const other = r.events.find(e => e.slug === "y-ipo");
  assert.deepStrictEqual([other.kind, other.label, other.board, other.exchange], ["other", "refund", "SME", "NSE SME"]);   // unknown words are kept, not lost
  assert.ok(byKey["2026-12-28openz-ipo"]);
  // 31 Feb is not a date -> its entry has no valid day above it and is attached to nothing new (still on 28 Dec) but is not dated 31 Feb
  assert.ok(!r.events.some(e => e.date === "2026-02-31"));
});

test("parseCalendar never throws and returns nothing for pages it cannot read", () => {
  for (const bad of ["", null, undefined, "<html></html>", "just text", "<a href='/ipo/x-ipo'>X MAINBOARD OPEN</a>", "{\"a\":1}", "<<<>>><a href=>"]) {
    const r = c.parseCalendar(bad);
    assert.deepStrictEqual(r.events, [], String(bad));
  }
  // an entry with no date heading above it has no date -> dropped
  assert.strictEqual(c.parseCalendar(`<a href="/ipo/x-ipo"><span>X Co</span><span>MAINBOARD</span><span>OPEN</span></a>`).events.length, 0);
});

test("parseEntry: a company whose name contains SME / Mainboard keeps its name; the badge is the one before the status word", () => {
  const a = c.parseEntry("sme-solutions-ipo", "SME Solutions MAINBOARD OPEN");
  assert.deepStrictEqual([a.name, a.board, a.kind], ["SME Solutions", "Mainboard", "open"]);
  const b = c.parseEntry("x-ipo", "Foo SME Ltd NSE SME CLOSING");
  assert.deepStrictEqual([b.name, b.board, b.exchange, b.kind], ["Foo SME Ltd", "SME", "NSE SME", "closing"]);
  assert.strictEqual(c.parseEntry("x-ipo", "View all IPOs"), null);
  assert.strictEqual(c.parseEntry("x-ipo", ""), null);
});

test("deriveEvents builds the same calendar from Live market rows: open / close dates, estimated allotment & listing, holidays, window", () => {
  const rows = [
    { slug: "oyo-ipo", marketId: "oyo-ipo", name: "Oravel Stays (OYO IPO)", board: "Mainboard", exchange: "BSE, NSE", status: "Open", openDate: "2026-12-08", closeDate: "2026-12-10", allotmentDate: "2026-12-11", listingDate: "2026-12-15", datesEstimated: true },
    { slug: "tiny-ipo", marketId: "tiny-ipo", name: "Tiny Co", board: "SME", exchange: "NSE SME", status: "Listed", openDate: "2026-12-01", closeDate: "2026-12-03", allotmentDate: "2026-12-04", listingDate: "2026-12-08" },
    { slug: "far-ipo", marketId: "far-ipo", name: "Far Co", board: "Mainboard", status: "Upcoming", openDate: "2027-03-01", closeDate: "2027-03-03" },   // outside the window
    { name: "" }, null
  ];
  const ev = c.deriveEvents(rows, [{ date: "2026-12-25", description: "Christmas" }, { date: "2027-06-01", description: "Far holiday" }], NOW);
  assert.deepStrictEqual(summary(ev), [
    "2026-12-08 open Oravel Stays (OYO IPO) Mainboard", "2026-12-08 listed Tiny Co SME NSE SME",
    "2026-12-10 closing Oravel Stays (OYO IPO) Mainboard", "2026-12-11 allotment Oravel Stays (OYO IPO) Mainboard", "2026-12-15 listing Oravel Stays (OYO IPO) Mainboard",
    "2026-12-25 holiday Christmas "
  ]);
  const al = ev.find(e => e.kind === "allotment"); assert.strictEqual(al.estimated, true);
  assert.strictEqual(ev.find(e => e.kind === "open").estimated, false);
  // the 1 Dec / 3 Dec / 4 Dec events are older than the window (today − 2 days) and are left out
  assert.ok(!ev.some(e => e.date < "2026-12-06"));
});

// ---- service ---------------------------------------------------------------------------------------------------------------
const resp = (html, ok = true, status = 200) => ({ ok, status, text: async () => html });
const mkSvc = (over = {}) => {
  const calls = [];
  const svc = c.createService({
    now: () => NOW,
    fetchImpl: over.fetchImpl || (async (url) => { calls.push(url); return resp(page()); }),
    db: over.db, liveRows: over.liveRows, holidayRows: over.holidayRows, debugDir: over.debugDir
  });
  return { svc, calls };
};

test("service: downloads once, serves the cache, Refresh bypasses it, and marks IPOs already in My IPOs", async () => {
  const calls = [];
  const db = { list: async () => [{ ipoId: "i1", name: "Integris Medtech", marketId: "integris-medtech-ipo" }, { ipoId: "i2", name: "Mother Agri Food" }] };
  const { svc } = mkSvc({ db, fetchImpl: async (u) => { calls.push(u); return resp(page()); } });
  const a = await svc.list();
  assert.strictEqual(a.source, "calendar"); assert.strictEqual(a.stale, false); assert.strictEqual(a.warning, "");
  assert.strictEqual(a.events.length, 7);
  assert.strictEqual(a.events.find(e => e.slug === "integris-medtech-ipo").existingIpoId, "i1");
  assert.strictEqual(a.events.find(e => e.slug === "mother-agri-food-ipo").existingIpoId, "i2");      // matched by name
  assert.strictEqual(a.events.find(e => e.slug === "milestone-gears-ipo").existingIpoId, null);
  assert.strictEqual(a.events.find(e => e.kind === "holiday").existingIpoId, null);
  await svc.list(); assert.strictEqual(calls.length, 1, "second call is cached");
  await svc.list({ force: true }); assert.strictEqual(calls.length, 2, "force re-downloads");
  assert.ok(/ipo-event-calendar$/.test(calls[0]));
});

test("service: a page with no recognisable events falls back to the Live market list, with a plain-words notice and a saved raw page", async () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cal-dbg-"));
  try {
    const { svc } = mkSvc({
      debugDir: dir,
      fetchImpl: async () => resp("<html><body><h1>IPO Calendar</h1><p>Loading events...</p></body></html>"),
      liveRows: async () => [{ slug: "oyo-ipo", marketId: "oyo-ipo", name: "Oravel Stays (OYO IPO)", board: "Mainboard", status: "Open", openDate: "2026-12-08", closeDate: "2026-12-10" }],
      holidayRows: async () => [{ date: "2026-12-25", description: "Christmas" }]
    });
    const r = await svc.list();
    assert.strictEqual(r.source, "live");
    assert.ok(/no events were recognised/.test(r.warning) && /Live market/.test(r.warning) && /estimates/.test(r.warning), r.warning);
    assert.deepStrictEqual(r.events.map(e => e.kind), ["open", "closing", "holiday"]);
    assert.ok(fs.existsSync(path.join(dir, "ipo-calendar-page.html")), "raw page saved for diagnosis");
    assert.ok(!/sample[\s-]?ipo/i.test(r.warning), "no site name in user-facing text");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("service: when the page is unreachable the Live market list is used; with nothing at all it throws a neutral message", async () => {
  const down = async () => { throw new Error("getaddrinfo ENOTFOUND www.sampleipo.test"); };
  const a = mkSvc({ fetchImpl: down, liveRows: async () => [{ slug: "oyo-ipo", name: "Oyo", board: "Mainboard", openDate: "2026-12-08", closeDate: "2026-12-10" }] });
  const r = await a.svc.list();
  assert.strictEqual(r.source, "live"); assert.ok(/Cannot reach the IPO calendar source/.test(r.warning));
  const b = mkSvc({ fetchImpl: down });
  await assert.rejects(() => b.svc.list(), (e) => /Cannot reach the IPO calendar source/.test(e.message) && !/sample[\s-]?ipo/i.test(e.message));
  const http500 = mkSvc({ fetchImpl: async () => resp("x", false, 503) });
  await assert.rejects(() => http500.svc.list(), /HTTP 503/);
  const empty = mkSvc({ fetchImpl: async () => resp("<html></html>") });
  await assert.rejects(() => empty.svc.list(), /no events were recognised/);
});

test("service: a failed refresh serves the last good calendar as stale, and a failure is not retried at once", async () => {
  let n = 0, fail = false;
  const { svc } = mkSvc({ fetchImpl: async () => { n++; if (fail) throw new Error("boom"); return resp(page()); } });
  const ok = await svc.list(); assert.strictEqual(ok.stale, false);
  fail = true;
  const st = await svc.list({ force: true });
  assert.strictEqual(st.stale, true); assert.ok(/Cannot reach the IPO calendar source/.test(st.warning)); assert.strictEqual(st.events.length, 7);
  const before = n;
  const again = await svc.list(); assert.strictEqual(n, before, "hold-off after a failure: no new request");
  assert.strictEqual(again.stale, true);
});

test("service: a failing database or holiday list never breaks the calendar", async () => {
  const { svc } = mkSvc({ db: { list: async () => { throw new Error("db down"); } }, fetchImpl: async () => resp("<html></html>"), liveRows: async () => [{ slug: "a-ipo", name: "A Co", board: "SME", exchange: "BSE SME", openDate: "2026-12-08", closeDate: "2026-12-10" }], holidayRows: async () => { throw new Error("no holidays"); } });
  const r = await svc.list();
  assert.strictEqual(r.events.length, 2); assert.ok(r.events.every(e => e.existingIpoId === null));
  assert.strictEqual(r.events[0].exchange, "BSE SME");
});

test("service: concurrent calls share one download", async () => {
  let n = 0;
  const { svc } = mkSvc({ fetchImpl: async () => { n++; await new Promise(r => setTimeout(r, 20)); return resp(page()); } });
  await Promise.all([svc.list(), svc.list(), svc.list({ force: true })]);
  assert.strictEqual(n, 1);
});
