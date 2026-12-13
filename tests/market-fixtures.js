require("./_env");
// Test fixtures for the live-market parser: small HTML pages that mirror the real
// page structure (headings, label/value tables, day-wise tables). Not a test file.

// Real pages wrap every cell's text in <div>/<span> elements inside the <td> — mirror that, it is what broke the first parser.
const tr = (...cells) => `<tr>${cells.map(c => `<td class="px-3"><div class="cell"><span>${c}</span></div></td>`).join("")}</tr>`;
// The same row as a flat tab-joined <td> list (older layout) — kept to prove both shapes parse.
const trPlain = (...cells) => `<tr>${cells.map(c => `<td>${c}</td>`).join("")}</tr>`;
const table = (rows) => `<table><tbody>${rows.join("")}</tbody></table>`;

// ---------------------------------------------------------------------------
// Home page: nav with filter tabs, live / upcoming cards, "coming soon" and TBA cards, a listed card.
// ---------------------------------------------------------------------------
const card = ({ slug, name, dates, tags, price, lot, sub, size, prem, extra = "" }) => `
  <li class="card">
    <a href="/ipo/${slug}"><img src="/logo/${slug}.png" alt="${name} logo"></a>
    <h3><a href="/ipo/${slug}">${name}</a></h3>
    <div class="dates">${dates}</div>
    <div class="tags"><span>${tags}</span></div>
    ${price ? `<div>Offer Price <b>${price}</b></div>` : "<div>Price N/A</div>"}
    ${lot ? `<div>Lot Size <b>${lot}</b></div>` : ""}
    ${sub ? `<div>Subscription <b>${sub}</b></div>` : ""}
    ${size ? `<div>Issue Size <b>${size}</b></div>` : ""}
    ${prem ? `<div>Exp. Premium: <b>${prem}</b></div>` : ""}
    ${extra}
    <a href="/ipo/${slug}">View ${name} IPO</a>
  </li>`;

const homePage = () => `<!doctype html><html><head><title>IPO - Initial Public Offering</title></head><body>
  <nav><a href="/ipo/current-ipo">Current</a><a href="/ipo/upcoming-ipo">Upcoming</a><a href="/ipo/listed-ipo">Listed</a>
       <a href="/sme-ipo/current-ipo">SME Current</a><a href="/ipo">IPO</a></nav>
  <h1>IPO - Initial Public Offering</h1>
  <h2>Today's IPOs</h2>
  <div class="tabs"><a href="/ipo/current-ipo">Current</a> <a href="/ipo/upcoming-ipo">Upcoming</a> <a href="/ipo/listed-ipo">Listed</a></div>
  <ul>
  ${card({ slug: "jio-platforms-ipo", name: "Jio Platforms", dates: "Oct 21, 2026 – Oct 23, 2026", tags: "Mainboard Tentative Dates &amp; Price", price: "₹1065-1119", lot: "13", size: "27,00,00,000 shares(agg. up to ₹[.] Cr)", prem: "₹215 (19%)" })}
  ${card({ slug: "vaibhav-vyapaar-ipo", name: "Vaibhav Vyapaar", dates: "Oct 13, 2026 – Oct 15, 2026", tags: "NSE SME Live", price: "₹51-54", lot: "2000", sub: "0.19x", size: "₹42.1 Cr" })}
  ${card({ slug: "hd-fire-protect-ipo", name: "HD Fire Protect", dates: "Oct 13, 2026 – Oct 15, 2026", tags: "Mainboard Live", price: "₹258-271", lot: "55", sub: "4.70x", size: "₹712.31 Cr", prem: "₹88 (32%)" })}
  ${card({ slug: "fusion-cx-ipo", name: "Fusion CX", dates: "Oct 14, 2026 – Oct 16, 2026", tags: "Mainboard Pre-Apply", price: "₹275-289", lot: "51", size: "₹702 Cr", prem: "₹32 (11%)" })}
  </ul>
  <h2>Coming Soon</h2>
  <ul>
  ${card({ slug: "veritas-finance-ipo", name: "Veritas Finance", dates: "Coming Soon", tags: "BSE, NSE" })}
  ${card({ slug: "sfc-environmental-technologies-ipo", name: "SFC Environmental Technologies", dates: "TBA – TBA", tags: "Mainboard Expected Soon", size: "₹150 Cr fresh + OFS of 1.23 Cr shares" })}
  ${card({ slug: "paras-healthcare-ipo", name: "Paras Healthcare", dates: "TBA – TBA", tags: "Mainboard" })}
  </ul>
  <h2>Recent listings</h2>
  <ul>
  ${card({ slug: "orient-cables-ipo", name: "Orient Cables (India)", dates: "Sep 25, 2026 – Sep 29, 2026", tags: "Mainboard", price: "₹258-272", extra: "<div>Listing Price <b>₹450.0 (Premium of 65.44%)</b></div>" })}
  </ul>
  <footer>Listed IPOs and more</footer>
</body></html>`;

