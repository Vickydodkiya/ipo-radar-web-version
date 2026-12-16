require("./_env");
// End-to-end tests of scraper/build-data.js against the offline sample source (scraper/demo-source.js):
// the real parsers run unchanged; only the network is replaced.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const CFG = require("../scraper/config/market-urls");
const { build, report, publicMsg } = require("../scraper/build-data");
const { demoFetch, DEMO_NOW } = require("../scraper/demo-source");

const ROOT = path.resolve(__dirname, "..");
const BRAND = /sample[\s-]?(ipo|gmp|exchange)/i;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ipo-radar-"));
const J = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const quiet = () => {};
const MIN = 60 * 1000;
const run = (raw, fetchImpl = demoFetch, { plan = "full", ms = 0 } = {}) => build({ rawDir: raw, plan, fetchImpl, now: () => new Date(DEMO_NOW.getTime() + ms), log: quiet, mode: "demo" });
const resp = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null, getSetCookie: () => [] }, text: async () => body, json: async () => JSON.parse(body) });
const withFailures = (pred) => async (url, o) => (pred(String(url)) ? (() => { throw new Error("getaddrinfo ENOTFOUND www.sampleipo.test"); })() : demoFetch(url, o));
const allFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test("a full build writes every snapshot, with content the views can use", async () => {
  const out = tmp(); const { manifest } = await run(out);
  assert.deepStrictEqual(Object.keys(manifest.feeds).sort(), ["calendar", "details", "gmp", "holidays", "market"]);
  for (const [k, f] of Object.entries(manifest.feeds)) assert.ok(f.ok, `feed ${k} should be ok`);
  const market = J(out, "market.json");
  assert.strictEqual(market.rows.length, 5);
  const byId = Object.fromEntries(market.rows.map((r) => [r.marketId, r]));
  assert.strictEqual(byId["hd-fire-protect-ipo"].status, "Open");
  assert.strictEqual(byId["jio-platforms-ipo"].status, "Upcoming");
  assert.strictEqual(byId["orient-cables-ipo"].status, "Listed");
  assert.strictEqual(byId["vaibhav-vyapaar-ipo"].board, "SME");
  assert.ok(market.rows.every((r) => !("existingIpoId" in r)), "desktop-only fields are not published");
  const gmp = J(out, "gmp.json"); assert.strictEqual(gmp.rows.length, 7);
  const cal = J(out, "calendar.json"); assert.strictEqual(cal.source, "calendar");
  assert.ok(cal.events.some((e) => e.kind === "holiday") && cal.events.some((e) => e.kind === "closing"));
  const hol = J(out, "holidays.json"); assert.strictEqual(hol.count, 4); assert.ok(hol.rows.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date)));
  // every card has a details file with the fields the overlay reads
  for (const r of market.rows) {
    const d = J(out, `details/${r.marketId}.json`);
    assert.strictEqual(d.slug, r.marketId); assert.ok(d.name && d.dates && d.subscription !== undefined && Array.isArray(d.warnings));
  }
  assert.notStrictEqual(J(out, "details/fusion-cx-ipo.json").name, J(out, "details/jio-platforms-ipo.json").name);
});

test("the GMP of a card the main source left empty is filled from the GMP table (the 'backup source')", async () => {
  const out = tmp(); await run(out);
  const v = J(out, "market.json").rows.find((r) => r.marketId === "vaibhav-vyapaar-ipo");
  assert.strictEqual(v.gmpAmount, 12); assert.strictEqual(v.gmpSource, "backup");
});

test("every source down on the first run: nothing throws, each feed says why, and no source is named", async () => {
  const out = tmp();
  const { manifest } = await run(out, async () => { throw new Error("getaddrinfo ENOTFOUND www.sampleipo.test / samplegmp.test / www.sampleexchange.test"); });
  for (const f of ["market", "gmp", "calendar", "holidays"]) assert.strictEqual(manifest.feeds[f].ok, false, f);
  for (const f of ["market.json", "gmp.json", "calendar.json"]) { const j = J(out, f); assert.strictEqual(j.unavailable, true, f); assert.ok(j.error && j.error.length > 10, f); }
  for (const file of allFiles(out)) assert.ok(!BRAND.test(fs.readFileSync(file, "utf8")), `source named in ${file}`);
});

