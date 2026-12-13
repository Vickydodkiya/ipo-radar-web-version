require("./_env");
const test = require("node:test");
const assert = require("node:assert");
const g = require("../scraper/services/gmp-fallback");
const m = require("../scraper/services/market-data");
const fx = require("./market-fixtures");

// Local "now": 14 Oct 2026, 01:30 (same as the market-data tests).
const NOW = new Date(2026, 9, 14, 1, 30);

// A page shaped like the backup source's table: header row, badge glued to the name, arrows in the GMP cell,
// "<date> GMP: <n>" history text inside date cells, emoji ratings.
const row = (cells) => `<tr>${cells.map(c => `<td>${c}</td>`).join("")}</tr>`;
const HEAD = ["Name ↑↓", "GMP ↑↓", "Rating", "Sub", "Price (₹)", "IPO Size", "Lot", "Open", "Close", "BoA Dt", "Listing", "Updated-On", "Anchor"];
const reportPage = (extra = "") => `<!doctype html><html><body><h1>IPO GMP Live</h1><div>Loading...</div><table>
  <thead><tr>${HEAD.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>
  ${row(['<a href="/gmp/vaibhav-vyapaar-ipo/1/">Vaibhav Vyapaar Ltd. <span>IPO</span><span>O</span></a> <small>SME</small>', "₹12 (22.22%) <br>5 ↓ / 12 ↑", "🔥🔥🔥", "0.19x", "54", "₹42.10 Cr", "2000", "13-Oct GMP: 10", "15-Oct", "16-Oct", "20-Oct", "14-Oct 00:37", "✅"])}
  ${row(["HD Fire Protect Ltd IPOO", "₹90 (33.21%) 80 ↓ / 90 ↑", "🔥🔥🔥🔥", "4.70x", "271", "₹712.31 Cr", "55", "13-Oct GMP: 85", "15-Oct GMP: 90", "16-Oct", "21-Oct", "14-Oct 00:37", "✅"])}
  ${row(["Zeta Foods IPOU", "₹-5 (-2.00%) -5 ↓ / 3 ↑", "🔥", "-", "250", "₹100 Cr", "60", "20-Oct", "22-Oct", "23-Oct", "27-Oct", "14-Oct 00:37", ""])}
  ${row(["Quiet Co IPOU", "-", "", "-", "100", "₹10 Cr", "100", "21-Oct", "23-Oct", "26-Oct", "28-Oct", "14-Oct 00:37", ""])}
  ${row(["Twin Co IPOU", "₹7 (7.00%) 7 ↓ / 7 ↑", "🔥", "-", "100", "₹10 Cr", "100", "21-Oct", "23-Oct", "26-Oct", "28-Oct", "14-Oct 00:37", ""])}
  ${row(["Twin Co IPOU", "₹9 (9.00%) 9 ↓ / 9 ↑", "🔥", "-", "100", "₹10 Cr", "100", "2-Nov", "4-Nov", "5-Nov", "9-Nov", "14-Oct 00:37", ""])}
  ${row(["Old Listed Co IPOL", "₹30 (15.00%) 30 ↓ / 30 ↑", "🔥🔥", "20x", "200", "₹50 Cr", "75", "1-Oct", "5-Oct", "6-Oct", "9-Oct GMP: 28", "9-Oct 09:37", "✅"])}
  ${extra}
  </tbody></table><footer>25 records</footer></body></html>`;

const find = (rows, n) => rows.find(r => r.name === n);

