require("./_env");
// The PUBLIC files (what the website serves): nothing in them may say, or let anyone work out, where the data comes from.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { build } = require("../scraper/build-data");
const { publish, GENERIC_ERROR, OUTDATED_NOTE } = require("../scraper/publish");
const { demoFetch, DEMO_NOW } = require("../scraper/demo-source");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ipo-radar-pub-"));
const J = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const rel = (dir, f) => path.relative(dir, f).split(path.sep).join("/");
const BRAND = /sample[\s-]?(ipo|gmp|exchange)/i;
const down = async () => { throw new Error("getaddrinfo ENOTFOUND www.sampleipo.test / www.samplegmp.test"); };
const collect = (raw, fetchImpl = demoFetch, ms = 0) => build({ rawDir: raw, plan: "full", fetchImpl, now: () => new Date(DEMO_NOW.getTime() + ms), log: () => {}, mode: "demo" });
function* keysOf(n) { if (Array.isArray(n)) for (const x of n) yield* keysOf(x); else if (n && typeof n === "object") for (const [k, v] of Object.entries(n)) { yield k; yield* keysOf(v); } }

async function demoSite(salt) {
  const raw = tmp(), out = path.join(tmp(), "data");
  await collect(raw);
  const res = publish({ rawDir: raw, outDir: out, salt });
  return { raw, out, res };
}

test("public files: only what the pages draw — no holiday list, no manifest details, no stray temporary folders", async () => {
  const { out } = await demoSite();
  const names = walk(out).map((f) => rel(out, f)).sort();
  assert.deepStrictEqual(names.filter((n) => !n.startsWith("details/")), ["calendar.json", "gmp.json", "manifest.json", "market.json"]);
  assert.ok(names.filter((n) => n.startsWith("details/")).length >= 5);
  assert.deepStrictEqual(J(out, "manifest.json"), { v: 1, at: DEMO_NOW.toISOString(), main: DEMO_NOW.toISOString(), mode: "demo" });
  assert.deepStrictEqual(fs.readdirSync(path.dirname(out)).filter((n) => n.includes(".new-")), []);
});