test("a source that goes down later keeps its LAST GOOD data, marked stale, with the reason", async () => {
  const out = tmp(); await run(out);
  const { manifest } = await run(out, withFailures(() => true));
  const market = J(out, "market.json");
  assert.strictEqual(market.stale, true); assert.strictEqual(market.rows.length, 5); assert.ok(market.warning);
  assert.strictEqual(J(out, "gmp.json").stale, true); assert.strictEqual(J(out, "gmp.json").rows.length, 7);
  assert.strictEqual(J(out, "calendar.json").stale, true); assert.ok(J(out, "calendar.json").events.length > 5);
  assert.strictEqual(J(out, "holidays.json").stale, true); assert.strictEqual(J(out, "holidays.json").count, 4);
  assert.ok(manifest.feeds.market.stale && !manifest.feeds.market.ok);
  // details survive too, and say so
  const d = J(out, "details/hd-fire-protect-ipo.json");
  assert.ok(d.warnings.some((w) => /last saved copy/i.test(w)));
  assert.strictEqual(d.name, "HD Fire Protect");
  for (const file of allFiles(out)) assert.ok(!BRAND.test(fs.readFileSync(file, "utf8")), `source named in ${file}`);
  // and it recovers by itself on the next good run
  await run(out);
  assert.strictEqual(J(out, "market.json").stale, false);
  assert.ok(!J(out, "details/hd-fire-protect-ipo.json").warnings.some((w) => /last saved copy/i.test(w)));
});

test("a short calendar outage keeps the last good calendar; after 6 hours the estimated one takes over", async () => {
  const out = tmp(); await run(out);
  const down = async (u, o) => (u === CFG.IPO_CALENDAR.PAGE ? resp("nope", 503) : demoFetch(u, o));
  const at = (ms) => run(out, down, { ms });
  await at(20 * 60 * 1000);                                                   // 20 minutes later
  let cal = J(out, "calendar.json");
  assert.strictEqual(cal.stale, true); assert.strictEqual(cal.source, "calendar"); assert.ok(cal.warning);
  assert.ok(cal.events.every((e) => !e.estimated), "the good calendar is not replaced by estimates");
  await at(7 * 3600 * 1000);                                                  // 7 hours later: too old to keep
  cal = J(out, "calendar.json");
  assert.strictEqual(cal.source, "live"); assert.strictEqual(cal.stale, false);
});

test("feeds are independent: the GMP table down does not hurt the Live market, the calendar or holidays", async () => {
  const out = tmp();
  const { manifest } = await run(out, withFailures((u) => CFG.GMP_FALLBACK.PAGES.includes(u)));
  assert.strictEqual(manifest.feeds.gmp.ok, false);
  assert.ok(manifest.feeds.market.ok && manifest.feeds.calendar.ok && manifest.feeds.holidays.ok);
  assert.strictEqual(J(out, "gmp.json").unavailable, true);
  const hd = J(out, "market.json").rows.find((r) => r.marketId === "hd-fire-protect-ipo");
  assert.strictEqual(hd.gmpAmount, 88, "the main source's own GMP is untouched");
});

test("calendar page unreadable: the calendar is built from the Live market list instead (dates marked estimated)", async () => {
  const out = tmp();
  await run(out, async (u, o) => (u === CFG.IPO_CALENDAR.PAGE ? resp("nope", 503) : demoFetch(u, o)));
  const cal = J(out, "calendar.json");
  assert.strictEqual(cal.source, "live"); assert.ok(cal.warning && /Live market/.test(cal.warning));
  assert.ok(cal.events.some((e) => e.kind === "open") && cal.events.some((e) => e.estimated));
});

test("holidays down: the build still works with the built-in holiday list", async () => {
  const out = tmp();
  const { manifest } = await run(out, async (u, o) => (u === CFG.EXCHANGE_HOLIDAYS.API || u === CFG.EXCHANGE_HOLIDAYS.PAGE ? resp("blocked", 403) : demoFetch(u, o)));
  assert.strictEqual(manifest.feeds.holidays.ok, false); assert.ok(manifest.feeds.market.ok);
  assert.strictEqual(J(out, "holidays.json").count, 0);
  const d = J(out, "details/hd-fire-protect-ipo.json");
  assert.ok(d.dates.refund > d.dates.allotment, "refund date is still the next working day after allotment");
});

