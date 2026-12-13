require("./_env");
// Mainboard / SME on a Live-market LIST card is copied from the card's own segment badge — no detail page is opened for it,
// and no other badge (status, exchange, tentative, buttons, footer links) can change it.
const test = require("node:test");
const assert = require("node:assert");
const m = require("../scraper/services/market-data");
const fx = require("./market-fixtures");

const NOW = new Date(2026, 11, 8, 10, 0);
const DATES = "Dec 11, 2026 – Dec 15, 2026";

// One list card the way the page prints it. `badge` is the exact text of the segment-badge line.
const card = (slug, name, badge, extra = "") => `
  <li class="card">
    <a href="/ipo/${slug}"><img src="/logo/${slug}.png" alt="${name} logo"></a>
    <h3><a href="/ipo/${slug}">${name}</a></h3>
    <div class="dates">${DATES}</div>
    <div class="tags"><span>${badge}</span></div>
    <div>Offer Price <b>₹12-13</b></div><div>Lot Size <b>1153</b></div><div>Issue Size <b>₹3350 Cr</b></div>
    ${extra}
    <a href="/ipo/${slug}">View ${name} IPO</a>
  </li>`;
const page = (body, footer = "") => `<html><body>
  <nav><a href="/ipo/current-ipo">Current</a><a href="/sme-ipo/current-ipo">SME Current</a></nav>
  <h1>IPO</h1><div class="filters"><span>Mainboard</span><span>SME</span><span>All</span></div>
  <h2>Today's IPOs</h2><ul>${body}</ul><h2>Top Brokers</h2>${footer}</body></html>`;
const one = (slug, name, badge, extra) => m.parseListPage(page(card(slug, name, badge, extra)), NOW, []).find(r => r.slug === slug);

test("badge variants are copied as printed: Mainboard, NSE SME, BSE SME, with a status on the same line", () => {
  const cases = [
    ["Mainboard", "Mainboard", false], ["Mainboard Live", "Mainboard", false], ["Mainboard Pre-Apply", "Mainboard", false],
    ["Mainboard Tentative Dates &amp; Price", "Mainboard", false],
    ["NSE SME", "SME", true], ["BSE SME", "SME", true], ["NSE SME Live", "SME", true], ["BSE SME Allotment Out", "SME", true],
    ["BSE SME Listing Tomorrow", "SME", true], ["SME", "SME", true]
  ];
  for (const [badge, board, isSme] of cases) {
    const r = one("some-co-ipo", "Some Co", badge);
    assert.ok(r, badge);
    assert.strictEqual(r.board, board, badge);
    assert.strictEqual(r.isSme, isSme, badge);
  }
  assert.strictEqual(one("a-ipo", "A Co", "NSE SME Live").exchange, "NSE SME");
  assert.strictEqual(one("a-ipo", "A Co", "BSE SME").exchange, "BSE SME");
});

test("other badges and buttons on the card never decide the board", () => {
  // status / exchange chips and buttons only: no segment badge -> board stays empty (shown under "All" only), never guessed
  for (const noise of ["Live", "Pre-Apply", "BSE, NSE", "Allotment Out", "Tentative Dates &amp; Price", "Apply", "Check Allotment"]) {
    const r = one("quiet-ipo", "Quiet Co", noise);
    assert.ok(r, noise);
    assert.strictEqual(r.board, "", noise);
    assert.strictEqual(r.isSme, false, noise);
  }
  // a Mainboard card with a status chip, an exchange chip and buttons around it
  const busy = one("busy-ipo", "Busy Co", "Mainboard Live", `<div>BSE, NSE</div><div>Tentative</div><a href="/apply">Apply</a><a href="/allotment">Check Allotment</a><span>SME IPO calendar</span>`);
  assert.strictEqual(busy.board, "Mainboard");
  assert.strictEqual(busy.exchange, "BSE, NSE");
  // the exchange chip on its own line still supplies the exchange of an SME card
  assert.strictEqual(one("sme-co-ipo", "Sme Co", "SME", `<div>NSE</div>`).exchange, "NSE SME");
});

test("a company whose NAME contains SME / Mainboard is not mistaken for a badge", () => {
  const a = one("sme-solutions-ipo", "SME Solutions", "Mainboard Live");
  assert.strictEqual(a.board, "Mainboard"); assert.strictEqual(a.isSme, false);
  const b = one("smec-ltd-ipo", "SMEC Ltd", "Mainboard");
  assert.strictEqual(b.board, "Mainboard");
  const c = one("mainboard-foods-ipo", "Mainboard Foods", "NSE SME");
  assert.strictEqual(c.board, "SME");
});

test("an SME card linked under /ipo/ (not /sme-ipo/) is still SME, a Mainboard card linked under /sme-ipo/ is still Mainboard", () => {
  assert.strictEqual(one("vaibhav-vyapaar-ipo", "Vaibhav Vyapaar", "NSE SME Live").board, "SME");
  const odd = page(card("x-ipo", "X Co", "Mainboard Live").replace(/\/ipo\/x-ipo/g, "/sme-ipo/x-ipo"));
  assert.strictEqual(m.parseListPage(odd, NOW, []).find(r => r.slug === "x-ipo").board, "Mainboard");
});

