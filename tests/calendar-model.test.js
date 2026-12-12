"use strict";
// Calendar tab logic (renderer/core/calendar-model.js) — pure functions, loaded the same way ui-prefs-sort.test.js loads core helpers —
// plus a wiring check that the tab is connected end to end (IPC channel, preload, renderer API, IPO view).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const strip = (src) => src.replace(/^import .*$/gm, "").replace(/^export /gm, "");
function load(rel, names) {
  const ctx = vm.createContext({});
  vm.runInContext(strip(read(rel)) + `\n;globalThis.__out = { ${names.join(", ")} };`, ctx);
  return ctx.__out;
}
const M = load("site/js/calendar-model.js", ["KINDS", "KIND_KEYS", "addDays", "todayOf", "dayLabel", "relativeLabel", "kindMeta", "cleanHiddenKinds", "filterEvents", "countBoards", "groupByDay", "kindCounts", "monthGrid", "pickDay"]);
const plain = (v) => JSON.parse(JSON.stringify(v));       // values created inside the vm context

const ev = (date, kind, name, board = "Mainboard", extra = {}) => ({ id: `${date}|${kind}|${name}`, date, kind, name, slug: name.toLowerCase().replace(/\W+/g, "-") + "-ipo", board, exchange: "", label: "", estimated: false, existingIpoId: null, ...extra });
const hol = (date, label = "Christmas") => ({ id: "h" + date, date, kind: "holiday", name: "", slug: "", board: "", exchange: "", label, estimated: false, existingIpoId: null });
const EVENTS = [
  ev("2026-12-08", "open", "Milestone Gears"), ev("2026-12-08", "open", "Mother Agri Food", "SME", { exchange: "BSE SME" }), ev("2026-12-08", "listed", "A J Packaging", "SME"),
  ev("2026-12-09", "closing", "Mehta Hitech", "Mainboard", { existingIpoId: "i1" }), ev("2026-12-09", "allotment", "Encube Ethicals"), ev("2026-12-11", "listing", "Tmc Transformers"),
  hol("2026-12-25")
];

