require("./_env");
const test = require("node:test");
const assert = require("node:assert");
const m = require("../scraper/services/market-data");
const wd = require("../scraper/services/working-days");
const fx = require("./market-fixtures");

// Local-time "now" (the app uses the machine's calendar date): 14 Oct 2026, 01:30.
const NOW = new Date(2026, 9, 14, 1, 30);
const SLUG = "hd-fire-protect-ipo";
const BRAND = /sample[\s-]?ipo/i;

function buildDetails(opts = {}) {
  const detail = m.parseDetail(fx.detailPage(opts), { slug: SLUG });
  const gmp = m.parseDetail(fx.gmpPage(), { slug: SLUG });
  return m.mergeDetails(SLUG, { detail, subscription: {}, gmp }, NOW);
}

test("working days: weekends + exchange holidays are skipped", () => {
  assert.strictEqual(wd.nextWorkingDay("2026-10-16"), "2026-10-19");              // Fri -> Mon
  assert.strictEqual(wd.nextWorkingDay("2026-10-19"), "2026-10-21");              // Tue 20-Oct is a holiday
  assert.strictEqual(wd.nextWorkingDay("2026-10-14"), "2026-10-15");
  assert.strictEqual(wd.addWorkingDays("2026-10-15", 3), "2026-10-21");           // close -> listing (T+3), as printed by the source
  assert.strictEqual(wd.addWorkingDays("2026-09-29", 3), "2026-10-05");           // 2-Oct holiday
  assert.strictEqual(wd.nextWorkingDay("2026-10-16", ["2026-10-19"]), "2026-10-21"); // user-added holiday
  assert.strictEqual(wd.nextWorkingDay("not a date"), "");
  assert.strictEqual(wd.isWorkingDay("2026-10-17"), false);                        // Saturday
});

test("home page: filter tabs, coming-soon and TBA cards are dropped; only announced dates remain", () => {
  const rows = m.parseListPage(fx.homePage(), NOW);
  const slugs = rows.map(r => r.slug);
  assert.deepStrictEqual(slugs.sort(), ["fusion-cx-ipo", "hd-fire-protect-ipo", "jio-platforms-ipo", "orient-cables-ipo", "vaibhav-vyapaar-ipo"]);
  for (const bad of ["current-ipo", "upcoming-ipo", "listed-ipo", "veritas-finance-ipo", "sfc-environmental-technologies-ipo", "paras-healthcare-ipo"]) assert.ok(!slugs.includes(bad), bad);
  assert.ok(rows.every(r => r.openDate && r.closeDate), "every card has announced dates");

  const hd = rows.find(r => r.slug === SLUG);
  assert.strictEqual(hd.name, "HD Fire Protect");
  assert.deepStrictEqual([hd.priceLow, hd.price, hd.lotSize, hd.issueSize], [258, 271, 55, 712.31]);
  assert.strictEqual(hd.status, "Open");
  assert.strictEqual(hd.board, "Mainboard");
  assert.strictEqual(hd.gmpAmount, 88); assert.strictEqual(hd.gmpPercent, 32);
  assert.strictEqual(hd.minInvestment, 55 * 271);
  assert.strictEqual(hd.refundDate, "2026-10-19");                                 // estimate: next working day after allotment
  assert.strictEqual(rows.find(r => r.slug === "vaibhav-vyapaar-ipo").isSme, true);
  assert.strictEqual(rows.find(r => r.slug === "fusion-cx-ipo").status, "Open");   // opens 14-Oct; it is 01:30 on the 14th (local date, not UTC)
  assert.strictEqual(rows.find(r => r.slug === "jio-platforms-ipo").status, "Upcoming");
  assert.strictEqual(rows.find(r => r.slug === "jio-platforms-ipo").tentative, true);
  assert.strictEqual(rows.find(r => r.slug === "orient-cables-ipo").status, "Listed");
});

