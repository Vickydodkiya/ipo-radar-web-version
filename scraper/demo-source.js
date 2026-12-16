// ============================================================================
// scraper/demo-source.js
//
// An offline stand-in for the three public websites, used by
//     npm run demo        (build + preview the site with sample data, no internet)
//     npm test            (end-to-end test of the whole pipeline)
//
// It serves small HTML / JSON pages in the same shape the real sources print, so the REAL
// parsers in scraper/services run unchanged. The sample IPOs are dated around
// 14 October 2026 (DEMO_NOW) — in the demo the statuses are computed for that day.
// Nothing here is ever used by the scheduled build.
// ============================================================================
"use strict";

const CFG = require("./config/market-urls");
const fx = require("../tests/market-fixtures");

const DEMO_NOW = new Date(2026, 9, 14, 12, 0, 0);          // 14 Oct 2026, 12:00 (local time of the build)

const NAMES = {
  "jio-platforms-ipo": "Jio Platforms", "vaibhav-vyapaar-ipo": "Vaibhav Vyapaar", "hd-fire-protect-ipo": "HD Fire Protect",
  "fusion-cx-ipo": "Fusion CX", "orient-cables-ipo": "Orient Cables", "zeta-foods-ipo": "Zeta Foods", "alpha-metals-ipo": "Alpha Metals"
};
const titleOf = (slug) => NAMES[slug] || String(slug).replace(/-ipo$/, "").split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

// ---- GMP table (investorgain-style report) -------------------------------------------------------------------------
const td = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
const HEAD = ["Name ↑↓", "GMP ↑↓", "Rating", "Sub", "Price (₹)", "IPO Size", "Lot", "Open", "Close", "BoA Dt", "Listing", "Updated-On", "Anchor"];
const gmpReport = () => `<!doctype html><html><body><h1>IPO GMP Live</h1><table>
  <thead><tr>${HEAD.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>
  ${td(['<a href="/gmp/vaibhav-vyapaar-ipo/1/">Vaibhav Vyapaar Ltd. <span>IPO</span><span>O</span></a> <small>SME</small>', "₹12 (22.22%) <br>5 ↓ / 12 ↑", "🔥🔥🔥", "0.19x", "54", "₹42.10 Cr", "2000", "13-Oct GMP: 10", "15-Oct", "16-Oct", "20-Oct", "14-Oct 00:37", ""])}
  ${td(["HD Fire Protect Ltd IPOO", "₹90 (33.21%) 80 ↓ / 90 ↑", "🔥🔥🔥🔥", "4.70x", "271", "₹712.31 Cr", "55", "13-Oct GMP: 85", "15-Oct GMP: 90", "16-Oct", "21-Oct", "14-Oct 00:37", "✅"])}
  ${td(["Fusion CX IPOU", "₹32 (11.07%) 28 ↓ / 32 ↑", "🔥🔥", "-", "289", "₹702 Cr", "51", "14-Oct", "16-Oct", "19-Oct", "22-Oct", "14-Oct 00:37", ""])}
  ${td(["Jio Platforms IPOU", "₹210 (18.77%) 190 ↓ / 210 ↑", "🔥🔥🔥🔥🔥", "-", "1119", "₹27,000 Cr", "13", "21-Oct", "23-Oct", "26-Oct", "29-Oct", "14-Oct 00:37", ""])}
  ${td(["Zeta Foods IPOU", "₹-5 (-2.00%) -5 ↓ / 3 ↑", "🔥", "-", "250", "₹100 Cr", "60", "20-Oct", "22-Oct", "23-Oct", "27-Oct", "14-Oct 00:37", ""])}
  ${td(["Alpha Metals IPOU", "-", "", "-", "100", "₹10 Cr", "100", "21-Oct", "23-Oct", "26-Oct", "28-Oct", "14-Oct 00:37", ""])}
  ${td(["Orient Cables (India) IPOL", "₹148 (54.41%) 148 ↓ / 148 ↑", "🔥🔥🔥", "62x", "272", "₹500 Cr", "55", "25-Sep", "29-Sep", "30-Sep", "3-Oct", "3-Oct 09:37", "✅"])}
  </tbody></table><footer>7 records</footer></body></html>`;