test("report page: header-driven columns, badges, SME, negatives, history, derived figures", () => {
  const rows = g.parseGmpReport(reportPage(), NOW);
  const v = find(rows, "Vaibhav Vyapaar Ltd");
  assert.ok(v, "name keeps the company, loses IPO + badge");
  assert.strictEqual(v.isSme, true); assert.strictEqual(v.board, "SME"); assert.strictEqual(v.status, "Open");
  assert.deepStrictEqual([v.gmp, v.gmpPercent, v.gmpLow, v.gmpHigh], [12, 22.22, 5, 12]);
  assert.deepStrictEqual([v.price, v.lotSize, v.issueSizeCr, v.rating, v.subscription], [54, 2000, 42.1, 3, 0.19]);
  assert.deepStrictEqual([v.openDate, v.closeDate, v.allotmentDate, v.listingDate], ["2026-10-13", "2026-10-15", "2026-10-16", "2026-10-20"]);
  assert.deepStrictEqual([v.updatedDate, v.updatedTime, v.anchor], ["2026-10-14", "00:37", true]);
  assert.deepStrictEqual(v.history, [{ date: "2026-10-13", gmp: 10 }]);
  assert.strictEqual(v.estListing, 66); assert.strictEqual(v.perLot, 24000);

  const z = find(rows, "Zeta Foods");
  assert.deepStrictEqual([z.gmp, z.gmpPercent, z.gmpLow, z.gmpHigh, z.status, z.perLot], [-5, -2, -5, 3, "Upcoming", -300]);
  const q = find(rows, "Quiet Co");
  assert.strictEqual(q.gmp, null); assert.strictEqual(q.estListing, 0);
  assert.strictEqual(find(rows, "Old Listed Co").status, "Listed");
  assert.strictEqual(rows.filter(r => r.name === "Twin Co").length, 2, "same name, different open dates are kept apart");
});

test("report page: no header row falls back to the observed column order; junk never throws", () => {
  const html = `<table>${row(["Alpha Ltd IPOO", "₹20 (10.00%) 10 ↓ / 20 ↑", "🔥🔥", "1.5x", "200", "₹80 Cr", "70", "13-Oct", "15-Oct", "16-Oct", "20-Oct", "14-Oct 00:37", "✅"])}</table>`;
  const r = g.parseGmpReport(html, NOW);
  assert.strictEqual(r.length, 1); assert.strictEqual(r[0].gmp, 20); assert.strictEqual(r[0].lotSize, 70);
  for (const bad of ["", null, undefined, "<html></html>", "<table><tr><td>x</td></tr></table>", "\u0000\u0001garbage", "{\"json\":true}"]) {
    assert.deepStrictEqual(g.parseGmpReport(bad, NOW), []);
  }
});

test("small parsers: names, GMP cells, year-less dates", () => {
  assert.deepStrictEqual(g.parseName("Mehta Hitech IPOU"), { name: "Mehta Hitech", badge: "U", isSme: false });
  assert.deepStrictEqual(g.parseName("Crystal Crop Protection IPO"), { name: "Crystal Crop Protection", badge: "", isSme: false });
  assert.deepStrictEqual(g.parseName("Foo Bar SME IPO CT"), { name: "Foo Bar", badge: "CT", isSme: true });
  assert.deepStrictEqual(g.parseGmpCell("₹203 (30.90%) 166 ↓ / 203 ↑"), { gmp: 203, percent: 30.9, low: 166, high: 203 });
  assert.deepStrictEqual(g.parseGmpCell("−₹4 (−1.5%)"), { gmp: -4, percent: -1.5, low: null, high: null });
  assert.strictEqual(g.parseGmpCell("-").gmp, null);
  assert.strictEqual(g.parseGmpCell("₹1,250 (400%)").gmp, 1250);
  assert.strictEqual(g.dayMonth("5-Jan", new Date(2026, 11, 20)), "2027-01-05");   // December page, January date
  assert.strictEqual(g.dayMonth("28-Dec", new Date(2027, 0, 3)), "2026-12-28");    // January page, December date
  assert.strictEqual(g.dayMonth("8-Dec 2026", NOW), "2026-12-08");
  assert.strictEqual(g.dayMonth("no date", NOW), "");
});

