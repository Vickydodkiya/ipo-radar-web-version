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
const BRAND = /ipo[\s-]?ji|investorgain|nseindia/i;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ipo-radar-"));
const J = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const quiet = () => {};
const run = (out, fetchImpl = demoFetch) => build({ outDir: out, fetchImpl, now: () => DEMO_NOW, log: quiet, mode: "demo" });
const resp = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null, getSetCookie: () => [] }, text: async () => body, json: async () => JSON.parse(body) });
const withFailures = (pred) => async (url, o) => (pred(String(url)) ? (() => { throw new Error("getaddrinfo ENOTFOUND www.ipoji.com"); })() : demoFetch(url, o));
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
  const { manifest } = await run(out, async () => { throw new Error("getaddrinfo ENOTFOUND www.ipoji.com / investorgain.com / www.nseindia.com"); });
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
  const at = (ms) => build({ outDir: out, fetchImpl: down, now: () => new Date(DEMO_NOW.getTime() + ms), log: quiet, mode: "demo" });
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
  const cases = ["getaddrinfo ENOTFOUND www.ipoji.com", "connect ECONNREFUSED investorgain.com:443", "fetch failed https://www.nseindia.com/api/holiday-master?type=trading", "IPOJI is down"];
  for (const c of cases) assert.ok(!BRAND.test(publicMsg(new Error(c))), c);
  assert.ok(!/\/home\/runner/.test(publicMsg(new Error("Raw page saved to /home/runner/work/x/.cache/market-debug/a.html."))));
  assert.match(publicMsg(new Error("see main/config/market-urls.js")), /scraper\/config\/market-urls\.js/);
  assert.ok(publicMsg(new Error("x".repeat(2000))).length <= 400);
});

test("the build runs in India time whatever the machine's time zone is (a GitHub runner is UTC)", () => {
  const r = spawnSync(process.execPath, ["-e", "delete process.env.TZ; require('./scraper/build-data'); console.log(process.env.TZ, new Date(2026, 9, 14).getTimezoneOffset())"], { cwd: ROOT, encoding: "utf8" });
  assert.strictEqual(r.stdout.trim(), "Asia/Kolkata -330", r.stderr);
});

test("CLI: `--demo --out` builds a complete site/data and exits 0; the report prints every feed", () => {
  const out = path.join(tmp(), "data");
  const summary = path.join(tmp(), "summary.md");
  const r = spawnSync(process.execPath, ["scraper/build-data.js", "--demo", "--out", out], { cwd: ROOT, encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
  assert.strictEqual(r.status, 0, r.stderr);
  for (const f of ["manifest.json", "market.json", "gmp.json", "calendar.json", "holidays.json"]) assert.ok(fs.existsSync(path.join(out, f)), f);
  assert.match(r.stdout, /market\s+✅/); assert.match(r.stdout, /gmp\s+✅/);
  assert.match(fs.readFileSync(summary, "utf8"), /\| market \| ✅ ok \|/);
  assert.strictEqual(J(out, "manifest.json").mode, "demo");
});

test("report() raises GitHub annotations for failing feeds", async () => {
  const out = tmp();
  const { manifest } = await run(out, withFailures((u) => CFG.GMP_FALLBACK.PAGES.includes(u)));
  const lines = []; const old = console.log; const had = process.env.GITHUB_ACTIONS;
  process.env.GITHUB_ACTIONS = "true"; console.log = (...a) => lines.push(a.join(" "));
  try { report(manifest, { log: (l) => lines.push(l) }); } finally { console.log = old; if (had === undefined) delete process.env.GITHUB_ACTIONS; else process.env.GITHUB_ACTIONS = had; }
  assert.ok(lines.some((l) => /^::(error|warning) title=Feed gmp::/.test(l)), lines.join("\n"));
});
