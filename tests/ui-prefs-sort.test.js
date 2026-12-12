"use strict";
// Remembered UI choices (core/ui-prefs.js) and the shared feed sort (core/feed-sort.js).
// Renderer helpers are ES modules without a package scope, so they are loaded the same way upi.test.js does:
// strip import / export and evaluate in a vm context.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const strip = (src) => src.replace(/^import .*$/gm, "").replace(/^export /gm, "");
function load(rel, names, globals = {}) {
  const ctx = vm.createContext({ ...globals });
  vm.runInContext(strip(read(rel)) + `\n;globalThis.__out = { ${names.join(", ")} };`, ctx);
  return ctx.__out;
}
const memoryStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m }; };

// ---------------------------------------------------------------------------
test("prefs: values round-trip, are namespaced, and invalid / stale values fall back", () => {
  const ls = memoryStore();
  const { prefs } = load("site/js/ui-prefs.js", ["prefs"], { localStorage: ls });
  assert.equal(prefs.get("a.b", "dflt"), "dflt");
  prefs.set("a.b", { key: "listingDate", dir: "desc" });
  assert.equal(JSON.stringify(prefs.get("a.b")), JSON.stringify({ key: "listingDate", dir: "desc" }));
  assert.ok([...ls._m.keys()].every((k) => k.startsWith("ipo.pref.")), "everything is stored under one prefix");
  prefs.set("flag", false); assert.equal(prefs.get("flag", true), false, "false is a real saved value");

  prefs.set("s", "gmpPct");
  assert.equal(prefs.choice("s", ["status", "gmpPct"], "status"), "gmpPct");
  assert.equal(prefs.choice("s", ["status", "name"], "status"), "status", "a value no longer on offer falls back");
  assert.equal(prefs.choice("missing", ["x"], "x"), "x");
  ls.setItem("ipo.pref.bad", "{not json"); assert.equal(prefs.get("bad", 7), 7, "corrupt JSON falls back");
  prefs.remove("a.b"); assert.equal(prefs.get("a.b", null), null);
});

test("prefs: a missing, blocked or full store never throws", () => {
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("quota"); }, removeItem() { throw new Error("denied"); } };
  for (const g of [{}, { localStorage: broken }, { localStorage: null }]) {
    const { prefs } = load("site/js/ui-prefs.js", ["prefs"], g);
    assert.doesNotThrow(() => { prefs.set("k", 1); prefs.remove("k"); });
    assert.equal(prefs.get("k", "d"), "d"); assert.equal(prefs.choice("k", ["a"], "a"), "a");
  }
  // accessing localStorage itself throws (e.g. sandboxed iframe)
  const ctx = vm.createContext({});
  Object.defineProperty(ctx, "localStorage", { get() { throw new Error("SecurityError"); } });
  vm.runInContext(strip(read("site/js/ui-prefs.js")) + "\n;globalThis.__p = prefs;", ctx);
  assert.equal(ctx.__p.get("k", "d"), "d"); assert.doesNotThrow(() => ctx.__p.set("k", 1));
});

// ---------------------------------------------------------------------------
const { sortFeedRows, FEED_SORTS, FEED_SORT_KEYS } = load("site/js/feed-sort.js", ["sortFeedRows", "FEED_SORTS", "FEED_SORT_KEYS"]);
const names = (rows) => Array.from(rows, (r) => r.name);   // Array.from: a main-realm array (vm-realm arrays fail strict deepEqual)

// Live-market card shape
const cards = [
  { name: "Delta", status: "Listed",   openDate: "2026-09-01", listingDate: "2026-09-08", gmpAmount: 0,  gmpPercent: 0,  expectedProfit: 0,     subscription: 12 },
  { name: "Alpha", status: "Open",     openDate: "2026-10-13", listingDate: "2026-10-20", gmpAmount: 88, gmpPercent: 32, expectedProfit: 4840,  subscription: 4.7 },
  { name: "Bravo", status: "Upcoming", openDate: "2026-10-21", listingDate: "2026-10-28", gmpAmount: 0,  gmpPercent: 0,  expectedProfit: 0,     subscription: 0 },
  { name: "Charlie", status: "Open",   openDate: "2026-10-12", listingDate: "",           gmpAmount: -5, gmpPercent: -2, expectedProfit: -300,  subscription: 0.4 },
  { name: "Echo", status: "Upcoming",  openDate: "2026-10-18", listingDate: "2026-10-26", gmpAmount: 30, gmpPercent: 10, expectedProfit: 1500,  subscription: 0 }
];

