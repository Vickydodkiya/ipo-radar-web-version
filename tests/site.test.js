// Tests of the static site itself: the data adapter (js/api.js) and static checks over everything the browser loads.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const SITE = path.join(ROOT, "site");
const read = (rel) => fs.readFileSync(path.join(SITE, rel), "utf8");
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const files = walk(SITE).filter((f) => !f.includes(path.sep + "data" + path.sep));            // site/data is generated, not source
const rel = (f) => path.relative(SITE, f).split(path.sep).join("/");

// ---------------------------------------------------------------- js/api.js, with a fake network and clock
function loadApi(store) {
  const requests = []; const events = []; const clock = { t: 1_000_000 };
  const respond = (status, body) => ({ ok: status < 400, status, json: async () => { if (body === undefined) throw new SyntaxError("bad json"); return body; } });
  const ctx = {
    URL, console, Promise, encodeURIComponent, String, Number, Error, SyntaxError, JSON,
    Date: { now: () => clock.t },
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    window: { dispatchEvent: (e) => { events.push(e); return true; } },
    fetch: async (url, opts) => {
      const u = new URL(String(url)); requests.push({ path: u.pathname, search: u.search, opts });
      const key = u.pathname.replace("/site/data/", "");
      if (!(key in store)) return respond(404);
      return respond(200, store[key]);
    }
  };
  const src = read("js/api.js").replace(/^export /gm, "").replace("import.meta.url", JSON.stringify("file:///site/js/api.js"));
  vm.runInContext("globalThis.__api = null;", vm.createContext(ctx));
  vm.runInContext(src + "\n;globalThis.__api = api;", ctx);
  return { api: ctx.__api, requests, events, clock };
}
const MANIFEST = { v: 1, at: "2026-12-12T04:15:00.000Z", main: "2026-12-12T04:00:00.000Z" };
const count = (reqs, name) => reqs.filter((r) => r.path.endsWith("/" + name)).length;

test("api: nothing published yet -> a plain message, with nothing about how data is produced", async () => {
  const { api } = loadApi({});
  for (const call of [() => api.market.list(), () => api.gmp.list(), () => api.calendar.list()]) await assert.rejects(call, (e) => /not available yet/.test(e.message) && !/workflow|action|readme|github/i.test(e.message));
  assert.strictEqual(await api.meta(), null);
});

test("api: the manifest is never cached; lists are requested with the lists' stamp, an IPO's details with the latest stamp", async () => {
  const { api, requests } = loadApi({ "manifest.json": MANIFEST, "market.json": { rows: [1] }, "details/iabc.json": { slug: "iabc", name: "A" } });
  assert.deepStrictEqual(await api.market.list(), { rows: [1] });
  assert.strictEqual((await api.market.details("iabc")).name, "A");
  const m = requests.find((r) => r.path.endsWith("/manifest.json")), l = requests.find((r) => r.path.endsWith("/market.json")), d = requests.find((r) => r.path.endsWith("/iabc.json"));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(m.opts)), { cache: "no-store" });
  assert.match(m.search, /^\?v=\d+$/);
  assert.strictEqual(l.search, "?v=" + encodeURIComponent(MANIFEST.main));
  assert.strictEqual(d.search, "?v=" + encodeURIComponent(MANIFEST.at));
});

test("api: the manifest is re-read when forced and when it is 2+ minutes old, not on every call", async () => {
  const { api, requests, clock } = loadApi({ "manifest.json": MANIFEST, "market.json": { rows: [] }, "gmp.json": { rows: [] } });
  await api.market.list(false); await api.gmp.list(false); assert.strictEqual(count(requests, "manifest.json"), 1);
  clock.t += 60 * 1000; await api.market.list(false); assert.strictEqual(count(requests, "manifest.json"), 1, "1 minute: still fresh");
  clock.t += 90 * 1000; await api.market.list(false); assert.strictEqual(count(requests, "manifest.json"), 2, "2.5 minutes: asked again");
  await api.market.list(true); assert.strictEqual(count(requests, "manifest.json"), 3, "forced");
});

test("api: announces each fresh manifest (the page listens to refresh itself)", async () => {
  const { api, events } = loadApi({ "manifest.json": MANIFEST });
  await api.meta(true);
  assert.strictEqual(events.length, 1); assert.strictEqual(events[0].type, "ipo:manifest"); assert.strictEqual(events[0].detail.main, MANIFEST.main);
});

test("api: a feed that is not available shows the plain sentence the publisher wrote", async () => {
  const { api } = loadApi({ "manifest.json": MANIFEST, "market.json": { unavailable: true, error: "The data is not available right now. Please try again a little later." } });
  await assert.rejects(() => api.market.list(), /not available right now/);
});

