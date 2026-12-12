// ============================================================================
// main/services/working-days.js
// Exchange working-day arithmetic on ISO dates ("YYYY-MM-DD"), timezone-safe
// (pure UTC calendar maths — a date string never shifts with the machine's TZ).
//
//   isWorkingDay(iso, extra)        Mon–Fri and not an exchange holiday
//   nextWorkingDay(iso, extra)      first working day STRICTLY AFTER `iso`
//   addWorkingDays(iso, n, extra)   n working days after `iso` (n >= 0)
//
// `extra` is an optional array of additional "YYYY-MM-DD" holidays (the app
// setting `market.holidays`). The built-in list lives in
// main/config/market-holidays.js.
// ============================================================================

const { HOLIDAYS } = require("../config/market-holidays");

const BASE = new Set(HOLIDAYS);
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function toUtc(iso) {
  const m = ISO.exec(String(iso || ""));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}
function fromUtc(d) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
const holidaySet = (extra) => (Array.isArray(extra) && extra.length ? new Set([...BASE, ...extra.map(String)]) : BASE);

function isWorkingDay(iso, extra) {
  const d = toUtc(iso);
  if (!d) return false;
  const dow = d.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  return !holidaySet(extra).has(fromUtc(d));
}

// "" when `iso` is not a valid date (callers treat that as "unknown").
function nextWorkingDay(iso, extra) {
  const d = toUtc(iso);
  if (!d) return "";
  const hol = holidaySet(extra);
  for (let i = 0; i < 20; i++) {                    // 20 is a safe upper bound (longest real closure run is ~5 days)
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6 && !hol.has(fromUtc(d))) return fromUtc(d);
  }
  return "";
}

function addWorkingDays(iso, n, extra) {
  let cur = toUtc(iso) ? iso : "";
  for (let i = 0; cur && i < Math.max(0, n | 0); i++) cur = nextWorkingDay(cur, extra);
  return cur;
}

module.exports = { isWorkingDay, nextWorkingDay, addWorkingDays };