test("detail page: every label the page prints is mapped (incl. long investor-category names)", () => {
  const d = m.parseDetail(fx.detailPage(), { slug: SLUG });
  assert.strictEqual(d.name, "HD Fire Protect");
  assert.deepStrictEqual([d.priceLow, d.priceHigh, d.lotSize, d.faceValue], [258, 271, 55, 5]);
  assert.strictEqual(d.issueShares, 26284500); assert.strictEqual(d.issueSizeCr, 712.31);
  assert.strictEqual(d.issueKind, "Offer for sale");
  assert.strictEqual(d.retailPortion, 35); assert.strictEqual(d.minInvestment, 14905);
  assert.strictEqual(d.registrar, "MUFG Intime India Pvt.Ltd.");
  assert.match(d.leadManagers, /Ambit.*Anand Rathi.*IIFL/);
  assert.strictEqual(d.exchange, "BSE, NSE"); assert.strictEqual(d.board, "Mainboard");
  assert.deepStrictEqual([d.dates.open, d.dates.close, d.dates.allotment, d.dates.listing], ["2026-10-13", "2026-10-15", "2026-10-16", "2026-10-21"]);
  assert.strictEqual(d.incorporated, "1997");

  // subscription — QIB / NII must come from "Qualified Institutional Buyers (QIBs)" / "Non-Institutional Investors (NIIs)"
  const s = d.subscription;
  assert.deepStrictEqual([s.qib, s.nii, s.retail, s.bhni, s.shni, s.employee, s.total], [1.01, 6.06, 2.49, 5.43, 7.32, 2.01, 2.83]);
  assert.strictEqual(s.asOf, "2026-10-13"); assert.strictEqual(s.asOfTime, "13:48");

  // reservation
  assert.strictEqual(d.reservation.anchor.percent, 29.92);
  assert.strictEqual(d.reservation.nii.shares, 3932005);
  assert.deepStrictEqual([d.reservation.bhni.shares, d.reservation.bhni.maxAllottees], [2621337, 3404]);
  assert.strictEqual(d.reservation.retail.maxAllottees, 166812);
  assert.strictEqual(d.reservation.total.shares, 26284500);

  // lots / valuation / financials / promoter holding
  assert.strictEqual(d.lotTable.length, 5);
  assert.deepStrictEqual(d.lotTable.find(r => r.category === "retail" && r.bound === "max"), { category: "retail", bound: "max", lots: 13, shares: 715, amount: 193765 });
  assert.deepStrictEqual(d.valuation.eps, { pre: 6.66, post: 5.45 });
  assert.deepStrictEqual(d.valuation.pe, { pre: 40.69, post: 49.72 });
  assert.strictEqual(d.valuation.pb, 12.63); assert.strictEqual(d.valuation.marketCap, 4748.73); assert.strictEqual(d.valuation.ronw, 31.07);
  assert.deepStrictEqual(d.financials.columns, ["30-Jun-26", "31-Mar-26", "31-Mar-25", "31-Mar-24"]);
  assert.deepStrictEqual(d.financials.rows.find(r => r.key === "pat").values, [23.87, 116.79, 109.72, 87.92]);
  assert.strictEqual(d.financials.rows.length, 4);
  assert.deepStrictEqual([d.promoterHoldingPre, d.promoterHoldingPost], [100, 85]);

  // company blocks
  assert.match(d.promoters, /Harish Narshi Dharamshi/);
  assert.strictEqual(d.about.paragraphs.length, 2);
  assert.deepStrictEqual(d.strengths.paragraphs, ["Global presence in 90+ countries", "Wide product range"]);
  assert.strictEqual(d.risks.paragraphs.length, 2);
  assert.strictEqual(d.peers.rows.length, 2); assert.strictEqual(d.peers.columns[0], "Company");
  assert.strictEqual(d.contact.company.phone, "+91 22 1234 5678");
  assert.strictEqual(d.contact.company.email, "ipo@hdfire.example");
  assert.strictEqual(d.contact.registrar.email, "hdfire.ipo@registrar.example");
});