test("matching: exact, loose-with-date, and never a guess between two", () => {
  const rows = g.parseGmpReport(reportPage(), NOW);
  assert.strictEqual(g.matchRow(rows, "HD Fire Protect", "2026-10-13").gmp, 90);
  assert.strictEqual(g.matchRow(rows, "Vaibhav Vyapaar", "2026-10-13").gmp, 12);        // "Ltd." and SME words ignored
  assert.strictEqual(g.matchRow(rows, "HD Fire Protect Industries", "2026-10-13").gmp, 90);   // loose prefix + same day/month
  assert.strictEqual(g.matchRow(rows, "HD Fire Protect Industries", "2026-11-30"), null);       // loose match needs the date to agree
  assert.strictEqual(g.matchRow(rows, "Twin Co", "2026-11-02").gmp, 9);                          // date picks the right twin
  assert.strictEqual(g.matchRow(rows, "Twin Co", ""), null);                                     // ambiguous -> skipped
  assert.strictEqual(g.matchRow(rows, "Unknown Company", "2026-10-13"), null);
  assert.strictEqual(g.matchRow([], "x"), null); assert.strictEqual(g.matchRow(null, "x"), null);
});

test("applyToCard / applyToDetail: fill only what is empty, never overwrite the primary feed", () => {
  const fb = { gmp: 12, gmpPercent: 22.22, gmpLow: 5, gmpHigh: 12, price: 54, lotSize: 2000, updatedDate: "2026-10-14", updatedTime: "00:37", history: [{ date: "2026-10-13", gmp: 10 }] };
  const empty = { name: "V", status: "Open", price: 54, lotSize: 2000, gmpAmount: 0, gmpPercent: 0, estListing: 54, expectedProfit: 0 };
  assert.strictEqual(g.applyToCard(empty, fb), true);
  assert.deepStrictEqual([empty.gmpAmount, empty.gmpPercent, empty.estListing, empty.expectedProfit, empty.gmpSource], [12, 22.22, 66, 24000, "backup"]);
  const has = { price: 271, lotSize: 55, gmpAmount: 88, gmpPercent: 32 };
  assert.strictEqual(g.applyToCard(has, { ...fb, gmp: 90 }), false); assert.strictEqual(has.gmpAmount, 88);
  assert.strictEqual(g.applyToCard({ price: 1, gmpAmount: 0, gmpPercent: 0 }, { gmp: 0, gmpPercent: 0 }), false, "a zero premium changes nothing");
  assert.strictEqual(g.applyToCard(null, fb), false); assert.strictEqual(g.applyToCard({}, null), false); assert.strictEqual(g.applyToCard({}, { gmp: NaN }), false);

  const d = { name: "V", priceHigh: 54, dates: { open: "2026-10-13" }, gmp: { observations: [], current: 0 } };
  assert.strictEqual(g.applyToDetail(d, fb, NOW), true);
  assert.strictEqual(d.gmp.current, 12); assert.strictEqual(d.gmp.source, "backup"); assert.strictEqual(d.gmp.indicative, 66);
  assert.deepStrictEqual([d.gmp.min, d.gmp.max], [5, 12]);
  assert.deepStrictEqual(d.gmp.observations.map(o => [o.date, o.gmp]), [["2026-10-13", 10], ["2026-10-14", 12]]);
  assert.strictEqual(d.gmp.observations[1].change, 2);
  assert.strictEqual(d.gmpDaily.length, 2); assert.strictEqual(d.gmpSource, "backup");
  const kept = { priceHigh: 271, gmp: { observations: [], current: 88 } };
  assert.strictEqual(g.applyToDetail(kept, fb, NOW), false); assert.strictEqual(kept.gmp.current, 88);
});

const okPage = (html) => async () => ({ ok: true, status: 200, text: async () => html });