test("api: details — a missing file explains itself; bad ids never reach the network; a broken file is reported", async () => {
  const { api, requests } = loadApi({ "manifest.json": MANIFEST, "details/iok.json": { slug: "iok", name: "Ok" }, "details/ibroken.json": undefined });
  assert.strictEqual((await api.market.details("iok")).name, "Ok");
  await assert.rejects(() => api.market.details("inobody"), /not available yet/);
  const before = requests.length;
  for (const bad of ["../manifest", "A B", "", null, "a/b", "-x"]) await assert.rejects(() => api.market.details(bad), /Invalid IPO identifier/);
  assert.strictEqual(requests.length, before, "no request for an invalid id");
  await assert.rejects(() => api.market.details("ibroken"), /could not be read/);
});

test("api: nothing but what the pages use is exposed", () => {
  const { api } = loadApi({});
  assert.deepStrictEqual(Object.keys(api).sort(), ["calendar", "gmp", "market", "meta"]);
  assert.deepStrictEqual(Object.keys(api.market).sort(), ["details", "list"]);
});

// ---------------------------------------------------------------- static checks
test("static: every local file index.html loads exists, and every path is relative (works under /<repo>/ and on a custom domain)", () => {
  const html = read("index.html");
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith("data:") && !u.startsWith("#"));
  assert.ok(refs.length >= 8, "found the stylesheets and scripts");
  for (const u of refs) {
    assert.ok(!/^(\/|[a-z]+:)/i.test(u), `not relative: ${u}`);
    assert.ok(fs.existsSync(path.join(SITE, u)), `missing file: ${u}`);
  }
});