test("public files: nothing names a source or hints at how the data was collected", async () => {
  const { out, raw } = await demoSite();
  const banned = new Set(["source", "gmpSource", "gmpUpdated", "via", "_fields", "schema", "warning", "stale", "error", "debug", "url", "href", "link"]);
  for (const f of walk(out)) {
    const text = fs.readFileSync(f, "utf8");
    assert.ok(!BRAND.test(text), `a source is named in ${rel(out, f)}`);
    assert.ok(!/https?:\/\//.test(text), `an address in ${rel(out, f)}`);
    assert.ok(!/backup|scrap|layout|parser|workflow|github/i.test(text), `a hint in ${rel(out, f)}`);
    for (const k of keysOf(JSON.parse(text))) assert.ok(!banned.has(k), `${rel(out, f)} has the field "${k}"`);
  }
  // …and the private snapshot is where those things are kept (so the check above is not vacuous)
  const rawText = fs.readFileSync(path.join(raw, "market.json"), "utf8");
  assert.ok(/gmpSource/.test(rawText) && /"source"/.test(rawText));
});

test("IPO identifiers are opaque, consistent everywhere, and never the source's own slugs", async () => {
  const { out, raw } = await demoSite();
  const realSlugs = J(raw, "market.json").rows.map((r) => r.marketId);
  assert.ok(realSlugs.length >= 5);
  for (const f of walk(out)) {
    const text = fs.readFileSync(f, "utf8");
    for (const slug of realSlugs) { assert.ok(!text.includes(slug), `${slug} in ${rel(out, f)}`); assert.ok(!rel(out, f).includes(slug)); }
  }
  const market = J(out, "market.json");
  for (const r of market.rows) {
    assert.match(r.marketId, /^i[0-9a-f]{12}$/); assert.strictEqual(r.slug, r.marketId);
    const d = J(out, `details/${r.marketId}.json`); assert.strictEqual(d.slug, r.marketId); assert.ok(d.name);
  }
  const ids = new Set(market.rows.map((r) => r.marketId));
  for (const e of J(out, "calendar.json").events.filter((e) => e.kind !== "holiday")) {
    assert.ok(e.marketId === e.slug && /^i[0-9a-f]{12}$/.test(e.marketId));
    assert.ok(e.id.endsWith("|" + e.marketId), "the event id carries the opaque id");
    assert.ok(fs.existsSync(path.join(out, "details", `${e.marketId}.json`)), "the calendar can open its details");
  }
  assert.ok([...ids].every((id) => fs.existsSync(path.join(out, "details", id + ".json"))));
  assert.ok(J(out, "calendar.json").events.some((e) => e.kind === "holiday" && e.label), "holidays are shown, with their names");
});

test("ids are stable between publishes and depend on the (optional) secret salt", async () => {
  const a = await demoSite("one"), b = await demoSite("one"), c = await demoSite("two");
  const ids = (d) => J(d.out, "market.json").rows.map((r) => r.marketId).join();
  assert.strictEqual(ids(a), ids(b)); assert.notStrictEqual(ids(a), ids(c));
});

test("what the pages need is still there: prices, GMP, dates, subscription and GMP history", async () => {
  const { out } = await demoSite();
  const hd = J(out, "market.json").rows.find((r) => r.name === "HD Fire Protect");
  assert.strictEqual(hd.status, "Open"); assert.strictEqual(hd.gmpAmount, 88); assert.strictEqual(hd.closeDate, "2026-10-15");
  const d = J(out, `details/${hd.marketId}.json`);
  assert.ok(d.subscription && d.subscription.total > 0 && d.subscription.dayWise.length);
  assert.ok(d.gmp.observations.length && d.lotTable.length && d.reservation && d.dates.refund > d.dates.allotment);
  assert.strictEqual(J(out, "gmp.json").rows.length, 7);
});

test("technical warnings never reach the site: only plain notes, one generic 'may be out of date' line", async () => {
  const raw = tmp(), out = path.join(tmp(), "data");
  await collect(raw); await collect(raw, down, 20 * 60 * 1000);                 // the second run cannot read anything -> details keep a "last saved copy" warning
  const rawWarn = J(raw, "details/hd-fire-protect-ipo.json").warnings;
  assert.ok(rawWarn.some((w) => /last saved copy/i.test(w)), "the private snapshot records it");
  publish({ rawDir: raw, outDir: out });
  const id = J(out, "market.json").rows.find((r) => r.name === "HD Fire Protect").marketId;
  assert.deepStrictEqual(J(out, `details/${id}.json`).warnings, [OUTDATED_NOTE]);
  assert.ok(!("warning" in J(out, "market.json")) && !("stale" in J(out, "market.json")));
  // a note about content stays
  const rawDir2 = tmp(); await collect(rawDir2);
  const f = path.join(rawDir2, "details", "fusion-cx-ipo.json"); const d = JSON.parse(fs.readFileSync(f, "utf8"));
  d.warnings = ["Price band not published yet.", "Only 3 fields were recognised on the IPO page — the page layout may have changed; update LABELS in x.", "Subscription page unavailable: HTTP 403"];
  fs.writeFileSync(f, JSON.stringify(d));
  const out2 = path.join(tmp(), "data"); publish({ rawDir: rawDir2, outDir: out2 });
  const id2 = J(out2, "market.json").rows.find((r) => r.name === "Fusion CX").marketId;
  assert.deepStrictEqual(J(out2, `details/${id2}.json`).warnings, ["Price band not published yet.", OUTDATED_NOTE]);
});

test("nothing could be read: the pages get one plain sentence, not the technical reason", async () => {
  const raw = tmp(), out = path.join(tmp(), "data");
  await collect(raw, down);
  publish({ rawDir: raw, outDir: out });
  for (const f of ["market.json", "gmp.json", "calendar.json"]) assert.deepStrictEqual(J(out, f), { unavailable: true, error: GENERIC_ERROR }, f);
  assert.ok(!/HTTP|ENOTFOUND|source|reach/i.test(GENERIC_ERROR));
});

test("texts are scrubbed: a stray source name or address inside the data is removed", async () => {
  const raw = tmp(), out = path.join(tmp(), "data");
  await collect(raw);
  const f = path.join(raw, "details", "fusion-cx-ipo.json"); const d = JSON.parse(fs.readFileSync(f, "utf8"));
  d.about = { paragraphs: ["Founded in 2001. Read more at https://www.sampleipo.test/ipo/fusion-cx-ipo or on Sample IPO and samplegmp.", "Plain paragraph."] };
  d.contact = { company: { website: "www.fusion.example", lines: ["Visit www.sampleexchange.test now"] } };
  fs.writeFileSync(f, JSON.stringify(d));
  publish({ rawDir: raw, outDir: out });
  const id = J(out, "market.json").rows.find((r) => r.name === "Fusion CX").marketId;
  const pub = J(out, `details/${id}.json`);
  assert.deepStrictEqual(pub.about.paragraphs, ["Founded in 2001. Read more at or on and.", "Plain paragraph."]);
  assert.strictEqual(pub.contact.company.website, "www.fusion.example", "a company's own website is content, it stays");
  assert.ok(!BRAND.test(JSON.stringify(pub)));
});

test("leak guard: if a source name still turns up (here as a field name) the publish stops and the old site data stays", async () => {
  const raw = tmp(), out = path.join(tmp(), "data");
  await collect(raw);
  publish({ rawDir: raw, outDir: out });
  const before = fs.readFileSync(path.join(out, "market.json"), "utf8");
  const f = path.join(raw, "market.json"); const m = JSON.parse(fs.readFileSync(f, "utf8"));
  m.rows[0].samplegmpRating = 5;
  fs.writeFileSync(f, JSON.stringify(m));
  assert.throws(() => publish({ rawDir: raw, outDir: out }), /Publish stopped: market\.json still names a data source/);
  assert.strictEqual(fs.readFileSync(path.join(out, "market.json"), "utf8"), before);
  assert.ok(!/sample/i.test(String(new Error("Publish stopped: market.json still names a data source.").message)), "the message itself carries no name");
});

test("leak guard covers the pages too: a source name in any served html / js / css stops the publish", async () => {
  const raw = tmp(); await collect(raw);
  const site = tmp(); fs.mkdirSync(path.join(site, "js"), { recursive: true });
  fs.writeFileSync(path.join(site, "index.html"), "<html>fine</html>"); fs.writeFileSync(path.join(site, "js", "a.js"), "// nothing here");
  const out = path.join(site, "data");
  publish({ rawDir: raw, outDir: out, staticDir: site });                                // clean pages: fine (and the data folder itself is not re-scanned)
  fs.writeFileSync(path.join(site, "js", "a.js"), "const x = 'https://www.samplegmp.test/report';");
  assert.throws(() => publish({ rawDir: raw, outDir: out, staticDir: site }), /Publish stopped: js\/a\.js still names a data source/);
  fs.writeFileSync(path.join(site, "js", "a.js"), "// a comment about SampleExchange");
  assert.throws(() => publish({ rawDir: raw, outDir: out, staticDir: site }), /js\/a\.js/);
});

test("the real pages in site/ pass the same guard", async () => {
  const raw = tmp(); await collect(raw);
  publish({ rawDir: raw, outDir: path.join(tmp(), "data"), staticDir: path.resolve(__dirname, "..", "site") });
});