test("service: fills missing GMP only, caches, and holds off after a failure", async () => {
  let hits = 0;
  const svc = g.createService({ fetchImpl: async (u) => { hits++; return { ok: true, text: async () => reportPage() }; }, now: () => NOW });
  const cards = [
    { name: "Vaibhav Vyapaar", status: "Open", openDate: "2026-10-13", price: 54, lotSize: 2000, gmpAmount: 0, gmpPercent: 0 },
    { name: "HD Fire Protect", status: "Open", openDate: "2026-10-13", price: 271, lotSize: 55, gmpAmount: 88, gmpPercent: 32 },
    { name: "Old Listed Co", status: "Listed", openDate: "2026-10-01", gmpAmount: 0, gmpPercent: 0 },
    { name: "Nobody Inc", status: "Upcoming", openDate: "2026-10-13", gmpAmount: 0, gmpPercent: 0 }
  ];
  const r = await svc.fillRows(cards);
  assert.deepStrictEqual([r.filled, r.error], [1, ""]);
  assert.strictEqual(cards[0].gmpAmount, 12); assert.strictEqual(cards[0].gmpSource, "backup");
  assert.strictEqual(cards[1].gmpAmount, 88, "primary GMP untouched"); assert.strictEqual(cards[1].gmpSource, undefined);
  assert.strictEqual(cards[2].gmpAmount, 0, "listed IPOs are not filled"); assert.strictEqual(cards[3].gmpAmount, 0);
  await svc.fillRows(cards); await svc.list();
  assert.strictEqual(hits, 1, "one download serves every call within the cache window");

  // nothing to fill -> no network at all
  let net = 0;
  const idle = g.createService({ fetchImpl: async () => { net++; return { ok: true, text: async () => "" }; }, now: () => NOW });
  assert.deepStrictEqual(await idle.fillRows([{ name: "A", status: "Open", gmpAmount: 5, gmpPercent: 2 }]), { filled: 0, error: "" });
  assert.strictEqual(net, 0);
});

test("service: every failure mode is swallowed by fill*, surfaced only by list()", async () => {
  const modes = {
    http403: async () => ({ ok: false, status: 403 }),
    network: async () => { throw new Error("getaddrinfo ENOTFOUND"); },
    abort:   async () => { const e = new Error("aborted"); e.name = "AbortError"; throw e; },
    empty:   okPage("<html><body>Please enable JavaScript</body></html>"),
    nullRes: async () => null,
    badText: async () => ({ ok: true, text: async () => { throw new Error("stream reset"); } })
  };
  for (const [name, fetchImpl] of Object.entries(modes)) {
    const svc = g.createService({ fetchImpl, now: () => NOW });
    const card = { name: "Vaibhav Vyapaar", status: "Open", openDate: "2026-10-13", gmpAmount: 0, gmpPercent: 0 };
    const res = await svc.fillRows([card]);
    assert.strictEqual(res.filled, 0, name); assert.ok(res.error, name + " reports an error string");
    assert.strictEqual(card.gmpAmount, 0, name);
    const d = { name: "Vaibhav Vyapaar", dates: { open: "2026-10-13" }, gmp: {} };
    assert.strictEqual(await svc.fillDetail(d), false, name);
    await assert.rejects(() => svc.list({ force: true }), Error, name);
  }
  // fill* tolerate garbage input
  const svc = g.createService({ fetchImpl: modes.network, now: () => NOW });
  for (const x of [null, undefined, [], [null], [{}], "x"]) assert.doesNotThrow(() => svc.fillRows(x));
  assert.strictEqual(await svc.fillDetail(null), false);
});

test("service: a failed refresh serves the last good table as stale; failures are not hammered", async () => {
  let n = 0, down = false;
  const svc = g.createService({ fetchImpl: async () => { n++; if (down) throw new Error("offline"); return { ok: true, text: async () => reportPage() }; }, now: () => NOW });
  const first = await svc.list();
  assert.ok(first.rows.length >= 6 && !first.stale);
  down = true;
  const again = await svc.list({ force: true });
  assert.strictEqual(again.stale, true); assert.match(again.warning, /offline|Cannot reach/); assert.strictEqual(again.rows.length, first.rows.length);
  const calls = n; await svc.list(); await svc.list();
  assert.strictEqual(n, calls, "within the hold-off window the site is not retried");

  const fresh = g.createService({ fetchImpl: async () => { n++; throw new Error("offline"); }, now: () => NOW });
  await assert.rejects(() => fresh.list(), /offline|Cannot reach/);
  const c2 = n; await assert.rejects(() => fresh.list(), /offline|Cannot reach/); assert.strictEqual(n, c2, "second call served from the failure hold, not the network");
  await assert.rejects(() => fresh.list({ force: true }));
  assert.strictEqual(n, c2 + 1, "Refresh bypasses the hold");
});

