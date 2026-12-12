// Tests of the static site itself: the data adapter (js/api.js) and static checks over everything the browser loads.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SITE = path.resolve(__dirname, "..", "site");
const read = (rel) => fs.readFileSync(path.join(SITE, rel), "utf8");
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const files = walk(SITE).filter((f) => !f.includes(path.sep + "data" + path.sep));            // site/data is generated, not source
const rel = (f) => path.relative(SITE, f).split(path.sep).join("/");

// ---------------------------------------------------------------- js/api.js, with a fake network
function loadApi(store) {
  const requests = []; const events = [];
  const respond = (status, body) => ({ ok: status < 400, status, json: async () => { if (body === undefined) throw new SyntaxError("bad json"); return body; } });
  const ctx = {
    URL, console, Date, Promise, encodeURIComponent, String, Number, Error, SyntaxError, JSON,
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
  return { api: ctx.__api, requests, events };
}
const MANIFEST = { schema: 1, mode: "live", generatedAt: "2026-12-12T04:00:00.000Z", feeds: {} };

test("api: nothing published yet -> a plain-language message that says what to do", async () => {
  const { api } = loadApi({});
  for (const call of [() => api.market.list(), () => api.gmp.list(), () => api.calendar.list()]) await assert.rejects(call, /No data has been published yet.*workflow/);
  assert.strictEqual(await api.meta(), null);
});

test("api: the manifest is never cached; every data file is requested with the build id so a new build is picked up at once", async () => {
  const { api, requests } = loadApi({ "manifest.json": MANIFEST, "market.json": { rows: [1] }, "gmp.json": { rows: [] }, "calendar.json": { events: [] } });
  assert.deepStrictEqual(await api.market.list(), { rows: [1] });
  const m = requests.find((r) => r.path.endsWith("/manifest.json")); const d = requests.find((r) => r.path.endsWith("/market.json"));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(m.opts)), { cache: "no-store" });
  assert.match(m.search, /^\?v=\d+$/);
  assert.strictEqual(d.search, "?v=" + encodeURIComponent(MANIFEST.generatedAt));
});

test("api: a forced reload fetches the manifest again, a normal one does not", async () => {
  const { api, requests } = loadApi({ "manifest.json": MANIFEST, "market.json": { rows: [] }, "gmp.json": { rows: [] } });
  const n = () => requests.filter((r) => r.path.endsWith("/manifest.json")).length;
  await api.market.list(false); await api.gmp.list(false); assert.strictEqual(n(), 1);
  await api.market.list(true); assert.strictEqual(n(), 2);
});

test("api: announces each fresh manifest (the header status listens)", async () => {
  const { api, events } = loadApi({ "manifest.json": MANIFEST });
  await api.meta(true);
  assert.strictEqual(events.length, 1); assert.strictEqual(events[0].type, "ipo:manifest"); assert.strictEqual(events[0].detail.generatedAt, MANIFEST.generatedAt);
});

test("api: a feed the build could not read reports the build's reason, not a crash", async () => {
  const { api } = loadApi({ "manifest.json": MANIFEST, "market.json": { unavailable: true, error: "Cannot reach the market data source (HTTP 403)." } });
  await assert.rejects(() => api.market.list(), /HTTP 403/);
});

test("api: details — a missing file explains itself; bad slugs never reach the network; a broken file is reported", async () => {
  const { api, requests } = loadApi({ "manifest.json": MANIFEST, "details/ok-ipo.json": { slug: "ok-ipo", name: "Ok" }, "details/broken-ipo.json": undefined });
  assert.strictEqual((await api.market.details("ok-ipo")).name, "Ok");
  await assert.rejects(() => api.market.details("nobody-ipo"), /have not been collected yet/);
  const before = requests.length;
  for (const bad of ["../manifest", "A B", "", null, "a/b", "-x"]) await assert.rejects(() => api.market.details(bad), /Invalid IPO identifier/);
  assert.strictEqual(requests.length, before, "no request for an invalid slug");
  await assert.rejects(() => api.market.details("broken-ipo"), /could not be read/);
});

test("api: holiday status drops the rows and never throws", async () => {
  const { api } = loadApi({ "manifest.json": MANIFEST, "holidays.json": { count: 4, lastSyncAt: "x", rows: [{ date: "2026-01-26" }] } });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await api.market.holidayStatus())), { count: 4, lastSyncAt: "x" });
  assert.strictEqual(await loadApi({}).api.market.holidayStatus(), null);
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

test("static: the data sources are never named or linked in anything the browser loads", () => {
  for (const f of files) {
    if (!/\.(js|html|css|json|svg|txt)$/.test(f)) continue;
    assert.ok(!/ipo[\s-]?ji|investorgain|nseindia/i.test(fs.readFileSync(f, "utf8")), `source named in ${rel(f)}`);
  }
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
  assert.match(app, /Calendar|calendar failed|could not be shown/);                                    // a tab that cannot start is isolated
});

test("static: the workflow publishes site/ and schedules the build", () => {
  const wf = fs.readFileSync(path.resolve(__dirname, "..", ".github/workflows/pages.yml"), "utf8");
  assert.match(wf, /cron:/); assert.match(wf, /workflow_dispatch/); assert.match(wf, /node scraper\/build-data\.js/);
  assert.match(wf, /upload-pages-artifact@v4[\s\S]*path: site/); assert.match(wf, /deploy-pages@v4/);
  assert.match(wf, /pages: write/); assert.match(wf, /id-token: write/); assert.match(wf, /TZ: Asia\/Kolkata/);
  assert.match(wf, /actions\/cache\/restore@v4[\s\S]*site\/data/); assert.match(wf, /actions\/cache\/save@v4[\s\S]*site\/data/);
});
