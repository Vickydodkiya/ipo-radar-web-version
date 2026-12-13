// ============================================================================
// scraper/config/market-urls.js
//
// >>> THE ONE FILE TO EDIT WHEN THE MARKET-DATA PAGES CHANGE <<<
//
// The wording and layout rules for the pages the "Live market", "GMP Board" and
// "Calendar" tabs are built from. The ADDRESSES themselves are not in this
// repository: they come from scraper/config/sources.js (the IPO_SOURCES secret).
// None of this is ever shown on the site.
//
//   1. URLS      – the page templates. {slug} is the IPO's page slug,
//                  e.g. "jio-platforms-ipo".
//   2. LABELS    – the wording printed next to each value. If a label is
//                  renamed, add the new wording to the matching list; every
//                  alias is tried, case-insensitively.
//   3. CATEGORY_PATTERNS – how investor-category names map onto the app's keys.
//   4. TUNING    – cache times, time-outs, filters.
//
// The pages are plain server-rendered HTML, so the app reads the same pages you
// would see in a browser. Be polite: keep the cache times reasonable and check
// the site's terms before heavy use. Third-party ad / analytics calls are
// deliberately NOT used.
// ============================================================================

const SRC = require("./sources");          // the addresses (kept out of the repository)
const SITE = SRC.site;
const escRx = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SITE_HOST = escRx(new URL(SITE).host.replace(/^www\./, ""));

const URLS = {
  SITE,

  // ---- List pages (each is scanned for IPO cards) ---------------------------
  // The home page carries Mainboard + SME, current / upcoming / recently listed.
  // Add more pages here if you want a wider list; duplicates are merged.
  LIST_PAGES: [
    `${SITE}/`
  ],

  // ---- Per-IPO pages --------------------------------------------------------
  DETAIL_PAGE:       `${SITE}/ipo/{slug}`,               // details, dates, lots, reservation, valuation, financials, company
  SUBSCRIPTION_PAGE: `${SITE}/ipo-subscription/{slug}`,  // live + day-wise subscription
  GMP_PAGE:          `${SITE}/ipo-gmp/{slug}`,           // GMP history

  // A link that looks like an IPO card on a list page. The capture group MUST be the slug.
  CARD_LINK_PATTERNS: [
    `href="(?:https?://(?:www\\.)?${SITE_HOST})?/(?:ipo|sme-ipo)/([a-z0-9][a-z0-9-]*)/?"`
  ],

  // Links that match the pattern above but are NOT an IPO — filter / category tabs
  // ("Current", "Upcoming", "Listed", "Mainboard", "SME", "All" …). Matched against the slug.
  NOT_AN_IPO: String.raw`^(?:ipo|sme|sme-ipo|mainboard|main|all|current|upcoming|listed|closed|open|live|recent|calendar|list|gmp|subscription|allotment|buyback|news|blog|ipo-list)(?:-(?:ipo|ipos|list))?$`
};

// Fill {slug} (and any other {token}) in a URL template.
function url(template, vars = {}) {
  return String(template).replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(vars[k] == null ? "" : vars[k]));
}

