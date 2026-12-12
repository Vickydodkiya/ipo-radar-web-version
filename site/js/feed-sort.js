// ============================================================================
// renderer/core/feed-sort.js
// One sort for every IPO feed list (Live market cards and the GMP tab), so both
// offer the same choices and order rows the same way.
//
//   * rows with no value for the chosen key ALWAYS sort last — also when reversed
//   * ties (and rows with no value) fall back to status order, then to the order they arrived in
//   * pure: no DOM, no storage — the views remember the chosen key themselves
//
// Row shapes it understands:
//   Live market card  { status, name, openDate, listingDate, gmpAmount, gmpPercent, expectedProfit, subscription }
//   GMP tab row       { status, name, openDate, listingDate, gmp,       gmpPercent, perLot,         subscription }
// ============================================================================

const STATUS_RANK = { Open: 0, Upcoming: 1, Closed: 2, Allotted: 3, Listed: 4 };
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const hasGmp = (r) => (r.gmp !== undefined ? num(r.gmp) !== null : !!(r.gmpAmount || r.gmpPercent));
const str = (v) => (typeof v === "string" && v ? v : null);

// value(row) -> number | string | null (null = "no value", sorts last); dir = natural direction
const SORTERS = {
  status:  { dir: "asc",  label: "Status — open first",          value: (r) => (r.status in STATUS_RANK ? STATUS_RANK[r.status] : 9) },
  gmpPct:  { dir: "desc", label: "GMP % — high to low",          value: (r) => (hasGmp(r) ? num(r.gmpPercent) : null) },
  gmp:     { dir: "desc", label: "GMP ₹ — high to low",          value: (r) => (hasGmp(r) ? num(r.gmp !== undefined ? r.gmp : r.gmpAmount) : null) },
  perLot:  { dir: "desc", label: "Profit per lot — high to low", value: (r) => (hasGmp(r) ? num(r.perLot !== undefined ? r.perLot : r.expectedProfit) : null) },
  sub:     { dir: "desc", label: "Subscription — high to low",   value: (r) => { const n = num(r.subscription); return n && n > 0 ? n : null; } },
  open:    { dir: "asc",  label: "Opening date — soonest first", value: (r) => str(r.openDate) },
  listing: { dir: "asc",  label: "Listing date — soonest first", value: (r) => str(r.listingDate) },
  name:    { dir: "asc",  label: "Name — A to Z",                value: (r) => str(r.name && String(r.name).toLowerCase()) }
};

export const FEED_SORTS = Object.entries(SORTERS).map(([key, s]) => ({ key, label: s.label }));
export const FEED_SORT_KEYS = Object.keys(SORTERS);

// Same tie-break the feed itself uses: coming/open issues soonest first, finished ones newest first.
function statusTie(a, b) {
  const live = a.status === "Open" || a.status === "Upcoming";
  const d = String(a.openDate || "").localeCompare(String(b.openDate || ""));
  return (live ? d : -d) || String(a.name || "").localeCompare(String(b.name || ""));
}

export function sortFeedRows(rows, key = "status", reverse = false) {
  const def = SORTERS[key] || SORTERS.status;
  const sign = (def.dir === "desc" ? -1 : 1) * (reverse ? -1 : 1);
  // Equal rows (and rows with no value) fall back to status order, then to the order they arrived in.
  const rank = (r) => (r.status in STATUS_RANK ? STATUS_RANK[r.status] : 9);
  const tie = (x, y) => (key === "status" ? 0 : rank(x.r) - rank(y.r)) || statusTie(x.r, y.r) || x.i - y.i;
  return (rows || []).map((r, i) => ({ r, i, v: def.value(r) })).sort((a, b) => {
    const am = a.v === null || a.v === undefined, bm = b.v === null || b.v === undefined;
    if (am || bm) return am && bm ? tie(a, b) : am ? 1 : -1;                  // no value -> last, whichever way round
    const c = typeof a.v === "string" ? a.v.localeCompare(b.v) : a.v - b.v;
    return c * sign || tie(a, b);
  }).map((x) => x.r);
}