// ---------------------------------------------------------------------------
// Detail page (a live Mainboard IPO) — labels exactly as the real page prints them.
// ---------------------------------------------------------------------------
const gmpRows = [
  ["13 Oct 2026, 9:15 PM", "₹88", "+₹10", "32%", "₹359"],
  ["13 Oct 2026, 11:15 AM", "₹78", "+₹6", "29%", "₹349"],
  ["12 Oct 2026, 8:45 PM", "₹72", "+₹2", "27%", "₹343"],
  ["12 Oct 2026, 11:00 AM", "₹70", "₹0", "26%", "₹341"],
  ["10 Oct 2026, 9:00 AM", "₹60", "−₹10", "22%", "₹331"],
  ["7 Oct 2026, 10:00 AM", "₹70", "—", "26%", "₹341"]
];
const gmpTable = (rows = gmpRows) => table([tr("Date &amp; time", "GMP", "Change", "GMP %", "Indicative price"), ...rows.map(r => tr(...r))]);

const detailPage = ({ withSubscription = true } = {}) => `<!doctype html><html><head>
<title>HD Fire Protect IPO Date, Price, GMP, Review (HD Fire IPO)</title></head><body>
<nav><a href="/ipo">IPO</a> Welcome to Sample IPO</nav>
<h1>HD Fire Protect IPO</h1>
<div>Mainboard · As of 13 Oct 2026, 1:48 PM IST</div>
<section><h3>IPO timeline</h3>
${table([tr("Open Date", "Oct 13, 2026 (Completed)"), tr("Close Date", "Oct 15, 2026 (Upcoming)"), tr("Allotment Date", "Oct 16, 2026 (Upcoming)"), tr("Listing Date", "Oct 21, 2026 (Upcoming)")])}
</section>
<section><h2>HD Fire Protect IPO GMP Today: ₹84</h2>
<p>The grey market premium is unofficial. During the recorded period, HD Fire Protect IPO GMP ranged from ₹15 to ₹84.</p>
<div>Last updated: 13 Oct 2026, 09:15 PM</div></section>
<section><h2>HD Fire Protect IPO Live Subscription Details</h2>
${withSubscription ? table([
  tr("Qualified Institutional Buyers (QIBs)", "1.01x"), tr("Retail Individual Investors (RIIs)", "2.49x"), tr("Non-Institutional Investors (NIIs)", "6.06x"),
  tr("bHNI (&gt;10 Lakhs)", "5.43x"), tr("sHNI (2-10 Lakhs)", "7.32x"), tr("Retail", "2.49x"), tr("Employee", "2.01x"), tr("Total", "2.83x")
]) + `<div>Last updated: 13 Oct 2026, 01:48 PM</div>` : `<p>Subscription data pending</p>`}
</section>
<section><h2>HD Fire Protect IPO Essentials</h2>
${table([tr("IPO Dates", "Oct 13, 2026 – Oct 15, 2026"), tr("Price band", "₹258-271 per equity share"), tr("Minimum Investment", "₹14,905"), tr("Issue size", "₹712.31 Cr"), tr("Lot size", "55"), tr("Allotment Date", "Oct 16, 2026"), tr("Listing", "Oct 21, 2026"), tr("Listing At", "BSE, NSE")])}
</section>
<section><h2>HD Fire Protect IPO Details</h2>
${table([tr("Issue price", "₹258-271 per equity share"), tr("Lot size", "55 shares"), tr("Face value", "₹5 Per Equity Share"), tr("Issue size", "2,62,84,500 shares (agg. up to ₹712.31 Cr)"),
  tr("Total issue size", "2,62,84,500 shares (aggregating up to ₹712.31 crore)"), tr("Offer for sale (OFS)", "2,62,84,500 shares (aggregating up to ₹712.31 crore)"),
  tr("Retail Portion", "35%"), tr("Listing at", "BSE, NSE"), tr("Listing date", "21 Oct 2026"), tr("Registrar", "MUFG Intime India Pvt.Ltd."),
  tr("Lead manager", "Ambit Pvt.Ltd., Anand Rathi Advisors Ltd., IIFL Capital Services Ltd.")])}
<h3>Market Lot Size</h3>
${table([tr("Application", "Lots", "Shares", "Amount"), tr("Retail (min)", "1", "55", "₹14,905"), tr("Retail(max)", "13", "715", "₹1,93,765"), tr("sHNI(min)", "14", "770", "₹2,08,670"), tr("sHNI(max)", "67", "3685", "₹9,98,635"), tr("bHNI(min)", "68", "3740", "₹10,13,540")])}
<h3>HD Fire Protect IPO Documents</h3><a href="/docs/rhp.pdf">RHP</a>
<h3>HD Fire Protect IPO Reservation</h3>
${table([tr("Investor Category", "Shares Offered", "Maximum Allottees"), tr("Anchor Investor Shares Offered", "78,64,008 (29.92%)", ""), tr("QIB Shares Offered", "52,42,672 (19.95%)", ""),
  tr("NII (HNI) Shares Offered", "39,32,005 (14.96%)", ""), tr("bHNI &gt; ₹10L", "26,21,337 (10%)", "3404"), tr("sHNI &lt; ₹10L", "13,10,668 (5%)", "1702"),
  tr("Retail Shares Offered", "91,74,677 (34.91%)", "1,66,812"), tr("Employee Shares Offered", "71,138 (0.27%)", ""), tr("<b>Total Shares Offered</b>", "2,62,84,500 (100%)", "")])}
</section>
<section><h2>HD Fire Protect IPO Analytics</h2>
<h3>HD Fire Protect Valuations</h3>
${table([tr("EPS Pre IPO", "₹6.66/-"), tr("EPS Post IPO", "₹5.45/-"), tr("P/E Pre IPO", "40.69"), tr("P/E Post IPO", "49.72"), tr("ROE", "30.17%"), tr("ROCE", "40.33%"), tr("RoNW", "31.07%"), tr("PAT Margin", "23.12%"), tr("Price / Book", "12.63"), tr("Market Cap", "₹4,748.73 Cr.")])}
</section>
<section><h2>HD Fire Protect Financials( In Crs.)</h2>
${table([tr("", "30-Jun-26", "31-Mar-26", "31-Mar-25", "31-Mar-24"), tr("Assets", "477.60", "432.03", "450.08", "392.63"), tr("Revenue", "114.07", "505.12", "450.68", "392.02"), tr("Profit After Tax", "23.87", "116.79", "109.72", "87.92"), tr("Reserves &amp; Surplus", "309.93", "286.07", "302.59", "332.19")])}
</section>
<section><h2>HD Fire Protect Company &amp; Offer Insights</h2></section>
<section><h2>About HD Fire Protect</h2><p>Founded in 1997, the company makes fire protection products sold in over 90 countries.</p><p>Plants in Jalgaon and Thane, Maharashtra.</p>
<h3>HD Fire Protect Promoter(s)</h3><p>Harish Narshi Dharamshi, Kusum Harish Dharamshi, Miheer Sadanand Ghotikar</p>
${table([tr("Holding", "Percentage"), tr("Pre-Issue Holding", "100%"), tr("Post-Issue Holding", "85%")])}</section>
<section><h2>HD Fire Protect IPO Issue Objectives</h2><p>The IPO is a 100% offer for sale.</p></section>
<h3>HD Fire Protect IPO - Anchor Investors</h3><p>Anchor allocation of ₹213.11 crore from 25 investors at ₹271 was finalised on October 12, 2026.</p>
<section><h2>HD Fire Protect IPO - Peers Comparison</h2>${table([tr("Company", "P/B", "P/E", "RoNW", "Revenue"), tr("Peer One Ltd", "5.2", "31.0", "18.1", "900.5"), tr("Peer Two Ltd", "4.1", "28.4", "14.9", "700.2")])}</section>
<section><h2>HD Fire Protect IPO - Strengths and Risks</h2><h3>Strengths</h3><ul><li>Global presence in 90+ countries</li><li>Wide product range</li></ul>
<h3>Risks</h3><ul><li>Product failure and warranty liability</li><li>Dependence on foreign revenue</li></ul></section>
<section><h2>Contact Information</h2><h3>Contact Details</h3><p>HD Fire Protect Ltd, Plot 5, MIDC, Thane, Maharashtra</p><p>Phone: +91 22 1234 5678</p><p>Email: ipo@hdfire.example</p><p>Website: www.hdfire.example</p>
<h3>Registrar Contact Details</h3><p>Phone: +91 810 811 4949</p><p>Email: hdfire.ipo@registrar.example</p></section>
<section><h2>HD Fire Protect IPO FAQs</h2><h3>HD Fire Protect IPO GMP History</h3>${gmpTable(gmpRows.slice(0, 3))}</section>
<h3>Welcome to Sample IPO (modal)</h3><p>Visit sampleipo.test for more</p>
<footer>© Sample IPO</footer></body></html>`;