test("details files of IPOs that are no longer listed anywhere are removed", async () => {
  const out = tmp(); await run(out);
  fs.writeFileSync(path.join(out, "details", "long-gone-ipo.json"), "{}");
  await run(out);
  assert.ok(!fs.existsSync(path.join(out, "details", "long-gone-ipo.json")));
  assert.ok(fs.existsSync(path.join(out, "details", "hd-fire-protect-ipo.json")));
});

test("the calendar's own IPOs get a details file too, so 'open details' works from the calendar", async () => {
  const out = tmp(); await run(out);
  const slugs = new Set(J(out, "calendar.json").events.filter((e) => e.slug).map((e) => e.slug));
  for (const s of slugs) assert.ok(fs.existsSync(path.join(out, "details", `${s}.json`)), `details for ${s}`);
});

test("publicMsg: no source host names, no machine paths, points at this repo's config", () => {
  const cases = ["getaddrinfo ENOTFOUND www.sampleipo.test", "connect ECONNREFUSED samplegmp.test:443", "fetch failed https://www.sampleexchange.test/api/holiday-master?type=trading", "SAMPLEIPO is down", "Sample IPO is down"];
  for (const c of cases) assert.ok(!BRAND.test(publicMsg(new Error(c))), c);
  assert.ok(!/\/home\/runner/.test(publicMsg(new Error("Raw page saved to /home/runner/work/x/.cache/market-debug/a.html."))));
  assert.match(publicMsg(new Error("see main/config/market-urls.js")), /scraper\/config\/market-urls\.js/);
  assert.ok(publicMsg(new Error("x".repeat(2000))).length <= 400);
});

test("the build runs in India time whatever the machine's time zone is (a GitHub runner is UTC)", () => {
  const r = spawnSync(process.execPath, ["-e", "delete process.env.TZ; require('./scraper/build-data'); console.log(process.env.TZ, new Date(2026, 9, 14).getTimezoneOffset())"], { cwd: ROOT, encoding: "utf8" });
  assert.strictEqual(r.stdout.trim(), "Asia/Kolkata -330", r.stderr);
});

test("CLI: `--demo` collects privately, publishes site data, exits 0, and reports every feed", () => {
  const base = tmp(); const out = path.join(base, "data"), raw = path.join(base, "raw");
  const summary = path.join(base, "summary.md"), outputs = path.join(base, "outputs.txt");
  const r = spawnSync(process.execPath, ["scraper/build-data.js", "--demo", "--raw", raw, "--out", out], { cwd: ROOT, encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: outputs, GITHUB_ACTIONS: "true" } });
  assert.strictEqual(r.status, 0, r.stderr);
  for (const f of ["manifest.json", "market.json", "gmp.json", "calendar.json"]) assert.ok(fs.existsSync(path.join(out, f)), f);
  assert.ok(!fs.existsSync(path.join(out, "holidays.json")), "the holiday list is internal");
  assert.ok(fs.existsSync(path.join(raw, "holidays.json")) && fs.existsSync(path.join(raw, "details")), "the private snapshot is kept apart");
  assert.match(r.stdout, /market\s+✅/); assert.match(r.stdout, /gmp\s+✅/);
  assert.match(fs.readFileSync(summary, "utf8"), /\| market \| ✅ ok \|/);
  assert.match(fs.readFileSync(outputs, "utf8"), /changed=true/);
  assert.strictEqual(J(out, "manifest.json").mode, "demo");
  assert.match(r.stdout, /::add-mask::https:\/\/www\.sampleipo\.test/, "GitHub is told to hide the source addresses in logs");
});

test("sources: work with no setup (built-in), a valid IPO_SOURCES secret wins, an invalid one never stops the updates and is never echoed", () => {
  const probe = (extra) => {
    const env = { ...process.env, ...extra }; if (extra.IPO_SOURCES === undefined) delete env.IPO_SOURCES;
    return spawnSync(process.execPath, ["-e", "const s=require('./scraper/config/sources');process.stdout.write(s.from+' '+new URL(s.site).hostname)"], { cwd: ROOT, encoding: "utf8", env });
  };
  let r = probe({});                                                                  assert.strictEqual(r.status, 0, r.stderr); assert.match(r.stdout, /^built-in \S+/);
  r = probe({ IPO_SOURCES: JSON.stringify(require("../scraper/demo-sources")) });      assert.match(r.stdout, /^secret www\.sampleipo\.test/);
  r = probe({ IPO_SOURCES: JSON.stringify({ site: "https://secret-host.example.com", gmp: "nope" }) });
  assert.strictEqual(r.status, 0, "a bad secret does not stop the build"); assert.match(r.stdout, /^built-in /);
  assert.ok(!/secret-host/.test(r.stdout + r.stderr), "a configured value is never echoed"); assert.match(r.stderr, /IPO_SOURCES/);
  r = probe({ IPO_SOURCES: "{not json" });                                             assert.match(r.stdout, /^built-in /);
});