// ---------------------------------------------------------------------------
// LABELS — printed wording -> app data point.
// A line/cell whose text EQUALS the alias (ignoring case, brackets and a
// trailing colon) is the label; the value is the rest of the line or the next line.
// ---------------------------------------------------------------------------
const LABELS = {
  // IPO details table
  priceBand:      ["Issue price", "Price band", "Offer price"],
  lotSize:        ["Lot size"],
  faceValue:      ["Face value"],
  issueSize:      ["Total issue size", "Issue size"],
  freshIssue:     ["Fresh issue", "Fresh issue size"],
  offerForSale:   ["Offer for sale", "Offer for sale (OFS)"],
  retailPortion:  ["Retail portion", "Retail quota"],
  listingAt:      ["Listing at", "Listing on", "Exchange"],
  registrar:      ["Registrar"],
  leadManagers:   ["Lead managers", "Lead manager", "Book running lead manager"],
  issueType:      ["Issue type", "Type of issue"],
  minInvestment:  ["Minimum investment", "Minimum application", "Min investment"],
  drhpApproved:   ["DRHP approved by SEBI", "SEBI approval"],
  promoterPre:    ["Pre-issue holding", "Promoter holding pre"],
  promoterPost:   ["Post-issue holding", "Promoter holding post"],
  incorporated:   ["Incorporation year", "Incorporated"],
  employees:      ["Employees"],
  ipoDates:       ["IPO dates", "Offer date"],

  // timeline
  // Full labels only: a bare "Listing" / "Opens" would match unrelated lines. The short
  // wording used by the page's own timeline widget is handled in market-data.js (TIMELINE_LABELS).
  openDate:       ["Open date", "IPO open date", "Opening date", "Bidding opens"],
  closeDate:      ["Close date", "IPO close date", "Closing date", "Bidding closes"],
  allotmentDate:  ["Allotment date", "Basis of allotment", "Allotment finalisation"],
  refundDate:     ["Refund date", "Initiation of refunds", "Refund initiation"],
  creditDate:     ["Credit of shares", "Credit date", "Demat credit", "Credit of shares to demat"],
  listingDate:    ["Listing date", "IPO listing date"],
  anchorDate:     ["Anchor date", "Anchor bidding date"],

  // after listing
  listingPrice:   ["Listing price", "List price", "Listing day price", "Listing open"],
  closingDayPrice:["Listing day close", "Day-1 close"],
  lastClose:      ["Last closing", "Last close", "Closing price"],
  listingGain:    ["Listing gain", "Listing gain %"],
  high52:         ["52 week high", "52-week high"],
  low52:          ["52 week low", "52-week low"],

  // GMP panel
  gmpToday:       ["GMP today", "Current GMP", "Last recorded GMP", "GMP"],
  gmpUpdated:     ["Last updated"],

  // valuation block (the label itself says Pre / Post IPO)
  eps:            ["EPS"],
  pe:             ["P/E", "PE ratio"],
  pb:             ["P/B", "Price / Book", "Price/Book", "Price to book"],
  ronw:           ["RoNW"],
  roe:            ["ROE"],
  roce:           ["ROCE"],
  patMargin:      ["PAT margin"],
  marketCap:      ["Market cap", "Market capitalisation"],
  debtEquity:     ["Debt/Equity", "Debt to equity"]
};

// Investor-category wording -> app key. First matching pattern wins, so the
// more specific ones (bHNI / sHNI) come before the general NII one.
// Patterns run against the lower-cased label, brackets included.
const CATEGORY_PATTERNS = [
  ["bhni",        /(?:^|\b)b[\s-]?(?:hni|nii)s?\b|big\s+hni/],
  ["shni",        /(?:^|\b)s[\s-]?(?:hni|nii)s?\b|small\s+hni/],
  ["qib",         /\bqibs?\b|qualified\s+institutional/],
  ["nii",         /\bniis?\b|non[-\s]?institutional|^hni\b/],
  ["retail",      /\bretail\b|\brii/],
  ["employee",    /\bemployees?\b/],
  ["shareholder", /\bshare\s?holders?\b/],
  ["anchor",      /\banchor\b/],
  ["marketMaker", /market\s+maker/],
  ["total",       /^total\b/]
];

// Financial statement row labels -> app key (any other numeric row is kept under its own label).
const FINANCIAL_ROWS = {
  assets:     ["Assets", "Total assets"],
  revenue:    ["Revenue", "Total income", "Revenue from operations", "Total revenue"],
  pat:        ["Profit after tax", "PAT", "Net profit"],
  netWorth:   ["Net worth"],
  reserves:   ["Reserves & surplus", "Reserves and surplus"],
  borrowing:  ["Total borrowing", "Borrowings"],
  ebitda:     ["EBITDA"]
};

const TUNING = {
  LIST_CACHE_MS:   5 * 60 * 1000,
  DETAIL_CACHE_MS: 2 * 60 * 1000,
  TIMEOUT_MS:      20000,
  USER_AGENT: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36",
  // Folder name (under the app's data dir) where the raw HTML of a page is
  // saved when parsing finds almost nothing, so a layout change can be diagnosed.
  DEBUG_DIR_NAME: "market-debug",
  // A detail page with fewer recognised fields than this is reported as
  // "layout may have changed".
  MIN_FIELDS_OK: 4,
  // The live list shows ONLY IPOs whose open + close dates are announced.
  // "Coming soon" / TBA cards are dropped. Set to false to also hide IPOs whose
  // dates are flagged tentative.
  INCLUDE_TENTATIVE: true,
  // Longest GMP history (observations) kept in the saved snapshot.
  MAX_GMP_OBS: 300
};