test("subscription page: category table, application-wise, crores and day-wise", () => {
  const s = m.parseDetail(fx.subscriptionPage(), { slug: "orient-cables-ipo" }).subscription;
  assert.deepStrictEqual([s.qib, s.nii, s.bhni, s.shni, s.retail, s.total], [192.68, 121.9, 129.86, 105.99, 32.21, 97.28]);
  assert.deepStrictEqual(s.shares.qib, { offer: 4058825, applied: 782053085, times: 192.68 });
  assert.deepStrictEqual(s.applications.retail, { offer: 129144, applied: 3650549, times: 28.27 });
  assert.strictEqual(s.crore.fii.applied, 4379.39); assert.strictEqual(s.crore.total.applied, 37587.64);
  assert.strictEqual(s.totalApplications, 3857283);
  assert.strictEqual(s.dayWise.length, 3);
  assert.deepStrictEqual(s.dayWise[1], { day: 2, date: "2026-09-28", time: "17:00", label: "Day 2, 28 Sep 2026, 5:00 PM", qib: 0.06, nii: 18.31, bhni: 15.08, shni: 24.77, retail: 9.65, total: 8.77 });
  assert.strictEqual(s.asOf, "2026-09-29"); assert.strictEqual(s.asOfTime, "17:57");
});

test("live subscription page (no <table>, IST stamp): multiples, share counts and day-wise rows load", () => {
  const s = m.parseDetail(fx.subscriptionLivePage(), { slug: SLUG }).subscription;
  assert.ok(s, "subscription must not be blank");
  assert.deepStrictEqual([s.qib, s.nii, s.bhni, s.shni, s.retail, s.employee, s.total], [1.01, 6.06, 5.43, 7.32, 2.49, 2.01, 2.83]);
  assert.deepStrictEqual(s.shares.retail, { offer: 9174677, applied: 22846950, times: 2.49 });
  assert.strictEqual(s.dayWise.length, 2);
  assert.deepStrictEqual([s.asOf, s.asOfTime], ["2026-10-14", "14:30"]);
  const d = m.mergeDetails(SLUG, { detail: m.parseDetail(fx.detailPage({ withSubscription: false }), { slug: SLUG }), subscription: m.parseDetail(fx.subscriptionLivePage(), { slug: SLUG }), gmp: {} }, NOW);
  assert.strictEqual(d.subscription.nii, 6.06, "the subscription page fills the detail page's gap");
  assert.strictEqual(m.toIpoRecord(d, NOW).subscription.hni, 6.06);
});

test("GMP table: columns never shift — indicative price is band top + GMP, change is the step from the previous reading", () => {
  const g = m.parseDetail(fx.gmpPage(), { slug: SLUG }).gmp;
  assert.strictEqual(g.observations.length, 7);
  assert.deepStrictEqual(g.observations[0], { date: "2026-10-07", time: "10:00", gmp: 70, change: null, gmpPercent: 26, indicativePrice: 341 });
  assert.strictEqual(g.observations.find(o => o.date === "2026-10-10").change, -10);
  assert.deepStrictEqual([g.current, g.indicative, g.percent], [88, 359, 32]);
  const merged = m.mergeObservations([{ date: "2026-10-13", time: "", gmp: 80, change: 0, gmpPercent: 30, indicativePrice: 351 }],
    [{ date: "2026-10-13", time: "09:00", gmp: 80, change: 0, gmpPercent: 30, indicativePrice: 351 }]);
  assert.strictEqual(merged.length, 1); assert.strictEqual(merged[0].time, "09:00");

  // After the merge every row obeys indicative = price band top (271) + GMP — the change amount can never land there.
  const d = buildDetails();
  for (const o of d.gmp.observations) assert.strictEqual(o.indicativePrice, 271 + o.gmp, `${o.date} ${o.time}`);
  assert.deepStrictEqual(d.gmp.observations.map(o => o.change), [null, -10, 10, 2, 6, 6, 4]);
  assert.strictEqual(d.gmp.indicative, 359);
  const rec = m.toIpoRecord(d, NOW);
  assert.ok(rec.gmpHistory.every(h => h.indicativePrice === 271 + h.gmp));
  // an indicative column that holds the change amount (the shifted-column bug) is repaired from the price band
  const bad = m.reconcileObservations([{ date: "2026-10-13", time: "21:15", gmp: 88, change: 0, gmpPercent: 32, indicativePrice: 2 }], 271);
  assert.strictEqual(bad[0].indicativePrice, 359);
});