// ---------------------------------------------------------------------------
// Integration with the primary feed
// ---------------------------------------------------------------------------
const homeNetwork = (extra = {}) => async (url) => {
  const ok = (t) => ({ ok: true, text: async () => t });
  for (const [re, page] of Object.entries(extra)) if (new RegExp(re).test(url)) return typeof page === "function" ? page() : ok(page);
  return ok(fx.homePage());
};
const db = { list: async () => [], get: async () => null };

test("live list: a card with no GMP gets the backup GMP; others are untouched; cached rows keep it", async () => {
  const backup = g.createService({ fetchImpl: okPage(reportPage()), now: () => NOW });
  const svc = m.createService({ db, settings: { get: () => [] }, fetchImpl: homeNetwork(), now: () => NOW, gmpFallback: backup });
  const res = await svc.list();
  const v = res.rows.find(r => r.slug === "vaibhav-vyapaar-ipo"), hd = res.rows.find(r => r.slug === "hd-fire-protect-ipo");
  assert.deepStrictEqual([v.gmpAmount, v.gmpPercent, v.gmpSource, v.estListing, v.expectedProfit], [12, 22.22, "backup", 66, 24000]);
  assert.deepStrictEqual([hd.gmpAmount, hd.gmpPercent, hd.gmpSource], [88, 32, undefined]);
  assert.strictEqual(res.rows.length, 5);
  assert.strictEqual((await svc.list()).rows.find(r => r.slug === "vaibhav-vyapaar-ipo").gmpAmount, 12);
});

test("live list: result is identical with no fallback, a dead fallback, or a fallback that blows up", async () => {
  const plain = await m.createService({ db, settings: { get: () => [] }, fetchImpl: homeNetwork(), now: () => NOW }).list();
  const strip = (r) => r.rows.map(x => ({ ...x }));
  const dead = g.createService({ fetchImpl: async () => { throw new Error("offline"); }, now: () => NOW });
  const hostile = { fillRows: async () => { throw new Error("boom"); }, fillDetail: () => { throw new Error("boom"); } };
  const notFn = { fillRows: 5 };
  for (const gmpFallback of [dead, hostile, notFn, null, undefined]) {
    const r = await m.createService({ db, settings: { get: () => [] }, fetchImpl: homeNetwork(), now: () => NOW, gmpFallback }).list();
    assert.deepStrictEqual(strip(r), strip(plain));
  }
});