// ---------------------------------------------------------------------------
// GMP_FALLBACK — the BACKUP grey-market-premium source.
// Used ONLY for the GMP figure: when the primary feed (above) prints no GMP for an
// IPO, or its GMP page fails, the premium is read from this public table instead.
// It also feeds the "GMP Board" page. Nothing else is ever taken from it, and it can
// never overwrite a GMP the primary feed did provide.
//   PAGES  – tried in order until one yields rows
//   COLUMNS– header wording -> field (first matching alias wins; case-insensitive)
// ---------------------------------------------------------------------------
const GMP_FALLBACK = {
  PAGES: [SRC.gmp],
  CACHE_MS:     3 * 60 * 1000,       // reuse a good download this long
  FAIL_HOLD_MS: 60 * 1000,           // after a failure, don't hit the site again (unless the user presses Refresh)
  TIMEOUT_MS:   12000,
  MIN_ROWS_OK:  1,
  DEBUG_DIR_NAME: "market-debug",
  COLUMNS: {
    name:      [/^name\b/, /^ipo\b/, /^company\b/],
    gmp:       [/^gmp\b/, /^premium\b/],
    rating:    [/^rating\b/, /^fire\b/],
    sub:       [/^sub\b/, /^subscri/],
    price:     [/^price\b/, /^issue price\b/],
    size:      [/size\b/],
    lot:       [/^lot\b/],
    open:      [/^open\b/],
    close:     [/^close\b/],
    allotment: [/^boa\b/, /^allot/],
    listing:   [/^listing\b/, /^list\b/],
    updated:   [/^updated/, /^last updated/],
    anchor:    [/^anchor\b/]
  },
  // Used when the page has no recognisable header row (observed column order).
  DEFAULT_ORDER: ["name", "gmp", "rating", "sub", "price", "size", "lot", "open", "close", "allotment", "listing", "updated", "anchor"],
  // Status letters printed after the name ("Mehta Hitech IPOU").
  BADGES: { U: "Upcoming", O: "Open", C: "Closed", CT: "Open", LT: "Allotted", LP: "Listed", LN: "Listed", L: "Listed" }
};

// ---------------------------------------------------------------------------
// IPO_CALENDAR — the IPO event calendar ("Calendar" tab of the IPO screen).
// One public page lists, day by day, which IPOs OPEN, CLOSE, get their ALLOTMENT, LIST (or are
// already LISTED) plus exchange holidays. Read-only: nothing is ever written to My IPOs.
//   PAGE        – the calendar page
//   KINDS       – the status word printed on an entry -> the app's event kind (anything else becomes kind "other")
//   MIN_EVENTS_OK – fewer recognised IPO events than this = "layout may have changed" -> the calendar is
//                   built from the Live market list instead (allotment / listing dates are then estimates)
//   DERIVE_*    – how many days before / after today that fallback calendar covers
// ---------------------------------------------------------------------------
const IPO_CALENDAR = {
  PAGE: `${SITE}/ipo-event-calendar`,
  CACHE_MS:     10 * 60 * 1000,      // reuse a good download this long
  FAIL_HOLD_MS: 60 * 1000,           // after a failure, don't hit the site again (unless the user presses Refresh)
  TIMEOUT_MS:   12000,
  MIN_EVENTS_OK: 1,
  DERIVE_BEFORE_DAYS: 2,
  DERIVE_AFTER_DAYS: 21,
  KINDS: { OPEN: "open", OPENS: "open", OPENING: "open", CLOSING: "closing", CLOSE: "closing", CLOSES: "closing", ALLOTMENT: "allotment", LISTING: "listing", LISTED: "listed" }
};

// ---------------------------------------------------------------------------
// EXCHANGE_HOLIDAYS — the stock exchange's own trading-holiday calendar.
// The app syncs it into the database (collection `exchange_holidays`) and uses it
// for every "next working day" calculation (refund / credit / listing dates).
//   PAGE – the public calendar page (also used to obtain the session cookie the API needs)
//   API  – the JSON feed behind that page
// ---------------------------------------------------------------------------
const EXCHANGE_HOLIDAYS = {
  PAGE: SRC.holidayPage,
  API:  SRC.holidayApi,
  // Segment keys of the JSON feed to read, first one present wins. "CM" = capital market (equities).
  SEGMENTS: ["CM"],
  EXCHANGE: "NSE",
  // Re-sync automatically when the saved calendar is older than this (days) or does not cover the current year.
  STALE_DAYS: 7,
  TIMEOUT_MS: 20000
};

module.exports = { URLS, LABELS, CATEGORY_PATTERNS, FINANCIAL_ROWS, TUNING, GMP_FALLBACK, IPO_CALENDAR, EXCHANGE_HOLIDAYS, url };