// ---- calendar page ---------------------------------------------------------------------------------------------------
const entry = (slug, name, badge, status) => `<a href="/ipo/${slug}"><span>${name}</span><span>${badge}</span><span>${status}</span></a>`;
const day = (hdr, body) => `<section><div class="h"><h3><span>${hdr}</span></h3><button>Add Reminder</button></div>${body}</section>`;
const calendar = () => `<html><body><nav><a href="/ipo/current-ipo">Current</a></nav><h1>IPO Calendar 2026</h1>
  ${day("Tue, 13 Oct 2026", entry("vaibhav-vyapaar-ipo", "Vaibhav Vyapaar", "NSE SME", "OPEN") + entry("hd-fire-protect-ipo", "HD Fire Protect", "MAINBOARD", "OPEN"))}
  ${day("Wed, 14 Oct 2026", entry("fusion-cx-ipo", "Fusion CX", "MAINBOARD", "OPEN"))}
  ${day("Thu, 15 Oct 2026", entry("vaibhav-vyapaar-ipo", "Vaibhav Vyapaar", "NSE SME", "CLOSING") + entry("hd-fire-protect-ipo", "HD Fire Protect", "MAINBOARD", "CLOSING"))}
  ${day("Fri, 16 Oct 2026", entry("fusion-cx-ipo", "Fusion CX", "MAINBOARD", "CLOSING") + entry("hd-fire-protect-ipo", "HD Fire Protect", "MAINBOARD", "ALLOTMENT"))}
  ${day("Tue, 20 Oct 2026", entry("vaibhav-vyapaar-ipo", "Vaibhav Vyapaar", "NSE SME", "LISTING"))}
  <section><h3>Tue, 20 Oct 2026</h3><div>Market Holiday</div><div>Dussehra</div></section>
  ${day("Wed, 21 Oct 2026", entry("hd-fire-protect-ipo", "HD Fire Protect", "MAINBOARD", "LISTING") + entry("jio-platforms-ipo", "Jio Platforms", "MAINBOARD", "OPEN"))}
  ${day("Fri, 23 Oct 2026", entry("jio-platforms-ipo", "Jio Platforms", "MAINBOARD", "CLOSING"))}
  <footer><a href="/ipo/current-ipo">Current IPO</a></footer></body></html>`;

const holidayFeed = () => JSON.stringify({ CM: [
  { Sr_no: 1, tradingDate: "26-Jan-2026", weekDay: "Monday", description: "Republic Day", morning_session: "", evening_session: "" },
  { Sr_no: 2, tradingDate: "20-Oct-2026", weekDay: "Tuesday", description: "Dussehra", morning_session: "", evening_session: "" },
  { Sr_no: 3, tradingDate: "10-Nov-2026", weekDay: "Tuesday", description: "Diwali Balipratipada", morning_session: "", evening_session: "" },
  { Sr_no: 4, tradingDate: "25-Dec-2026", weekDay: "Friday", description: "Christmas", morning_session: "", evening_session: "" }
] });

// ---- router ------------------------------------------------------------------------------------------------------------
function respond(body, { status = 200 } = {}) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => null, getSetCookie: () => [] }, text: async () => body, json: async () => JSON.parse(body) };
}

async function demoFetch(url) {
  const u = String(url);
  if (u === CFG.EXCHANGE_HOLIDAYS.API) return respond(holidayFeed());
  if (u === CFG.EXCHANGE_HOLIDAYS.PAGE) return respond("<html><body>Holidays</body></html>");
  if (CFG.GMP_FALLBACK.PAGES.includes(u)) return respond(gmpReport());
  if (u === CFG.IPO_CALENDAR.PAGE) return respond(calendar());
  const site = CFG.URLS.SITE;
  if (u === site + "/" || u === site) return respond(fx.homePage());
  let m;
  if ((m = u.match(/\/ipo-subscription\/([a-z0-9-]+)/))) return respond(fx.subscriptionLivePage().replace(/HD Fire Protect/g, titleOf(m[1])));
  if ((m = u.match(/\/ipo-gmp\/([a-z0-9-]+)/))) return respond(fx.gmpPage().replace(/HD Fire Protect/g, titleOf(m[1])));
  if ((m = u.match(/\/ipo\/([a-z0-9-]+)/))) return respond(fx.detailPage().replace(/HD Fire Protect/g, titleOf(m[1])));
  return respond("not found", { status: 404 });
}

module.exports = { demoFetch, DEMO_NOW, titleOf };