test("live list: when the primary source is down the error is unchanged and the backup is not even contacted", async () => {
  let backupHits = 0;
  const backup = g.createService({ fetchImpl: async () => { backupHits++; return { ok: true, text: async () => reportPage() }; }, now: () => NOW });
  const down = m.createService({ db, settings: { get: () => [] }, fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND"); }, now: () => NOW, gmpFallback: backup });
  await assert.rejects(() => down.list(), /Cannot reach the market data source/);
  assert.strictEqual(backupHits, 0);
});

const bareDetail = `<h1>Vaibhav Vyapaar IPO</h1><h2>IPO details</h2><table>
  <tr><td>Issue price</td><td>₹51-54</td></tr><tr><td>Lot size</td><td>2000 shares</td></tr>
  <tr><td>Open date</td><td>13 Oct 2026</td></tr><tr><td>Close date</td><td>15 Oct 2026</td></tr></table>`;

test("details: empty primary GMP is filled from the backup (and saved with its source); primary GMP wins when present", async () => {
  const backup = g.createService({ fetchImpl: okPage(reportPage()), now: () => NOW });
  const net = homeNetwork({ "/ipo/vaibhav-vyapaar-ipo": bareDetail, "ipo-subscription/": "<p>none</p>", "ipo-gmp/vaibhav": async () => { throw new Error("gmp page down"); } });
  const svc = m.createService({ db, settings: { get: () => [] }, fetchImpl: net, now: () => NOW, gmpFallback: backup });
  const d = await svc.details("vaibhav-vyapaar-ipo");
  assert.strictEqual(d.gmp.current, 12); assert.strictEqual(d.gmp.source, "backup");
  assert.ok(d.gmpDaily.length >= 1);
  assert.ok(d.warnings.some(w => /backup source/.test(w)));
  const rec = m.toIpoRecord(d, NOW);
  assert.strictEqual(rec.gmpPercent, 22.22); assert.strictEqual(rec.marketDetails.gmp.source, "backup");

  // the primary page already has GMP -> not replaced, no backup note
  const net2 = async (url) => ({ ok: true, text: async () => /ipo-subscription\//.test(url) ? "<p>x</p>" : /ipo-gmp\//.test(url) ? fx.gmpPage() : fx.detailPage() });
  const svc2 = m.createService({ db, settings: { get: () => [] }, fetchImpl: net2, now: () => NOW, gmpFallback: backup });
  const d2 = await svc2.details("hd-fire-protect-ipo");
  assert.strictEqual(d2.gmp.source, undefined); assert.ok(!d2.warnings.some(w => /backup/.test(w)));
  assert.strictEqual(m.toIpoRecord(d2, NOW).marketDetails.gmp.source, undefined, "saved shape unchanged for primary GMP");

  // a dead / hostile backup never breaks details
  for (const gmpFallback of [g.createService({ fetchImpl: async () => { throw new Error("x"); }, now: () => NOW }), { fillDetail: async () => { throw new Error("boom"); } }]) {
    const s = m.createService({ db, settings: { get: () => [] }, fetchImpl: net, now: () => NOW, gmpFallback });
    const dd = await s.details("vaibhav-vyapaar-ipo");
    assert.ok(!dd.gmp.current); assert.ok(!dd.warnings.some(w => /backup/.test(w)));
  }
});

test("no backup branding leaks into user-visible card/detail text", async () => {
  const backup = g.createService({ fetchImpl: okPage(reportPage()), now: () => NOW });
  const svc = m.createService({ db, settings: { get: () => [] }, fetchImpl: homeNetwork({ "/ipo/vaibhav-vyapaar-ipo": bareDetail }), now: () => NOW, gmpFallback: backup });
  const all = JSON.stringify([await svc.list(), await svc.details("vaibhav-vyapaar-ipo")]);
  assert.ok(!/samplegmp/i.test(all));
});

test("rating column: the real header '🔥Rating▲▼' is mapped, and a row's 🔥-only cell is the fallback when no header maps", () => {
  const cols = ["Name▲▼", "GMP▲▼", "🔥Rating▲▼", "Sub", "Price (₹)▲▼", "IPO Size▲▼", "Lot", "Open", "Close", "BoA Dt▲▼", "Listing", "Updated-On▲▼", "Anchor▲▼"];
  const data = ["Atomberg Technologies IPOU", "₹17 (13.39%) 17 ↓ / 17 ↑", "🔥🔥🔥", "-", "127", "₹1,329.57 Cr", "118", "11-Dec", "15-Dec", "16-Dec", "18-Dec", "8-Dec 12:37", ""];
  const withHead = `<table><thead><tr>${cols.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${row(data)}</tbody></table>`;
  assert.strictEqual(find(g.parseGmpReport(withHead, NOW), "Atomberg Technologies").rating, 3);
  // header with a different, unrecognised rating label: the column is not mapped but the rating is still read
  const odd = withHead.replace("🔥Rating▲▼", "Hype▲▼");
  assert.strictEqual(find(g.parseGmpReport(odd, NOW), "Atomberg Technologies").rating, 3);
  // no rating shown -> null, and the other columns are unaffected
  const none = g.parseGmpReport(withHead.replace("🔥🔥🔥", ""), NOW);
  assert.strictEqual(find(none, "Atomberg Technologies").rating, null);
  assert.strictEqual(find(none, "Atomberg Technologies").gmp, 17);
});