test("cards layout (no <table>): subscription, reservation, financials, valuation and GMP rows all load", () => {
  const d = m.parseDetail(fx.cardsPage(), { slug: SLUG });
  assert.deepStrictEqual([d.dates.open, d.dates.close, d.dates.allotment, d.dates.listing], ["2026-10-13", "2026-10-15", "2026-10-16", "2026-10-21"]);
  assert.deepStrictEqual([d.subscription.qib, d.subscription.nii, d.subscription.retail, d.subscription.total], [1.01, 6.06, 2.49, 2.83]);
  assert.strictEqual(d.subscription.asOf, "2026-10-14");
  assert.deepStrictEqual([d.reservation.anchor.shares, d.reservation.retail.shares, d.reservation.retail.maxAllottees, d.reservation.total.shares], [7864008, 9174677, 166812, 26284500]);
  assert.strictEqual(d.reservation.nii.percent, 14.96);
  assert.deepStrictEqual(d.valuation.eps, { pre: 6.66, post: 5.45 });
  assert.strictEqual(d.valuation.marketCap, 4748.73);
  assert.deepStrictEqual(d.financials.columns, ["FY 2026", "FY 2025", "FY 2024"]);
  assert.deepStrictEqual(d.financials.rows.find(r => r.key === "pat").values, [116.79, 109.72, 87.92]);
  // GMP rows: IST time stamps, the sign sitting in its own element, indicative price kept (359, not the −₹2 change)
  const g = d.gmp.observations;
  assert.strictEqual(g.length, 4);
  assert.deepStrictEqual(g[g.length - 1], { date: "2026-10-14", time: "14:30", gmp: 88, change: -2, gmpPercent: 32, indicativePrice: 359 });
  assert.strictEqual(d.listingPrice, 0, "prose about another company's listing is not this IPO's listing price");
  const merged = m.mergeDetails(SLUG, { detail: d, subscription: {}, gmp: {} }, new Date(2026, 9, 14, 15, 0));
  assert.strictEqual(merged.status, "Open");
});

test("listing price / gain: only for listed IPOs, only when plausible — never invented for an open issue", () => {
  const withRows = (rows) => fx.detailPage().replace("<h3>Market Lot Size</h3>", fx.table(rows) + "<h3>Market Lot Size</h3>");
  const run = (rows, now) => { const det = m.parseDetail(withRows(rows), { slug: SLUG }); const d = m.mergeDetails(SLUG, { detail: det, subscription: {}, gmp: {} }, now); return { d, rec: m.toIpoRecord(d, now) }; };
  const listed = run([fx.tr("Listing price", "₹359.50")], new Date(2026, 9, 22, 12));
  assert.strictEqual(listed.d.status, "Listed");
  assert.deepStrictEqual([listed.rec.listingPrice, listed.rec.listingGainPercent], [359.5, 32.66]);
  const open = run([fx.tr("Listing price", "₹359.50")], new Date(2026, 9, 14, 12));       // listing date not reached -> ignored
  assert.strictEqual(open.d.status, "Open");
  assert.deepStrictEqual([open.rec.listingPrice, open.rec.listingGainPercent], [0, 0]);
  const junk = run([fx.tr("Listing price", "₹5")], new Date(2026, 9, 22, 12));              // outside 0.2x-6x of the band -> dropped
  assert.strictEqual(junk.rec.listingPrice, 0);
  // a stray date in prose must not move the schedule or flip the status
  const d = buildDetails();
  assert.deepStrictEqual([d.dates.open, d.dates.close, d.dates.listing, d.status], ["2026-10-13", "2026-10-15", "2026-10-21", "Open"]);
  assert.strictEqual(m.sanitizeDates({ open: "2026-10-13", close: "2026-10-15", listing: "2024-03-14" }).listing, "");
  assert.strictEqual(m.sanitizeDates({ open: "2026-10-13", close: "2026-10-15", allotment: "2026-10-16", listing: "2026-10-21" }).listing, "2026-10-21");
});