// Subscription page — a CLOSED issue with every table (mirrors a real closed IPO).
const subscriptionPage = () => `<!doctype html><html><head><title>Orient Cables IPO Subscription Status</title></head><body>
<h1>Orient Cables (India) IPO Subscription Status</h1>
<h2>Subscription Details (No. of Shares)</h2>
${table([tr("Category", "Offer", "Applied", "Times"), tr("QIBs", "4058825", "782053085", "192.68"), tr("NIIs", "3044118", "371091875", "121.9"), tr("BNIIs (&gt;10L)", "2029412", "263545535", "129.86"),
  tr("SNIIs (&lt;10L)", "1014706", "107546340", "105.99"), tr("Retail", "7102941", "228753635", "32.21"), tr("Total", "14205884", "1381898595", "97.28")])}
<p>Total Applications: 38,57,283 (approx.)</p>
<h2>Application Wise Breakup (Approx.)</h2>
${table([tr("Category", "Reserve", "Applied", "Times"), tr("BNIIs (&gt;10L)", "2,636", "70,717", "26.83"), tr("SNIIs (&lt;10L)", "1,318", "1,35,360", "102.7"), tr("Retail", "1,29,144", "36,50,549", "28.27")])}
<h2>Subscription Details (In Crores)</h2>
${table([tr("Category", "Offered", "Demand", "Times"), tr("QIBs", "110.4", "21271.84", "192.68"), tr("FIIs", "-", "4379.39", "-"), tr("DIIs", "-", "10308.87", "-"), tr("Mutual Funds", "-", "1047.05", "-"), tr("Others", "-", "5536.54", "-"),
  tr("NIIs", "82.8", "10093.7", "121.9"), tr("Retail", "193.2", "6222.1", "32.21"), tr("TOTAL", "386.4", "37587.64", "97.28")])}
<h2>Day-wise Subscription</h2>
${table([tr("As on", "QIB", "NII", "bHNI", "sHNI", "Retail", "Total"),
  tr("Day 1, 25 Sep 2026, 5:00 PM", "0.01x", "3.66x", "2.69x", "5.60x", "2.55x", "2.06x"),
  tr("Day 2, 28 Sep 2026, 5:00 PM", "0.06x", "18.31x", "15.08x", "24.77x", "9.65x", "8.77x"),
  tr("Day 3, 29 Sep 2026, 5:00 PM", "192.68x", "121.90x", "129.86x", "105.99x", "32.21x", "97.28x")])}
<h2>Subscription by Number of Applications</h2>
${table([tr("Category", "Times (by applications)"), tr("bHNI", "26.83x"), tr("sHNI", "102.70x"), tr("Retail", "28.27x")])}
<p>IPO subscription data last updated 29 Sep 2026, 5:57 PM.</p></body></html>`;