test("time budget: a slow source cannot make a run outlive the tick — nothing new is requested past the budget, what was read is published, the rest keeps its last copy", async () => {
  const raw = tmp();
  await run(raw);                                                                       // a good full snapshot first
  const good = J(raw, "details/hd-fire-protect-ipo.json").name;
  const saved = { b: TUNE.BUDGET_MS, f: TUNE.FAST_BUDGET_MS };
  TUNE.BUDGET_MS = 250;
  let requests = 0;
  const slow = async (url, o) => { requests++; await new Promise((r) => setTimeout(r, 90)); return demoFetch(url, o); };
  try {
    const t0 = Date.now();
    const res = await run(raw, slow, { plan: "full", ms: 60 * MIN });
    const took = Date.now() - t0;
    assert.ok(took < 3000, `finished in ${took} ms`);
    assert.ok(requests <= 8, `requests stopped at the budget (${requests})`);
    assert.strictEqual(res.changed, true, "what is there is still published");
    assert.ok(res.manifest.details.skipped > 0, "later IPOs were not requested");
    assert.strictEqual(res.manifest.feeds.details.ok, false); assert.match(res.manifest.feeds.details.error, /time budget used up/);
    assert.strictEqual(J(raw, "details/hd-fire-protect-ipo.json").name, good, "an IPO that was not reached keeps its last copy");
    for (const k of ["holidays", "gmp", "market", "calendar"]) assert.ok(res.manifest.feeds[k].ok || res.manifest.feeds[k].stale, `${k}: fresh or the last good copy, never blank`);
    assert.ok(J(raw, "market.json").rows.length === 5 && !J(raw, "market.json").unavailable, "the list is still there");
  } finally { TUNE.BUDGET_MS = saved.b; TUNE.FAST_BUDGET_MS = saved.f; }
  const again = await run(raw, demoFetch, { plan: "full", ms: 61 * MIN });             // the next normal run catches up
  assert.strictEqual(again.manifest.feeds.details.ok, true);
});

test("a day of late, bunched and dropped ticks: the data is never more than ~75 minutes old and no two builds are ever 4 minutes apart", async () => {
  // GitHub 'best effort': each 15-minute tick starts 0-25 min late (so some arrive together), and 1 in 6 never happens.
  let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const raw = tmp(); const builds = [];                                                  // minutes after the first run
  await run(raw, demoFetch, { plan: "auto" }); builds.push(0);
  const ticks = [];
  for (let n = 1; n <= 40; n++) { if (rnd() < 1 / 6) continue; ticks.push(n * 15 + Math.floor(rnd() * 26)); }
  ticks.sort((a, b) => a - b);
  let lastFull = 0, maxFullAge = 0, maxAge = 0;
  for (const m of ticks) {
    const r = await run(raw, demoFetch, { plan: "auto", ms: m * MIN });
    if (r.changed) { builds.push(m); if (r.plan === "full") lastFull = m; }
    maxFullAge = Math.max(maxFullAge, m - lastFull); maxAge = Math.max(maxAge, m - builds[builds.length - 1]);
  }
  for (let i = 1; i < builds.length; i++) assert.ok(builds[i] - builds[i - 1] >= 4, `builds at ${builds[i - 1]} and ${builds[i]}`);
  assert.ok(maxFullAge <= 75, `the lists were ${maxFullAge} min old at worst`);
  assert.ok(maxAge <= 45, `the open IPOs' details were ${maxAge} min old at worst`);
  assert.ok(builds.length >= 10, `${builds.length} builds`);
});

test("report() raises GitHub annotations for failing feeds", async () => {
  const out = tmp();
  const { manifest } = await run(out, withFailures((u) => CFG.GMP_FALLBACK.PAGES.includes(u)));
  const lines = []; const old = console.log; const had = process.env.GITHUB_ACTIONS;
  process.env.GITHUB_ACTIONS = "true"; console.log = (...a) => lines.push(a.join(" "));
  try { report(manifest, { log: (l) => lines.push(l) }); } finally { console.log = old; if (had === undefined) delete process.env.GITHUB_ACTIONS; else process.env.GITHUB_ACTIONS = had; }
  assert.ok(lines.some((l) => /^::(error|warning) title=Feed gmp::/.test(l)), lines.join("\n"));
});