test("list-page parser: alternative listing labels still fill the card price & gain", () => {
  const html = `
    <ul>
      <li class="card">
        <a href="/ipo/test-listed-ipo"><img src="/logo/test-listed-ipo.png" alt="Test Listed logo"></a>
        <h3><a href="/ipo/test-listed-ipo">Test Listed</a></h3>
        <div>Sep 25, 2026 – Sep 29, 2026</div>
        <div>Price band <b>₹258-272</b></div>
        <div>Listing on <b>₹450.0</b> (Premium of 65.44%)</div>
        <a href="/ipo/test-listed-ipo">View Test Listed IPO</a>
      </li>
    </ul>`;
  const rows = m.parseListPage(html, new Date(2026, 9, 22, 12));
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].slug, "test-listed-ipo");
  assert.strictEqual(rows[0].status, "Listed");
  assert.strictEqual(rows[0].listingPrice, 450);
  assert.strictEqual(rows[0].listingGainPercent, 65.44);
});

test("merged details: refund date = next working day after allotment, status, lots, no brand", () => {
  const d = buildDetails();
  assert.strictEqual(d.dates.allotment, "2026-10-16");
  assert.strictEqual(d.dates.refund, "2026-10-19");                               // Fri allotment -> Mon
  assert.strictEqual(d.dates.credit, "2026-10-19");
  assert.strictEqual(d.status, "Open");
  assert.strictEqual(d.gmp.current, 88); assert.strictEqual(d.gmp.max, 88); assert.strictEqual(d.gmp.min, 15);
  assert.strictEqual(d.lotTableComputed, false);
  assert.ok(!BRAND.test(JSON.stringify(d)), "no source name anywhere in the details payload");
  // a holiday in between pushes the refund date further
  const d2 = m.mergeDetails(SLUG, { detail: m.parseDetail(fx.detailPage(), { slug: SLUG }), subscription: {}, gmp: {} }, NOW, ["2026-10-19"]);
  assert.strictEqual(d2.dates.refund, "2026-10-21");
});