test("static: every JS import resolves to a file, and no module reaches for an absolute path", () => {
  for (const f of files.filter((x) => x.endsWith(".js"))) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/^\s*import\s[^"']*["']([^"']+)["']/gm)) {
      assert.ok(m[1].startsWith("./") || m[1].startsWith("../"), `${rel(f)} imports ${m[1]}`);
      assert.ok(fs.existsSync(path.resolve(path.dirname(f), m[1])), `${rel(f)}: missing ${m[1]}`);
    }
    assert.ok(!/fetch\(\s*["'`]\//.test(src), `${rel(f)} fetches an absolute path`);
  }
  for (const f of files.filter((x) => x.endsWith(".css"))) assert.ok(!/url\(\s*["']?\//.test(fs.readFileSync(f, "utf8")), `${rel(f)} uses an absolute url()`);
});

test("static: the CSP in index.html allows only same-origin scripts and data (no inline script, no third party)", () => {
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(read("index.html"))[1];
  assert.match(csp, /default-src 'self'/); assert.match(csp, /script-src 'self'(?!\s+'unsafe)/); assert.match(csp, /connect-src 'self'/);
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>[^<]/.test(read("index.html")), "no inline <script>");
  assert.ok(!/https?:\/\//.test(read("index.html").replace(/xmlns='http:\/\/www\.w3\.org\/2000\/svg'/g, "")), "no external URLs in index.html");
});

test("static: nothing from the desktop app is left in the site (database, Bridge, Create/Update, 'My IPOs', Electron)", () => {
  for (const f of files.filter((x) => /\.(js|html|css)$/.test(x))) {
    const src = fs.readFileSync(f, "utf8");
    for (const bad of [/window\.api\b/, /\bapplyInBridge\b/, /\bIPO Bridge\b/i, /Create IPO/, /My IPOs/, /\belectron\b/i, /ipcRenderer/, /api\.activity/, /\bbus\./]) assert.ok(!bad.test(src), `${rel(f)} still has ${bad}`);
  }
});

test("static: nothing a visitor can read says where the data comes from or how it is collected", () => {
  for (const f of files) {
    if (!/\.(js|html|css|json|svg|txt)$/.test(f)) continue;
    const src = fs.readFileSync(f, "utf8");
    assert.ok(!/sample(ipo|gmp|exchange)/i.test(src), `a source is named in ${rel(f)}`);
    for (const bad of [/\bsource\b/i, /backup/i, /scrap/i, /build-data/i, /\bworkflow\b/i, /snapshot/i, /readme/i, /github/i, /\bparser\b/i, /last saved copy/i, /refresh failed/i])
      assert.ok(!bad.test(src), `${rel(f)} mentions ${bad}`);
  }
});

test("static: the page shows no data-status chip or panel, no page footer and no notes under the tabs", () => {
  const html = read("index.html");
  for (const gone of [/status-chip/, /status-panel/, /<footer/, /site-foot/, /Data status/]) assert.ok(!gone.test(html), `index.html still has ${gone}`);
  for (const v of ["live-market", "gmp-board", "calendar"]) {
    const src = read(`js/views/${v}.js`);
    assert.ok(!/lm-foot-note|lm-hol\b|lm-gmp-src|GMP from|Fetched |saved copy|[Dd]ata status/.test(src), `${v}.js still draws a source / status note`);
  }
  assert.ok(!/status-chip|FEED_NAMES|paintStatus/.test(read("js/app.js")));
  for (const css of ["styles/app.css", "styles/feed.css"]) assert.ok(!/status-panel|chip-status|site-foot|lm-foot-note|lm-gmp-src|lm-hol\b/.test(read(css)), `${css} still styles a removed element`);
});

test("static: refresh timing — the lists and the open IPO's details every 15 minutes", () => {
  assert.match(read("js/app.js"), /const LISTS_REFRESH_MS = 15 \* 60 \* 1000;/);
  assert.match(read("js/views/live-market.js"), /const DETAIL_REFRESH_MS = 15 \* 60 \* 1000;/);
  assert.match(read("js/views/live-market.js"), /setInterval\(refreshOpenDetails, DETAIL_REFRESH_MS\)/);
  assert.match(read("js/app.js"), /setInterval\(\(\) => \{ if \(!document\.hidden\) refreshLists\(\); \}, LISTS_REFRESH_MS\)/);
});

test("static: the three tabs, their panes and the views they mount are all wired", () => {
  const html = read("index.html"), app = read("js/app.js");
  for (const t of ["live", "gmp", "calendar"]) {
    assert.match(html, new RegExp(`data-tab="${t}"`)); assert.match(html, new RegExp(`id="pane-${t}"`));
  }
  assert.match(app, /mountLiveMarket\(panes\.live\)/); assert.match(app, /mountGmpBoard\(panes\.gmp\)/); assert.match(app, /mountCalendar\(panes\.calendar/);
  assert.match(app, /onOpenIpo/); assert.match(read("js/views/live-market.js"), /openDetail:/);       // calendar -> Live market details
  assert.match(read("js/views/calendar.js"), /api\.calendar\.list/); assert.match(read("js/views/gmp-board.js"), /api\.gmp\.list/); assert.match(read("js/views/live-market.js"), /api\.market\.details/);
  assert.ok(!/window\.api/.test(read("js/views/calendar.js")), "views go through api.js only");
  assert.match(app, /could not be shown/);                                                             // a tab that cannot start is isolated
});

test("static: the workflow — schedule, one-run-at-a-time, time limits, deploy only when something changed", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/pages.yml"), "utf8");
  assert.match(wf, /cron: "7,22,37,52 3-17 \* \* \*"/); assert.match(wf, /cron: "17 18-23,0-2 \* \* \*"/); assert.match(wf, /workflow_dispatch/);
  assert.match(wf, /options: \[full, fast, auto\]/, "an outside timer can start the same 'auto' run as the schedule");
  assert.match(wf, /BUILD_MODE: \$\{\{ github\.event_name == 'schedule' && 'auto' \|\| inputs\.mode \|\| 'full' \}\}/);
  assert.match(wf, /IPO_SOURCES: \$\{\{ secrets\.IPO_SOURCES \}\}\s+# optional/, "the secret is optional");
  assert.match(wf, /node scraper\/build-data\.js/);
  assert.match(wf, /upload-pages-artifact@v4[\s\S]*path: site/); assert.match(wf, /deploy-pages@v4/);
  assert.match(wf, /if: needs\.build\.outputs\.changed == 'true' && \(github\.event_name != 'workflow_dispatch' \|\| github\.ref_name == github\.event\.repository\.default_branch\)/, "only the default branch deploys when started by hand; schedule and push are never blocked by that rule"); assert.match(wf, /changed: \$\{\{ steps\.build\.outputs\.changed \}\}/);
  assert.match(wf, /pages: write/); assert.match(wf, /id-token: write/); assert.match(wf, /TZ: Asia\/Kolkata/);
  assert.match(wf, /actions\/cache\/restore@v4[\s\S]*path: \.cache\/data/); assert.match(wf, /actions\/cache\/save@v4[\s\S]*path: \.cache\/data/);
  assert.ok(!/path: site\/data/.test(wf), "the private snapshot is the only thing cached");
  assert.match(wf, /if: always\(\) && github\.event_name == 'workflow_dispatch' && inputs\.debug/, "raw pages are only kept on request");
});

test("workflow: runs never pile up — one at a time, newest waiting run wins, every run shorter than the 15-minute tick", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/pages.yml"), "utf8");
  assert.match(wf, /concurrency:\s+group: pages\s+cancel-in-progress: false/, "queue behind the run in progress, never cancel it mid-deploy");
  const job = Number((wf.match(/build:\s+runs-on: ubuntu-latest\s+timeout-minutes: (\d+)/) || [])[1]);
  const step = Number((wf.match(/id: build\s+timeout-minutes: (\d+)/) || [])[1]);
  const dep = Number((wf.match(/deploy:[\s\S]*?timeout-minutes: (\d+)/) || [])[1]);
  const { TUNE } = require("../scraper/build-data");
  assert.ok(job > 0 && job < 15, `build job limit ${job} min`); assert.ok(step > 0 && step < job, `build step limit ${step} min`); assert.ok(dep > 0 && dep <= 10, `deploy limit ${dep} min`);
  assert.ok(TUNE.BUDGET_MS < step * 60000 && TUNE.FAST_BUDGET_MS <= TUNE.BUDGET_MS, "the data build stops by itself before the step limit would cut it off");
  assert.ok(!/^[^#\n]*cancel-in-progress: true/m.test(wf), "never cancel the run in progress (a run that every next tick cancels never finishes)");
});

// Regression guard: an edit once turned the schedule into ONE hourly line and the 15-minute refresh silently disappeared.
test("workflow schedule (checked in Indian time): every 15 min through the day, hourly overnight, no tick on a round time, lines never collide", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/pages.yml"), "utf8");
  const crons = [...wf.matchAll(/^\s*-\s*cron:\s*"([^"]+)"/gm)].map((m) => m[1]);
  assert.ok(crons.length >= 2, "a 15-minute line and an hourly line");
  assert.ok(!/timezone:/.test(wf), "cron times are UTC (India has no daylight saving: IST = UTC + 5:30)");
  const field = (txt, max) => { const out = new Set(); for (const part of txt.split(",")) { const [a, b] = part.split("-").map(Number); for (let i = a; i <= (b === undefined ? a : b); i++) out.add(i); } assert.ok([...out].every((n) => n >= 0 && n <= max), txt); return out; };
  const utc = new Set();                                                 // minute-of-day, UTC
  for (const c of crons) {
    const [mi, h, dom, mon, dow] = c.split(/\s+/);
    assert.deepStrictEqual([dom, mon, dow], ["*", "*", "*"], "every day");
    for (const hh of field(h, 23)) for (const mm of field(mi, 59)) utc.add(hh * 60 + mm);
  }
  assert.ok([...utc].every((t) => ![0, 15, 30, 45].includes(t % 60)), "no run starts on :00 / :15 / :30 / :45 UTC");
  const ist = [...utc].map((t) => (t + 330) % 1440).sort((a, b) => a - b);   // minute-of-day, IST
  const gapAfter = (m) => { const next = ist.find((t) => t >= m); return (next === undefined ? ist[0] + 1440 : next) - m; };
  const worst = (from, to) => { let g = 0; for (let m = from; m <= to; m++) g = Math.max(g, gapAfter(m)); return g; };
  assert.ok(worst(9 * 60, 23 * 60) <= 15, "09:00-23:00 IST: a run at least every 15 minutes");
  assert.ok(worst(0, 1439) <= 60, "never more than an hour without a run");
  const gaps = ist.map((t, i) => (ist[(i + 1) % ist.length] - t + 1440) % 1440 || 1440);
  assert.ok(Math.min(...gaps) >= 15, `two scheduled runs are never closer than 15 minutes (closest: ${Math.min(...gaps)})`);
});

test("repo: the data addresses are written in ONE file (scraper/config/sources.js) and nowhere else", () => {
  const skip = new Set(["node_modules", ".cache", "data"]);
  const all = (function w(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (skip.has(e.name) ? [] : e.isDirectory() ? w(path.join(d, e.name)) : [path.join(d, e.name)])); })(ROOT)
    .filter((f) => /\.(js|json|html|css|md|yml|yaml|txt)$/.test(f) && !f.endsWith(path.join("scraper", "config", "sources.local.json")) && !f.endsWith(path.join("scraper", "config", "sources.js")));
  const okHost = /(^|\.)(w3\.org|github\.com|githubusercontent\.com|githubassets\.com|docs\.github\.com|example\.(com|org)|localhost)$|\.test$|\.invalid$/i;
  for (const f of all) {
    for (const m of fs.readFileSync(f, "utf8").matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) assert.ok(okHost.test(m[1]), `${path.relative(ROOT, f)} contains an address: ${m[1]}`);
  }
});