test("OYO regression: the footer link 'Current SME IPO' printed after the Mainboard card cannot turn it into SME", () => {
  const footers = [
    // plain consecutive links, the SME category link right after OYO — as the real footer prints them
    `<footer><div><a href="/ipo/current-ipo">Current Mainboard IPO</a>\n<a href="/ipo/atomberg-technologies-ipo">Atomberg Technologies</a>\n<a href="/ipo/oyo-ipo">Oravel Stays (OYO IPO)</a>\n<a href="/sme-ipo/current-ipo">Current SME IPO</a>\n<a href="/ipo/a-j-packaging-ipo">A J Packaging</a></div></footer>`,
    `<footer><div><a href="/ipo/oyo-ipo">Oravel Stays (OYO IPO)</a><a href="/sme-ipo/current-ipo">Current SME IPO</a></div></footer>`,
    `<footer><a href="/ipo/oyo-ipo">Oravel Stays (OYO IPO)</a> <span>NSE SME</span> <a href="/sme-ipo/current-ipo">SME</a></footer>`
  ];
  for (const foot of footers) {
    const body = card("oyo-ipo", "Oravel Stays (OYO IPO)", "Mainboard Live") + card("oyo-ipo", "Oravel Stays (OYO IPO)", "Mainboard Pre-Apply");
    const rows = m.parseListPage(page(body, foot), NOW, []);
    const oyo = rows.filter(r => r.slug === "oyo-ipo");
    assert.strictEqual(oyo.length, 1, "one row per IPO");
    assert.strictEqual(oyo[0].board, "Mainboard");
    assert.strictEqual(oyo[0].isSme, false);
  }
});

test("the same IPO printed twice never flips Mainboard -> SME: the first badge wins, isSme follows the board", () => {
  const body = card("dup-ipo", "Dup Co", "Mainboard Live") + `<div>spacer</div>` + card("dup-ipo", "Dup Co", "NSE SME Live");
  const r = m.parseListPage(page(body), NOW, []).filter(x => x.slug === "dup-ipo");
  assert.strictEqual(r.length, 1);
  assert.deepStrictEqual([r[0].board, r[0].isSme], ["Mainboard", false]);
  // and a repeat that has no badge fills in the missing board instead of clobbering it
  const rows = m.parseListPage(page(card("p-ipo", "P Co", "Live") + `<div>x</div>` + card("p-ipo", "P Co", "NSE SME Live")), NOW, []);
  assert.deepStrictEqual([rows[0].board, rows[0].isSme], ["SME", true]);
});

test("segmentBadge: filter bar, name line and footer text are not badges", () => {
  assert.deepStrictEqual(m.segmentBadge(["Mainboard SME All"]), { board: "", exchange: "" });
  assert.deepStrictEqual(m.segmentBadge(["SME Mainboard"]), { board: "", exchange: "" });
  assert.deepStrictEqual(m.segmentBadge(["Current SME IPO", "Oravel Stays (OYO IPO) Current SME IPO"]), { board: "", exchange: "" });
  assert.deepStrictEqual(m.segmentBadge(["SME Solutions", "Mainboard Live"], "SME Solutions"), { board: "Mainboard", exchange: "" });
  assert.deepStrictEqual(m.segmentBadge(["BSE, NSE", "Mainboard"]), { board: "Mainboard", exchange: "BSE, NSE" });
  assert.deepStrictEqual(m.segmentBadge([]), { board: "", exchange: "" });
  assert.deepStrictEqual(m.segmentBadge(null), { board: "", exchange: "" });
});

test("service: the board comes from the list page alone — exactly one request, no detail page is opened", async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url); return { ok: true, text: async () => page(card("oyo-ipo", "Oravel Stays (OYO IPO)", "Mainboard Live") + card("tiny-ipo", "Tiny Co", "NSE SME Live"), `<footer><a href="/ipo/oyo-ipo">Oravel Stays (OYO IPO)</a><a href="/sme-ipo/current-ipo">Current SME IPO</a></footer>`) }; };
  const svc = m.createService({ db: { list: async () => [] }, settings: { get: () => [] }, fetchImpl, now: () => NOW });
  const out = await svc.list();
  assert.strictEqual(urls.length, 1, "list() reads the list page only");
  assert.ok(!urls.some(u => /\/ipo\/(?:oyo|tiny)/.test(u)), "no per-card detail request");
  assert.strictEqual(out.rows.find(r => r.slug === "oyo-ipo").board, "Mainboard");
  assert.strictEqual(out.rows.find(r => r.slug === "oyo-ipo").isSme, false);
  assert.strictEqual(out.rows.find(r => r.slug === "tiny-ipo").board, "SME");
  assert.strictEqual(out.rows.find(r => r.slug === "tiny-ipo").isSme, true);
});

test("a card with no badge borrows the board of the IPO already saved in My IPOs, never a guess", async () => {
  const mk = (saved) => m.createService({
    db: { list: async () => saved }, settings: { get: () => [] }, now: () => NOW,
    fetchImpl: async () => ({ ok: true, text: async () => page(card("q-ipo", "Q Co", "Live")) })
  });
  assert.strictEqual((await mk([]).list()).rows[0].board, "");
  const withSaved = await mk([{ ipoId: "i9", name: "Q Co", marketId: "q-ipo", board: "SME" }]).list();
  assert.deepStrictEqual([withSaved.rows[0].board, withSaved.rows[0].isSme], ["SME", true]);
});

test("the shared fixture page keeps its boards", () => {
  const rows = m.parseListPage(fx.homePage(), NOW, []);
  const by = (s) => rows.find(r => r.slug === s);
  assert.strictEqual(by("hd-fire-protect-ipo").board, "Mainboard");
  assert.strictEqual(by("vaibhav-vyapaar-ipo").board, "SME");
  assert.strictEqual(by("jio-platforms-ipo").board, "Mainboard");
});