test("create record: filled from the detail pages with the app's schema names", () => {
  const d = buildDetails();
  const rec = m.toIpoRecord(d, NOW);
  assert.strictEqual(rec.marketId, SLUG); assert.strictEqual(rec.statusMode, "auto");
  assert.deepStrictEqual([rec.price, rec.priceBandLow, rec.priceBandHigh, rec.lotSize, rec.maxLotsRetail, rec.issueSize, rec.faceValue], [271, 258, 271, 55, 13, 712.31, 5]);
  assert.deepStrictEqual([rec.openDate, rec.closeDate, rec.allotmentDate, rec.refundDate, rec.listingDate], ["2026-10-13", "2026-10-15", "2026-10-16", "2026-10-19", "2026-10-21"]);
  assert.deepStrictEqual({ ...rec.subscription, dayWise: undefined }, { qib: 1.01, hni: 6.06, retail: 2.49, employee: 2.01, shareholder: 0, dayWise: undefined });
  assert.strictEqual(rec.gmpPercent, 32);
  assert.ok(Array.isArray(rec.gmpHistory) && rec.gmpHistory.length >= 4);
  assert.strictEqual(rec.exchange, "BSE, NSE"); assert.strictEqual(rec.board, "Mainboard");
  assert.strictEqual(rec.registrar, "MUFG Intime India Pvt.Ltd.");
  assert.ok(!BRAND.test(JSON.stringify(rec)), "no source name in the saved record");
  assert.ok(!/https?:\/\//i.test(rec.notes), "no link in notes");
  assert.ok(rec.marketDetails.reservation.anchor && rec.marketDetails.valuation.pb === 12.63 && rec.marketDetails.about.paragraphs.length);
});

test("NII multiple: never averaged from sHNI/bHNI when the page prints it; weighted when it doesn't", () => {
  assert.strictEqual(m.subscriptionForApp({ qib: 1, nii: 6.06, bhni: 5.43, shni: 7.32, retail: 2 }, null).hni, 6.06);
  const w = m.subscriptionForApp({ qib: 1, bhni: 10, shni: 20, retail: 2, shares: { bhni: { offer: 200 }, shni: { offer: 100 } } }, null);
  assert.strictEqual(w.hni, 13.33);
  assert.strictEqual(m.subscriptionForApp(null, { qib: 3, hni: 4 }).qib, 3);
  assert.strictEqual(m.subscriptionForApp({ qib: 2 }, { hni: 4, dayWise: [1] }).hni, 4);   // missing figure keeps the saved one
});

test("patch safety: static fields only fill blanks, estimated dates are never written, subscription merges", () => {
  const d = buildDetails();
  const existing = { ipoId: "i1", name: "My own name", price: 190, priceBandLow: 180, notes: "mine", registrar: "X", closeDate: "2026-10-15", status: "Open",
    subscription: { shareholder: 4, dayWise: [1] }, marketDetails: { tentative: false } };
  const patch = m.toIpoPatch(d, existing, NOW);
  for (const k of ["name", "price", "priceBandLow", "notes", "registrar", "status"]) assert.ok(!(k in patch), k);
  assert.ok(!("closeDate" in patch));
  assert.strictEqual(patch.refundDate, "2026-10-19");
  assert.strictEqual(patch.subscription.shareholder, 4); assert.strictEqual(patch.subscription.qib, 1.01);
  const noDates = { ...d, dates: { ...d.dates, allotment: "2026-10-16", refund: "2026-10-19", listing: "2026-10-21" }, datesEstimated: { allotment: true, refund: true, listing: true } };
  const p2 = m.toIpoPatch(noDates, { ...existing, closeDate: "2026-10-15" }, NOW);
  assert.ok(!("allotmentDate" in p2) && !("refundDate" in p2) && !("listingDate" in p2));
  assert.strictEqual(m.toIpoRecord(noDates, NOW).allotmentDate, undefined);
});

test("existing-IPO matching: by market id, then by normalised name", () => {
  const live = { marketId: SLUG, name: "HD Fire Protect" };
  assert.strictEqual(m.findExisting(live, [{ ipoId: "z", name: "Other", marketId: SLUG }]).ipoId, "z");
  assert.strictEqual(m.findExisting(live, [{ ipoId: "i1", name: "HD Fire Protect Ltd IPO" }]).ipoId, "i1");
  assert.strictEqual(m.findExisting(live, [{ ipoId: "q", name: "Different Co" }]), null);
});

test("service: list, details, create/update with a fake network, cache and neutral errors", async () => {
  const store = [];
  const db = { list: async () => store.slice(), get: async (c, id) => store.find(x => x.ipoId === id), update: async (c, id, p) => Object.assign(store.find(x => x.ipoId === id), p) };
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    const ok = (text) => ({ ok: true, text: async () => text });
    if (/ipo-subscription\//.test(url)) return ok(`<h1>HD Fire Protect IPO Subscription Status</h1><p>Subscription data pending</p>`);
    if (/ipo-gmp\//.test(url)) return ok(fx.gmpPage());
    if (/\/ipo\/hd-fire-protect-ipo/.test(url)) return ok(fx.detailPage());
    return ok(fx.homePage());
  };
  const svc = m.createService({ db, settings: { get: () => [] }, fetchImpl, now: () => NOW });
  const l1 = await svc.list(); const n = calls; const l2 = await svc.list();
  assert.strictEqual(calls, n, "second list served from cache");
  assert.strictEqual(l2.stale, false);
  assert.ok(l1.rows.every(r => r.existingIpoId === null) && l1.rows.length === 5);

  const det = await svc.details(SLUG);
  assert.strictEqual(det.subscription.nii, 6.06);
  assert.ok(det.warnings.every(w => !BRAND.test(w)));
  const { record } = await svc.prepareCreate(SLUG);
  assert.strictEqual(record.refundDate, "2026-10-19");
  store.push({ ipoId: "i1", ...record });
  await assert.rejects(() => svc.prepareCreate(SLUG), e => e.code === "ALREADY_EXISTS");
  const up = await svc.update(SLUG, "i1");
  assert.ok(up.changed.includes("gmpPercent"));
  assert.strictEqual((await svc.list({ force: true })).rows.find(r => r.slug === SLUG).existingIpoId, "i1");
  await assert.rejects(() => svc.details("../etc/passwd"), /Invalid IPO identifier/);

  const bad = m.createService({ db, settings: { get: () => [] }, fetchImpl: async () => ({ ok: false, status: 403 }), now: () => NOW });
  await assert.rejects(() => bad.list(), e => /HTTP 403/.test(e.message) && !BRAND.test(e.message));
  const down = m.createService({ db, settings: { get: () => [] }, fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND www.sampleipo.test"); }, now: () => NOW });
  await assert.rejects(() => down.list(), e => /Cannot reach the market data source/.test(e.message) && !BRAND.test(e.message));
});

test("service: synced holidays move the refund date; a saved IPO's own listing price rides along on its card", async () => {
  const store = [{ ipoId: "i9", name: "Orient Cables (India)", marketId: "orient-cables-ipo", listingPrice: 455.5, listingGainPercent: 67.46 }];
  const db = { list: async () => store.slice(), get: async (c, id) => store.find(x => x.ipoId === id) };
  const fetchImpl = async (url) => {
    const ok = (text) => ({ ok: true, text: async () => text });
    if (/ipo-subscription\//.test(url)) return ok("<h1>x</h1>");
    if (/ipo-gmp\//.test(url)) return ok(fx.gmpPage());
    if (/\/ipo\/hd-fire-protect-ipo/.test(url)) return ok(fx.detailPage());
    return ok(fx.homePage());
  };
  let opened = 0;
  const svc = m.createService({ db, settings: { get: () => [] }, fetchImpl, now: () => NOW, holidaySource: async () => ["2026-10-19"], onOpen: () => { opened++; } });
  const { record } = await svc.prepareCreate(SLUG);
  assert.strictEqual(record.refundDate, "2026-10-21", "19-Oct comes from the synced calendar");
  const l = await svc.list();
  assert.strictEqual(opened, 1, "opening the list triggers the background calendar refresh");
  const orient = l.rows.find(r => r.slug === "orient-cables-ipo");
  assert.deepStrictEqual([orient.existingListingPrice, orient.existingListingGain], [455.5, 67.46]);
  assert.strictEqual(l.rows.find(r => r.slug === SLUG).existingListingPrice, undefined);
  // a broken holiday source never breaks the feed
  const flaky = m.createService({ db, settings: { get: () => ["2026-10-19"] }, fetchImpl, now: () => NOW, holidaySource: async () => { throw new Error("db closed"); } });
  assert.strictEqual((await flaky.prepareCreate(SLUG)).record.refundDate, "2026-10-21", "falls back to the settings list");
});

test("robustness: garbage / empty pages never throw", () => {
  for (const html of ["", "<html></html>", "<h1></h1><table><tr><td></td></tr></table>", "\u0001\u0001<h2>x</h2>", null, undefined, "<p>₹ ₹ ₹ % % 13-13-13</p>"]) {
    assert.doesNotThrow(() => m.parseDetail(html, { slug: "x" }));
    assert.doesNotThrow(() => m.parseListPage(html, NOW));
  }
  assert.deepStrictEqual(m.parseListPage("<html></html>", NOW), []);
});