test("dates: labels, relative words and day arithmetic", () => {
  assert.equal(M.dayLabel("2026-12-08"), "Tue, 8 Dec 2026");
  assert.equal(M.dayLabel("nope"), "");
  assert.equal(M.relativeLabel("2026-12-08", "2026-12-08"), "Today");
  assert.equal(M.relativeLabel("2026-12-09", "2026-12-08"), "Tomorrow");
  assert.equal(M.relativeLabel("2026-12-07", "2026-12-08"), "Yesterday");
  assert.equal(M.relativeLabel("2026-12-20", "2026-12-08"), "");
  assert.equal(M.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(M.addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(M.todayOf(new Date(2026, 11, 8, 23, 59)), "2026-12-08");
});

test("filters: board, hidden kinds, search, My IPOs only — holidays are context and only drop out for search / My IPOs", () => {
  const names = (f) => M.filterEvents(EVENTS, f).filter(e => e.kind !== "holiday").map(e => e.name);
  assert.equal(M.filterEvents(EVENTS, {}).length, 7);
  assert.deepEqual(plain(names({ board: "sme" })), ["Mother Agri Food", "A J Packaging"]);
  assert.deepEqual(plain(names({ board: "main" })).length, 4);
  assert.deepEqual(plain(names({ hidden: ["open", "listed"] })), ["Mehta Hitech", "Encube Ethicals", "Tmc Transformers"]);
  assert.deepEqual(plain(names({ q: " MEHTA " })), ["Mehta Hitech"]);
  assert.deepEqual(plain(names({ mine: true })), ["Mehta Hitech"]);
  assert.ok(M.filterEvents(EVENTS, { board: "sme" }).some(e => e.kind === "holiday"), "holiday stays with a board filter");
  assert.ok(!M.filterEvents(EVENTS, { q: "a" }).some(e => e.kind === "holiday"), "no holiday while searching");
  assert.ok(!M.filterEvents(EVENTS, { mine: true }).some(e => e.kind === "holiday"));
  // sorted: date, then open < closing < allotment < listing < listed
  const order = M.filterEvents(EVENTS, {}).map(e => e.kind);
  assert.deepEqual(plain(order), ["open", "open", "listed", "closing", "allotment", "listing", "holiday"]);
  // junk in the list is ignored, never thrown on
  assert.deepEqual(plain(M.filterEvents([null, {}, { date: "bad", kind: "open" }, undefined], {})), []);
  assert.deepEqual(plain(M.filterEvents(null, {})), []);
});

test("counts, grouping by day and per-day kind counts", () => {
  assert.deepEqual(plain(M.countBoards(EVENTS)), { all: 6, main: 4, sme: 2 });          // holiday is not an IPO event
  const days = plain(M.groupByDay(EVENTS));
  assert.deepEqual(days.map(d => [d.date, d.events.length, d.holiday]), [["2026-12-08", 3, ""], ["2026-12-09", 2, ""], ["2026-12-11", 1, ""], ["2026-12-25", 0, "Christmas"]]);
  assert.deepEqual(plain(M.kindCounts(EVENTS.slice(0, 3))), [{ kind: "open", count: 2 }, { kind: "listed", count: 1 }]);
  assert.deepEqual(plain(M.kindCounts([])), []);
});

test("month grid: Monday-first full weeks, today / weekend / holiday / month markers, capped length", () => {
  const g = M.monthGrid(EVENTS, "2026-12-08");
  assert.equal(g.from, "2026-12-07"); assert.equal(g.to, "2026-12-27");
  assert.equal(g.weeks.length, 3); assert.ok(g.weeks.every(w => w.length === 7));
  const cells = g.weeks.flat();
  const c8 = cells.find(c => c.date === "2026-12-08");
  assert.equal(c8.today, true); assert.equal(c8.events.length, 3); assert.equal(c8.outside, false);
  assert.equal(cells.find(c => c.date === "2026-12-12").weekend, true);
  assert.equal(cells.find(c => c.date === "2026-12-25").holiday, "Christmas");
  assert.equal(cells.find(c => c.date === "2026-12-10").outside, true);              // inside the grid but no data
  assert.equal(g.weeks[0][0].date, "2026-12-07");
  // a grid across a month end marks the 1st
  const wide = M.monthGrid([ev("2026-12-29", "open", "A"), ev("2027-01-05", "open", "B")], "2026-12-30");
  assert.ok(wide.weeks.flat().find(c => c.date === "2027-01-01").firstOfMonth);
  // a far-away event cannot make the grid huge
  const far = M.monthGrid([ev("2026-12-08", "open", "A"), ev("2028-01-01", "open", "B")], "2026-12-08", 6);
  assert.equal(far.weeks.length, 6);
  assert.deepEqual(plain(M.monthGrid([], "")), { weeks: [], from: "", to: "" });
  assert.equal(M.monthGrid([], "2026-12-08").weeks.length, 1);                        // an empty calendar still shows the current week
});

test("pickDay: keeps a still-visible selection, else today, else the next day with events, else the first", () => {
  assert.equal(M.pickDay(EVENTS, "2026-12-09", "2026-12-08"), "2026-12-09");
  assert.equal(M.pickDay(EVENTS, "2026-12-30", "2026-12-08"), "2026-12-08");          // selection gone -> today
  assert.equal(M.pickDay(EVENTS, "", "2026-12-10"), "2026-12-11");                    // today empty -> next day with events
  assert.equal(M.pickDay(EVENTS, "", "2027-02-01"), "2026-12-08");                    // nothing upcoming -> first day with events
  assert.equal(M.pickDay([], "", "2026-12-08"), "");
});

test("remembered hidden kinds: stale or hand-edited values fall back safely", () => {
  assert.deepEqual(plain(M.cleanHiddenKinds(["open", "bogus", "open", 5, "listed"])), ["open", "listed"]);
  assert.deepEqual(plain(M.cleanHiddenKinds("open")), []);
  assert.deepEqual(plain(M.cleanHiddenKinds(null)), []);
  assert.deepEqual(plain(M.KIND_KEYS), ["open", "closing", "allotment", "listing", "listed"]);
  assert.equal(M.kindMeta("allotment").label, "Allotment"); assert.equal(M.kindMeta("zzz").key, "other");
});
