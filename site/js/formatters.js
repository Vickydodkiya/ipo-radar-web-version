// ============================================================================
// renderer/core/formatters.js
// Currency (INR w/ Indian grouping), dates, percentages, masking.
// One place to change locale/currency later.
// ============================================================================

const INR = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", maximumFractionDigits: 0
});
const INR_DECIMAL = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", maximumFractionDigits: 2
});
const NUM_IN = new Intl.NumberFormat("en-IN");
const NUM_IN_0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

export const fmt = {
  inr(v)         { return INR.format(Number(v) || 0); },
  inrPrecise(v)  { return INR_DECIMAL.format(Number(v) || 0); },
  num(v)         { return NUM_IN.format(Number(v) || 0); },
  pct(v, d = 1)  { const n = Number(v) || 0; return n.toFixed(d) + "%"; },

  // Accounting style for the period / cohort tables ONLY (₹ lives in the column
  // header): Indian digit grouping, negatives in brackets "(12,500)", and a
  // null / missing value as an em dash — never a fake 0.
  acct(v, d = 0) {
    if (v == null || v === "" || !Number.isFinite(Number(v))) return "—";
    const n = Number(v);
    const body = (d > 0
      ? new Intl.NumberFormat("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d })
      : NUM_IN_0).format(Math.abs(n));
    // a value that rounds to zero prints as plain 0, not "(0)"
    return (n < 0 && Number(body.replace(/,/g, "")) !== 0) ? `(${body})` : body;
  },
  // Weighted-return style: 2 dp, negatives in brackets, null → "—" (R7).
  acctPct(v, d = 2) {
    if (v == null || !Number.isFinite(Number(v))) return "—";
    const n = Number(v);
    const body = Math.abs(n).toFixed(d);
    return (n < 0 && Number(body) !== 0) ? `(${body}%)` : `${body}%`;
  },

  date(v) {
    if (!v) return "-";
    const d = typeof v === "string" ? new Date(v) : v;
    if (isNaN(d)) return String(v);
    return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  },
  dateTime(v) {
    if (!v) return "-";
    const d = typeof v === "string" ? new Date(v) : v;
    if (isNaN(d)) return String(v);
    return d.toLocaleString("en-IN", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit"
    });
  },

  pan(v) {
    const s = String(v || "").toUpperCase();
    return s.length === 10 ? s.replace(/^(.{5})(.{4})(.)$/, "$1 $2 $3") : s;
  },
  mobile(v) {
    const s = String(v || "").replace(/\D/g, "");
    if (s.length === 10) return s.replace(/^(\d{5})(\d{5})$/, "$1 $2");
    return s;
  },
  masked(v, keepLast = 4) {
    const s = String(v || "");
    if (s.length <= keepLast) return s;
    return "•".repeat(s.length - keepLast) + s.slice(-keepLast);
  }
};