test("sort: every offered key works on live cards; rows without a value are always last", () => {
  assert.deepEqual(FEED_SORTS.map((s) => s.key), FEED_SORT_KEYS);
  assert.deepEqual(names(sortFeedRows(cards, "status")), ["Charlie", "Alpha", "Echo", "Bravo", "Delta"], "open first, soonest first; finished last");
  assert.deepEqual(names(sortFeedRows(cards, "gmpPct")), ["Alpha", "Echo", "Charlie", "Bravo", "Delta"], "no-GMP cards trail, open/upcoming before listed");
  assert.deepEqual(names(sortFeedRows(cards, "gmp")), ["Alpha", "Echo", "Charlie", "Bravo", "Delta"]);
  assert.deepEqual(names(sortFeedRows(cards, "perLot")), ["Alpha", "Echo", "Charlie", "Bravo", "Delta"]);
  assert.deepEqual(names(sortFeedRows(cards, "sub")), ["Delta", "Alpha", "Charlie", "Echo", "Bravo"], "0x counts as no figure; those trail in status order");
  assert.deepEqual(names(sortFeedRows(cards, "open")), ["Delta", "Charlie", "Alpha", "Echo", "Bravo"]);
  assert.deepEqual(names(sortFeedRows(cards, "listing")), ["Delta", "Alpha", "Echo", "Bravo", "Charlie"], "no listing date -> last");
  assert.deepEqual(names(sortFeedRows(cards, "name")), ["Alpha", "Bravo", "Charlie", "Delta", "Echo"]);
});

test("sort: reverse flips the order but missing values stay last; input is never mutated", () => {
  const before = JSON.stringify(cards);
  assert.deepEqual(names(sortFeedRows(cards, "gmpPct", true)), ["Charlie", "Echo", "Alpha", "Bravo", "Delta"], "GMP low to high, no-GMP still last");
  assert.deepEqual(names(sortFeedRows(cards, "name", true)), ["Echo", "Delta", "Charlie", "Bravo", "Alpha"]);
  assert.deepEqual(names(sortFeedRows(cards, "listing", true)), ["Bravo", "Echo", "Alpha", "Delta", "Charlie"]);
  assert.equal(JSON.stringify(cards), before);
});

test("sort: GMP-tab rows (gmp / perLot, null = none) sort the same way", () => {
  const rows = [
    { name: "A", status: "Open", gmp: 10, gmpPercent: 5, perLot: 500, subscription: null, openDate: "2026-10-01" },
    { name: "B", status: "Open", gmp: null, gmpPercent: null, perLot: 0, subscription: 2, openDate: "2026-10-02" },
    { name: "C", status: "Open", gmp: 0, gmpPercent: 0, perLot: 0, subscription: null, openDate: "2026-10-03" },
    { name: "D", status: "Open", gmp: -3, gmpPercent: -1, perLot: -90, subscription: 0, openDate: "2026-10-04" }
  ];
  assert.deepEqual(names(sortFeedRows(rows, "gmp")), ["A", "C", "D", "B"], "a real 0 premium ranks above a loss; null (no GMP) last");
  assert.deepEqual(names(sortFeedRows(rows, "perLot")), ["A", "C", "D", "B"]);
  assert.deepEqual(names(sortFeedRows(rows, "sub")), ["B", "A", "C", "D"], "only a subscription above zero counts as a value");
});

test("sort: ties are stable, tolerant of unknown keys and odd input", () => {
  const eq = [{ name: "x1", status: "Open", gmpPercent: 5, gmpAmount: 5 }, { name: "x2", status: "Open", gmpPercent: 5, gmpAmount: 5 }, { name: "x3", status: "Open", gmpPercent: 5, gmpAmount: 5 }];
  assert.deepEqual(names(sortFeedRows(eq, "gmpPct")), ["x1", "x2", "x3"]);
  assert.deepEqual(names(sortFeedRows(eq, "no-such-key")), ["x1", "x2", "x3"], "unknown key behaves like the default");
  const same = [{ status: "Open" }, { status: "Open", tag: 2 }, { status: "Open", tag: 3 }];
  assert.deepEqual(Array.from(sortFeedRows(same, "gmpPct"), (r) => r.tag), [undefined, 2, 3], "fully equal rows keep their incoming order");
  for (const bad of [null, undefined, []]) assert.equal(sortFeedRows(bad, "gmpPct").length, 0);
  assert.doesNotThrow(() => sortFeedRows([{}, { status: 5, name: null }, null && {}].filter(Boolean), "name"));
});

test("remembered choices survive a 'restart': what a view saves is what the next view restores", () => {
  const ls = memoryStore();
  const { prefs } = load("site/js/ui-prefs.js", ["prefs"], { localStorage: ls });
  const KEYS = FEED_SORT_KEYS;
  // visit 1: user picks GMP %, reverses it, filters to Open
  prefs.set("ipo.live.sort", "gmpPct"); prefs.set("ipo.live.rev", true); prefs.set("ipo.live.status", "Open");
  // visit 2 (fresh module instance, same storage)
  const { prefs: again } = load("site/js/ui-prefs.js", ["prefs"], { localStorage: ls });
  assert.equal(again.choice("ipo.live.sort", KEYS, "status"), "gmpPct");
  assert.equal(again.get("ipo.live.rev", false) === true, true);
  assert.equal(again.choice("ipo.live.status", ["active", "all", "Open"], "active"), "Open");
  // the GMP tab keeps its own, separate choices
  assert.equal(again.choice("ipo.gmp.sort", KEYS, "gmpPct"), "gmpPct"); assert.equal(again.get("ipo.gmp.rev", false), false);
});