// ---------------------------------------------------------------- the three kinds of run
const { decidePlan, openToday, istDate, TUNE } = require("../scraper/build-data");

test("fast run: only the IPOs open today are read again — no list, calendar, holiday or GMP-table request", async () => {
  const raw = tmp(); await run(raw);
  const before = J(raw, "manifest.json");
  const marketBefore = fs.readFileSync(path.join(raw, "market.json"), "utf8");
  const calBefore = fs.readFileSync(path.join(raw, "calendar.json"), "utf8");
  const jioBefore = fs.readFileSync(path.join(raw, "details", "jio-platforms-ipo.json"), "utf8");
  const seen = []; const spy = (u, o) => { seen.push(String(u)); return demoFetch(u, o); };
  const res = await run(raw, spy, { plan: "fast", ms: 15 * MIN });
  assert.strictEqual(res.plan, "fast"); assert.strictEqual(res.changed, true);
  const open = J(raw, "market.json").rows.filter((r) => r.status === "Open").map((r) => r.marketId);
  assert.ok(open.length >= 2, "the sample has IPOs that are open");
  assert.ok(seen.length >= open.length);
  for (const u of seen) assert.ok(open.some((slug) => u.includes(`/${slug}`)) || CFG.GMP_FALLBACK.PAGES.includes(u), `unexpected request: ${u}`);
  for (const slug of open) assert.strictEqual(J(raw, `details/${slug}.json`).fetchedAt, new Date(DEMO_NOW.getTime() + 15 * MIN).toISOString(), `${slug} was refreshed`);
  assert.strictEqual(fs.readFileSync(path.join(raw, "market.json"), "utf8"), marketBefore, "the list is left alone");
  assert.strictEqual(fs.readFileSync(path.join(raw, "calendar.json"), "utf8"), calBefore);
  assert.strictEqual(fs.readFileSync(path.join(raw, "details", "jio-platforms-ipo.json"), "utf8"), jioBefore, "an IPO that is not open is left alone");
  const after = J(raw, "manifest.json");
  assert.strictEqual(after.mainAt, before.mainAt, "only a full run moves the lists' timestamp");
  assert.ok(after.generatedAt > before.generatedAt);
  assert.strictEqual(after.feeds.market.count, before.feeds.market.count, "the other feeds' state is kept");
});

test("fast run with no IPO open today: nothing is requested, nothing changes, nothing is published", async () => {
  const raw = tmp(); await run(raw);
  const manifestBefore = fs.readFileSync(path.join(raw, "manifest.json"), "utf8");
  let calls = 0; const spy = (u, o) => { calls++; return demoFetch(u, o); };
  const res = await run(raw, spy, { plan: "fast", ms: 30 * 24 * 60 * MIN });
  assert.strictEqual(res.changed, false); assert.strictEqual(calls, 0);
  assert.strictEqual(fs.readFileSync(path.join(raw, "manifest.json"), "utf8"), manifestBefore);
});

test("fast run when the open IPOs cannot be read: nothing is published and the last good details stay", async () => {
  const raw = tmp(); await run(raw);
  const res = await run(raw, withFailures(() => true), { plan: "fast", ms: 15 * MIN });
  assert.strictEqual(res.changed, false);
  assert.strictEqual(J(raw, "details/hd-fire-protect-ipo.json").name, "HD Fire Protect");
  assert.strictEqual(J(raw, "manifest.json").generatedAt, DEMO_NOW.toISOString());
});

test("auto: the first run is full, the next ones within the hour are fast, and a full one is due after 50 minutes", async () => {
  const raw = tmp();
  assert.strictEqual((await run(raw, demoFetch, { plan: "auto" })).plan, "full");
  assert.strictEqual((await run(raw, demoFetch, { plan: "auto", ms: 17 * MIN })).plan, "fast");
  assert.strictEqual((await run(raw, demoFetch, { plan: "auto", ms: 34 * MIN })).plan, "fast");
  const late = await run(raw, demoFetch, { plan: "auto", ms: 51 * MIN });
  assert.strictEqual(late.plan, "full");
  assert.strictEqual(J(raw, "manifest.json").mainAt, new Date(DEMO_NOW.getTime() + 51 * MIN).toISOString());
});

