// ============================================================================
// renderer/core/calendar-model.js
// Pure logic of the IPO "Calendar" tab (views/ipo/calendar.js): filtering, grouping by day,
// the month grid and the counts. No DOM, no storage, no imports — so it can be unit-tested.
//
// Event shape (from the main process, services/ipo-calendar.js):
//   { id, date:"YYYY-MM-DD", kind:"open|closing|allotment|listing|listed|other|holiday",
//     name, slug, board:"Mainboard|SME|", exchange, label, estimated, existingIpoId }
// ============================================================================

export const KINDS = [
  { key: "open",      label: "Opens",     plural: "Open" },
  { key: "closing",   label: "Closes",    plural: "Closing" },
  { key: "allotment", label: "Allotment", plural: "Allotment" },
  { key: "listing",   label: "Listing",   plural: "Listing" },
  { key: "listed",    label: "Listed",    plural: "Listed" }
];
export const KIND_KEYS = KINDS.map(k => k.key);
const KIND_ORDER = { holiday: -1, open: 0, closing: 1, allotment: 2, listing: 3, listed: 4, other: 5 };
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (n) => String(n).padStart(2, "0");

const isISO = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const utc = (iso) => new Date(iso + "T00:00:00Z");
export const addDays = (iso, n) => { const t = utc(iso); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const todayOf = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
// 0 = Monday … 6 = Sunday
const mondayIndex = (iso) => (utc(iso).getUTCDay() + 6) % 7;

/** "Tue, 8 Dec 2026" */
export const dayLabel = (iso) => isISO(iso) ? `${WEEKDAYS[utc(iso).getUTCDay()]}, ${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : "";
/** "Today" / "Tomorrow" / "Yesterday" / "" */
export const relativeLabel = (iso, today) => !isISO(iso) || !isISO(today) ? "" : iso === today ? "Today" : iso === addDays(today, 1) ? "Tomorrow" : iso === addDays(today, -1) ? "Yesterday" : "";

export const kindMeta = (key) => KINDS.find(k => k.key === key) || { key: "other", label: "Event", plural: "Other" };

/** A stale / hand-edited saved list falls back to "everything shown". Returns the kinds that are switched OFF. */
export const cleanHiddenKinds = (v) => Array.isArray(v) ? [...new Set(v.filter(k => KIND_KEYS.includes(k)))] : [];

const isIpo = (e) => e && e.kind !== "holiday";

/**
 * Filters + sorts. `f` = { q: lower-cased search, board: "all|main|sme", hidden: [kind keys switched off], mine: bool }.
 * IPO events pass every filter; market holidays are context, so they are kept unless a search or the optional own-only filter (not used on this site) is active.
 */
export function filterEvents(events, f = {}) {
  const q = String(f.q || "").trim().toLowerCase();
  const hidden = new Set(f.hidden || []);
  const out = (events || []).filter(e => {
    if (!e || !isISO(e.date)) return false;
    if (!isIpo(e)) return !q && !f.mine;
    if (f.board === "main" && e.board !== "Mainboard") return false;
    if (f.board === "sme" && e.board !== "SME") return false;
    if (hidden.has(e.kind)) return false;
    if (f.mine && !e.existingIpoId) return false;
    if (q && !String(e.name || "").toLowerCase().includes(q)) return false;
    return true;
  });
  return out.sort((a, b) => a.date.localeCompare(b.date) || (KIND_ORDER[a.kind] ?? 5) - (KIND_ORDER[b.kind] ?? 5) || String(a.name || a.label || "").localeCompare(String(b.name || b.label || "")));
}

/** Header counts, like the page's "All / Mainboard / SME" — IPO events only. */
export function countBoards(events) {
  const c = { all: 0, main: 0, sme: 0 };
  for (const e of events || []) { if (!isIpo(e)) continue; c.all++; if (e.board === "Mainboard") c.main++; else if (e.board === "SME") c.sme++; }
  return c;
}

/** Sorted events -> [{ date, holiday: "label"|"", events: [IPO events] }], ascending, one entry per day that has anything. */
export function groupByDay(events) {
  const by = new Map();
  for (const e of events || []) {
    if (!e || !isISO(e.date)) continue;
    let d = by.get(e.date); if (!d) { d = { date: e.date, holiday: "", events: [] }; by.set(e.date, d); }
    if (e.kind === "holiday") d.holiday = e.label || "Market holiday"; else d.events.push(e);
  }
  return [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Per-kind counts of one day's events: [{ kind, count }] in the fixed kind order. */
export function kindCounts(events) {
  const n = {};
  for (const e of events || []) if (isIpo(e)) n[e.kind] = (n[e.kind] || 0) + 1;
  return Object.keys(n).sort((a, b) => (KIND_ORDER[a] ?? 5) - (KIND_ORDER[b] ?? 5)).map(kind => ({ kind, count: n[kind] }));
}

/**
 * Month grid: Monday-first weeks from the week of the first day to the week of the last day (at most `maxWeeks`).
 * -> { weeks: [[cell × 7]], from, to } with cell = { date, day, month, firstOfMonth, today, weekend, holiday, events, outside }
 * `outside` marks days with no data window around them (kept as plain cells so the grid stays rectangular).
 */
export function monthGrid(events, today, maxWeeks = 10) {
  const days = groupByDay(events);
  const dates = days.map(d => d.date);
  if (today && isISO(today)) dates.push(today);
  if (!dates.length) return { weeks: [], from: "", to: "" };
  dates.sort();
  let first = dates[0], last = dates[dates.length - 1];
  first = addDays(first, -mondayIndex(first));
  last = addDays(last, 6 - mondayIndex(last));
  const cap = addDays(first, maxWeeks * 7 - 1);
  if (last > cap) last = cap;
  const byDate = new Map(days.map(d => [d.date, d]));
  const weeks = [];
  for (let start = first; start <= last; start = addDays(start, 7)) {
    const row = [];
    for (let i = 0; i < 7; i++) {
      const date = addDays(start, i), d = byDate.get(date);
      row.push({
        date, day: +date.slice(8, 10), month: MONTHS[+date.slice(5, 7) - 1], firstOfMonth: date.slice(8, 10) === "01",
        today: date === today, weekend: i >= 5, holiday: d ? d.holiday : "", events: d ? d.events : [], outside: !d
      });
    }
    weeks.push(row);
  }
  return { weeks, from: first, to: last };
}

/** The day a month grid should open on: the selected day if still shown, else today, else the first day that has events. */
export function pickDay(events, selected, today) {
  const days = groupByDay(events);
  if (selected && days.some(d => d.date === selected)) return selected;
  if (today && days.some(d => d.date === today)) return today;
  const next = days.find(d => today && d.date >= today && d.events.length);
  return (next || days.find(d => d.events.length) || days[0] || {}).date || "";
}