// ---------------------------------------------------------------------------
// "Cards" layout — the same facts, but NO <table>/<tr>: every figure is its own <div> inside a card, so the
// label and its numbers arrive on separate text lines. This is the shape that produced the blank
// subscription / reservation / financials screens and the shifted GMP columns.
// ---------------------------------------------------------------------------
const kv = (k, ...vals) => `<div class="kv"><div class="k">${k}</div>${vals.map(v => `<div class="v"><span>${v}</span></div>`).join("")}</div>`;
const cardsPage = () => `<!doctype html><html><head><title>HD Fire Protect IPO Date, Price, GMP, Review</title></head><body>
<nav><a href="/ipo">IPO</a> Welcome to Sample IPO</nav>
<h1>HD Fire Protect IPO</h1>
<section><h3>IPO timeline</h3>
<div class="tl"><div class="step"><div>Open</div><div>13 Oct 2026</div></div><div class="step"><div>Close</div><div>15 Oct 2026</div></div>
<div class="step"><div>Allotment</div><div>16 Oct 2026</div></div><div class="step"><div>Listing</div><div>21 Oct 2026</div></div></div></section>
<section><h2>HD Fire Protect IPO GMP Today: ₹88</h2>
<div class="gmp-head"><div>Date &amp; time</div><div>GMP</div><div>Change</div><div>GMP %</div><div>Indicative price</div></div>
<div class="gmp-row"><div>14 Oct 2026, 2:30 PM IST</div><div>₹88</div><div><svg></svg><span>−₹2</span></div><div>32%</div><div>₹359</div></div>
<div class="gmp-row"><div>14 Oct 2026, 10:15 AM IST</div><div>₹90</div><div><span>+₹8</span></div><div>33%</div><div>₹361</div></div>
<div class="gmp-row"><div>13 Oct 2026, 9:15 PM IST</div><div>₹82</div><div><span>+₹4</span></div><div>30%</div><div>₹353</div></div>
<div class="gmp-row"><div>12 Oct 2026, 11:00 AM IST</div><div>₹78</div><div><span>—</span></div><div>29%</div><div>₹349</div></div>
</section>
<section><h2>HD Fire Protect IPO Live Subscription Details</h2>
<div class="sub">${kv("QIB", "1.01x")}${kv("NII", "6.06x")}${kv("Retail", "2.49x")}${kv("Total", "2.83x")}</div>
<div>Last updated: 14 Oct 2026, 01:48 PM</div></section>
<section><h2>HD Fire Protect IPO Details</h2>
${kv("Price band", "₹258-271 per equity share")}${kv("Lot size", "55 shares")}${kv("Issue size", "₹712.31 Cr")}${kv("Listing at", "BSE, NSE")}${kv("Listing date", "21 Oct 2026")}</section>
<section><h2>HD Fire Protect IPO Reservation</h2>
<div class="row"><div>Category</div><div>Shares offered</div><div>% of issue</div><div>Max allottees</div></div>
<div class="row"><div>Anchor</div><div>78,64,008</div><div>29.92%</div><div>–</div></div>
<div class="row"><div>QIB</div><div>52,42,672</div><div>19.95%</div><div>–</div></div>
<div class="row"><div>NII</div><div>39,32,005</div><div>14.96%</div><div>–</div></div>
<div class="row"><div>Retail</div><div>91,74,677</div><div>34.91%</div><div>1,66,812</div></div>
<div class="row"><div>Total</div><div>2,62,84,500</div><div>100%</div></div></section>
<section><h2>HD Fire Protect Valuations</h2>
${kv("EPS Pre IPO", "₹6.66/-")}${kv("EPS Post IPO", "₹5.45/-")}${kv("P/E Pre IPO", "40.69")}${kv("P/E Post IPO", "49.72")}${kv("Price / Book", "12.63")}${kv("Market Cap", "₹4,748.73 Cr.")}</section>
<section><h2>HD Fire Protect Financials( In Crs.)</h2>
<div class="fin"><div>Period</div><div>Assets</div><div>Revenue</div><div>Profit After Tax</div></div>
<div class="fin"><div>FY 2026</div><div>432.03</div><div>505.12</div><div>116.79</div></div>
<div class="fin"><div>FY 2025</div><div>450.08</div><div>450.68</div><div>109.72</div></div>
<div class="fin"><div>FY 2024</div><div>392.63</div><div>392.02</div><div>87.92</div></div></section>
<section><h2>About HD Fire Protect</h2><p>Founded in 1997. Peer One Ltd listing date 14 Mar 2024 saw a listing gain of 40%.</p></section>
</body></html>`;