test("auto: ticks that GitHub delayed and released together collapse into one run — the later ones find fresh data and do nothing", async () => {
  const raw = tmp();
  await run(raw, demoFetch, { plan: "auto" });
  const first = await run(raw, demoFetch, { plan: "auto", ms: 15 * MIN });
  assert.strictEqual(first.plan, "fast"); assert.strictEqual(first.changed, true);
  const before = fs.readFileSync(path.join(raw, "manifest.json"), "utf8");
  for (const ms of [15.5 * MIN, 17 * MIN, 18.9 * MIN]) {
    const r = await run(raw, demoFetch, { plan: "auto", ms });
    assert.strictEqual(r.plan, "skip", `+${ms / MIN} min`); assert.strictEqual(r.changed, false);
  }
  assert.strictEqual(fs.readFileSync(path.join(raw, "manifest.json"), "utf8"), before, "a skipped run changes nothing");
  assert.strictEqual((await run(raw, demoFetch, { plan: "auto", ms: 19.1 * MIN })).plan, "fast", "4 minutes later the next run works again");
});

test("decidePlan / openToday / istDate", () => {
  const at = new Date("2026-10-14T06:30:00Z"), mk = (min) => ({ mainAt: new Date(at.getTime() - min * MIN).toISOString() });
  const ok = { rows: [1] };
  assert.strictEqual(decidePlan({ manifest: null, market: ok, at }), "full");
  assert.strictEqual(decidePlan({ manifest: mk(10), market: null, at }), "full", "no list yet");
  assert.strictEqual(decidePlan({ manifest: mk(10), market: { unavailable: true }, at }), "full");
  assert.strictEqual(decidePlan({ manifest: {}, market: ok, at }), "full");
  assert.strictEqual(decidePlan({ manifest: mk(49), market: ok, at }), "fast");
  assert.strictEqual(decidePlan({ manifest: mk(50), market: ok, at }), "full");
  assert.strictEqual(decidePlan({ manifest: mk(-30), market: ok, at }), "full", "a clock that went backwards never keeps a run fast");
  assert.strictEqual(TUNE.FULL_EVERY_MS, 50 * MIN);
  // skip: the last build (fast or full) is under 4 minutes old
  const last = (full, built) => ({ mainAt: new Date(at.getTime() - full * MIN).toISOString(), generatedAt: new Date(at.getTime() - built * MIN).toISOString() });
  assert.strictEqual(decidePlan({ manifest: last(30, 3.9), market: ok, at }), "skip");
  assert.strictEqual(decidePlan({ manifest: last(30, 4), market: ok, at }), "fast");
  assert.strictEqual(decidePlan({ manifest: last(52, 1), market: ok, at }), "full", "a full run that is due is never skipped");
  // a new Indian day always starts with a full run, even 40 minutes after the last one
  const midnight = new Date("2026-10-14T18:40:00Z");                                   // 00:10 IST on the 15th
  assert.strictEqual(decidePlan({ manifest: { mainAt: "2026-10-14T18:00:00.000Z" }, market: ok, at: midnight }), "full", "23:30 IST -> 00:10 IST");
  assert.strictEqual(decidePlan({ manifest: { mainAt: "2026-10-14T18:00:00.000Z" }, market: ok, at: new Date("2026-10-14T18:20:00Z") }), "fast", "same Indian day (23:50 IST)");
  assert.strictEqual(istDate(new Date("2026-10-14T20:00:00Z")), "2026-10-15", "20:00 UTC is already the next day in India");
  const rows = [
    { marketId: "a-ipo", openDate: "2026-10-13", closeDate: "2026-10-15", status: "Open" },
    { marketId: "b-ipo", openDate: "2026-10-14", closeDate: "2026-10-14", status: "Open" },
    { marketId: "c-ipo", openDate: "2026-10-10", closeDate: "2026-10-13", status: "Open" },      // stale status: closed yesterday
    { marketId: "d-ipo", openDate: "2026-10-15", closeDate: "2026-10-17", status: "Upcoming" },
    { marketId: "e-ipo", status: "Open" },                                                         // no dates: the status decides
    { marketId: "Bad Slug!", openDate: "2026-10-14", closeDate: "2026-10-14" }
  ];
  assert.deepStrictEqual(openToday(rows, "2026-10-14"), ["a-ipo", "b-ipo", "e-ipo"]);
});