// Subscription page of a LIVE issue, no <table>: label and figures in sibling <div>s, "last updated" stamp in IST.
const dv = (...c) => `<div class="r">${c.map(x => `<div><span>${x}</span></div>`).join("")}</div>`;
const subscriptionLivePage = () => `<!doctype html><html><head><title>HD Fire Protect IPO Subscription Status (Live)</title></head><body>
<h1>HD Fire Protect IPO Subscription Status</h1>
<div>Live · last updated 14 Oct 2026, 2:30 PM IST</div>
<h2>HD Fire Protect IPO Live Subscription Details</h2>
<div class="h"><div>Category</div><div>Shares Offered</div><div>Shares Bid For</div><div>Subscription (times)</div></div>
${dv("Qualified Institutional Buyers (QIBs)", "52,42,672", "52,95,100", "1.01x")}
${dv("Non-Institutional Investors (NIIs)", "39,32,005", "2,38,29,300", "6.06x")}
${dv("bNII (bids above ₹10L)", "26,21,337", "1,42,32,100", "5.43x")}
${dv("sNII (bids below ₹10L)", "13,10,668", "95,97,200", "7.32x")}
${dv("Retail Individual Investors (RIIs)", "91,74,677", "2,28,46,950", "2.49x")}
${dv("Employees", "71,138", "1,43,000", "2.01x")}
${dv("Total", "1,84,20,492", "5,21,92,300", "2.83x")}
<h2>HD Fire Protect IPO Day-wise Subscription</h2>
<div class="h"><div>Date</div><div>QIB</div><div>NII</div><div>Retail</div><div>Total</div></div>
${dv("Day 1, 13 Oct 2026, 5:00 PM", "0.00x", "1.20x", "1.10x", "0.80x")}
${dv("Day 2, 14 Oct 2026, 2:30 PM", "1.01x", "6.06x", "2.49x", "2.83x")}
</body></html>`;

const gmpPage = () => `<!doctype html><html><head><title>HD Fire Protect IPO GMP</title></head><body>
<h1>HD Fire Protect IPO GMP</h1><h2>HD Fire Protect IPO GMP trend (day-wise) 17 observations</h2>
${gmpTable([
  ["13 Oct 2026, 9:15 PM", "₹88", "+₹10", "32%", "₹359"], ["13 Oct 2026, 5:03 PM", "₹84", "+₹6", "31%", "₹355"], ["13 Oct 2026, 11:15 AM", "₹78", "+₹6", "29%", "₹349"],
  ["12 Oct 2026, 8:45 PM", "₹72", "+₹2", "27%", "₹343"], ["12 Oct 2026, 11:00 AM", "₹70", "₹0", "26%", "₹341"], ["10 Oct 2026, 9:00 AM", "₹60", "−₹10", "22%", "₹331"], ["7 Oct 2026, 10:00 AM", "₹70", "—", "26%", "₹341"]
])}
<div>Last updated: 13 Oct 2026, 09:15 PM</div></body></html>`;

module.exports = { homePage, detailPage, cardsPage, subscriptionPage, subscriptionLivePage, gmpPage, tr, trPlain, table };
