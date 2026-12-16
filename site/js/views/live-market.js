// ============================================================================
// views/live-market.js — "Live market" tab.
//
// A card grid of IPOs whose dates are announced, with a one-line filter bar, and a
// tabbed detail overlay (Overview · GMP · Subscription · Lots & profit · Reservation ·
// Financials · Company).
//
// Standalone-site version: the data is a snapshot (data/market.json and
// data/details/<slug>.json) produced by scraper/build-data.js — this file is display only.
// The feed is unofficial: failures show a message here and never affect the other tabs.
// Nothing here names the data source or links out to it.
// ============================================================================

import { api } from "../api.js";
import { ui } from "../ui.js";
import { fmt } from "../formatters.js";
import { line as lineChart, mountResponsive } from "../charts.js";
import { prefs } from "../ui-prefs.js";
import { FEED_SORTS, FEED_SORT_KEYS, sortFeedRows } from "../feed-sort.js";

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));

// ---------------------------------------------------------------------------
// Formatting helpers (dates are plain calendar dates — never shifted by time zone)
// ---------------------------------------------------------------------------
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dparts = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ""); return m ? { y: +m[1], m: +m[2], d: +m[3] } : null; };
const dShort = (iso) => { const p = dparts(iso); return p ? `${p.d} ${MONTHS[p.m - 1]}` : "—"; };
const dFull = (iso) => { const p = dparts(iso); return p ? `${p.d} ${MONTHS[p.m - 1]} ${p.y}` : "—"; };
const dWeekday = (iso) => { const p = dparts(iso); return p ? WEEKDAYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()] : ""; };
const todayIso = () => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`; };
const initials = (name) => String(name || "?").replace(/\(.*?\)/g, "").trim().split(/\s+/).slice(0, 2).map(w => w[0] || "").join("").toUpperCase() || "?";

const inr0 = (v) => Number.isFinite(Number(v)) ? fmt.inr(v) : "—";
const inr2 = (v) => (v || v === 0) && Number.isFinite(Number(v)) ? fmt.inrPrecise(v) : "—";
const num = (v) => fmt.num(v);
const sx = (v) => (v == null || v === "" || !Number.isFinite(Number(v))) ? "—" : Number(v).toFixed(2).replace(/\.?0+$/, "") + "×";
const signedInr = (v) => `${v >= 0 ? "+" : "−"}${inr0(Math.abs(v))}`;
const pct = (v, d = 2) => (v == null || !Number.isFinite(Number(v))) ? "—" : `${Number(v).toFixed(d).replace(/\.?0+$/, "")}%`;
const tone = (v) => v > 0 ? "text-success" : v < 0 ? "text-danger" : "muted";
const crore = (v) => (v || v === 0) && Number.isFinite(Number(v)) ? `₹${num(v)} Cr` : "—";

const STATUS_NOTE = { Open: "Open now", Upcoming: "Upcoming", Closed: "Bidding closed", Allotted: "Allotment done", Listed: "Listed" };
const statusTag = (s) => `<span class="lm-status" data-status="${esc(s)}">${esc(STATUS_NOTE[s] || s)}</span>`;
const tag = (text, cls = "") => text ? `<span class="badge ${cls}">${esc(text)}</span>` : "";

const emptyBlock = (title, text) => `<div class="lm-empty"><b>${esc(title)}</b><span>${esc(text)}</span></div>`;
const defRow = (k, v) => (v === "" || v == null || v === "—" || v === 0 || v === "0") ? "" : `<div class="lm-def"><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
const acc = (title, body, open = false) => body ? `<details class="lm-acc" ${open ? "open" : ""}><summary>${esc(title)}</summary><div class="lm-acc-body">${body}</div></details>` : "";

// A key figure tile used by the overlay.
const kpi = (label, value, sub = "", cls = "") => `<div class="lm-kpi"><span class="lm-kpi-l">${esc(label)}</span><b class="lm-kpi-v ${cls}">${value}</b>${sub ? `<span class="lm-kpi-s">${sub}</span>` : ""}</div>`;

// ---------------------------------------------------------------------------
// Dates rail shared by cards and the overlay. It is PROGRESSIVE: between two steps the
// line fills in proportion to the time that has passed (date + hour of day), so with the
// issue open 13–16 Oct, on 14 Oct the line is a third of the way from "Opens" to "Closes"
// instead of waiting for the close date to jump.
// ---------------------------------------------------------------------------
// Hour at which each step happens (bidding 10:00–17:00, allotment finalised in the evening,
// refunds the next morning, trading from 10:00).
const STEP_HOUR = { Opens: 10, Closes: 17, Allotment: 18, "Refund & credit": 9, Listing: 10 };
const stepMs = (s) => { const p = dparts(s.date); return p ? new Date(p.y, p.m - 1, p.d, s.hour != null ? s.hour : (STEP_HOUR[s.label] != null ? STEP_HOUR[s.label] : 10), 0).getTime() : NaN; };

// -> { st[i]: "done" | "now" | "next", seg[i]: 0..1 fill of the connector arriving at step i, marker: index of the step
//      whose connector the "now" marker sits on (-1 when between nothing / finished), pctText }
function railModel(steps, nowMs = Date.now()) {
  const t = []; let last = -Infinity;
  steps.forEach(s => { let v = stepMs(s); if (!Number.isFinite(v)) v = last; v = Math.max(v, last); t.push(v); last = v; });
  const today = todayIso(), n = steps.length;
  const seg = new Array(n).fill(0); let marker = -1;
  for (let i = 1; i < n; i++) {
    if (nowMs >= t[i]) seg[i] = 1;
    else if (nowMs > t[i - 1]) { seg[i] = t[i] > t[i - 1] ? (nowMs - t[i - 1]) / (t[i] - t[i - 1]) : 0; marker = i; }
  }
  const st = steps.map((s, i) => (nowMs >= t[i] ? (s.date === today ? "now" : "done") : "next"));
  return { st, seg, marker };
}
const NOW_TITLE = (steps, m) => m.marker > 0 ? `Now — ${Math.round(m.seg[m.marker] * 100)}% of the way from ${steps[m.marker - 1].label} to ${steps[m.marker].label}` : "";
// Markup shared by cards + overlay: per-step connector fill (--segf) and the moving "now" marker.
// --segf: fill of the connector arriving at step i (horizontal layout); --segn: fill of the one leaving it (stacked layout on narrow screens).
const segAttr = (m, i) => ` style="--segf:${(m.seg[i] || 0).toFixed(3)};--segn:${(m.seg[i + 1] || 0).toFixed(3)}"`;
const nowDot = (steps, m, i) => (m.marker === i ? `<u class="lm-now h" title="${esc(NOW_TITLE(steps, m))}" aria-hidden="true"></u>` : "")
  + (m.marker === i + 1 ? `<u class="lm-now v" title="${esc(NOW_TITLE(steps, m))}" aria-hidden="true"></u>` : "");

export function mountLiveMarket(host) {
  let data = null, error = "", loading = false;
  let q = "";
  // Status / board / sort are remembered between visits (core/ui-prefs.js); a stale saved value falls back to the default.
  const P = { status: "ipo.live.status", board: "ipo.live.board", sort: "ipo.live.sort", rev: "ipo.live.rev" };
  let statusF = prefs.choice(P.status, ["active", "all", "Open", "Upcoming", "Closed", "Allotted", "Listed"], "active");
  let boardF = prefs.choice(P.board, ["all", "main", "sme"], "all");
  let sortF = prefs.choice(P.sort, FEED_SORT_KEYS, "status");
  let revF = prefs.get(P.rev, false) === true;
  let searchTimer = 0;

  host.classList.add("lm-root");
  host.innerHTML = `
    <div class="lm-toolbar" role="search">
      <label class="lm-search"><svg class="lm-search-ico" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13 13l4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
        <input id="lm-q" type="search" placeholder="Search IPOs by name" autocomplete="off" aria-label="Search IPOs" /></label>
      <select id="lm-status" aria-label="Status">
        <option value="active">Open &amp; upcoming</option>
        <option value="all">All statuses</option>
        <option value="Open">Open</option><option value="Upcoming">Upcoming</option>
        <option value="Closed">Closed</option><option value="Allotted">Allotted</option><option value="Listed">Listed</option>
      </select>
      <select id="lm-board" aria-label="Board">
        <option value="all">Mainboard &amp; SME</option><option value="main">Mainboard</option><option value="sme">SME</option>
      </select>
      <select id="lm-sort" aria-label="Sort by">${FEED_SORTS.map(o => `<option value="${o.key}">${esc(o.label)}</option>`).join("")}</select>
      <button class="btn lm-rev" id="lm-rev" type="button" title="Reverse the order" aria-label="Reverse the order" aria-pressed="false">⇅</button>
      <button class="btn" id="lm-refresh" type="button"><span class="lm-spin-ico" aria-hidden="true">⟳</span> Refresh</button>
      <span class="lm-meta" id="lm-meta" aria-live="polite"></span>
    </div>
    <div id="lm-body"></div>
    <p class="lm-foot-note">Showing IPOs whose dates are announced. GMP is an unofficial grey-market figure, not an exchange price, and all data may be delayed or change. Select an IPO for its full details.
      <span class="lm-hol" id="lm-hol"></span></p>`;
  const $ = (s) => host.querySelector(s);
  $("#lm-status").value = statusF; $("#lm-board").value = boardF; $("#lm-sort").value = sortF;
  const paintRev = () => { const b = $("#lm-rev"); b.setAttribute("aria-pressed", String(revF)); b.classList.toggle("btn-primary", revF); };
  paintRev();

  // ------------------------------------------------------------------------
  // Filtering + cards
  // ------------------------------------------------------------------------
  function visible() {
    const rows = (data && data.rows) || [];
    const kept = rows.filter(r => {
      if (statusF === "active" && !(r.status === "Open" || r.status === "Upcoming")) return false;
      if (statusF !== "active" && statusF !== "all" && r.status !== statusF) return false;
      if (boardF === "main" && r.board !== "Mainboard") return false;           // the board is the one printed on the card — a card with no badge shows only under "All"
      if (boardF === "sme" && r.board !== "SME") return false;
      if (q && !String(r.name || "").toLowerCase().includes(q)) return false;
      return true;
    });
    return sortFeedRows(kept, sortF, revF);
  }

  function priceText(r) {
    if (!r.price) return `<span class="muted">To be announced</span>`;
    return r.priceLow && r.priceLow !== r.price ? `${inr0(r.priceLow)} – ${inr0(r.price)}` : inr0(r.price);
  }

  function cardRail(r) {
    const steps = [
      { label: "Opens", date: r.openDate }, { label: "Closes", date: r.closeDate },
      { label: "Allotment", date: r.allotmentDate, est: true }, { label: "Listing", date: r.listingDate, est: true }
    ].filter(s => s.date);
    if (steps.length < 2) return "";
    const m = railModel(steps);
    return `<ol class="lm-rail" aria-label="Dates${m.marker > 0 ? " — " + esc(NOW_TITLE(steps, m)) : ""}">${steps.map((s, i) => `
      <li class="lm-rail-step is-${m.st[i]}${m.marker === i ? " has-now" : ""}"${segAttr(m, i)} ${s.est ? `title="Estimated from the standard working-day cycle — exact date is in Details"` : ""}>
        ${nowDot(steps, m, i)}<i></i><span>${esc(s.label)}</span><b>${s.est ? "~" : ""}${esc(dShort(s.date))}</b></li>`).join("")}</ol>`;
  }

  // The listing outcome of a row: listing price vs issue price.
  function listingOf(r) {
    const price = Number(r.listingPrice) || 0;
    const issue = Number(r.price) || 0;
    let gain = Number(r.listingGainPercent);
    if (!Number.isFinite(gain) || gain === 0) gain = price && issue ? (price / issue - 1) * 100 : 0;
    return { price, issue, gain: Math.round(gain * 100) / 100 };
  }

  // Listed IPOs get their own card: the result (listing price vs issue price) leads, not the dates and grey-market premium.
  function listedCard(r) {
    const L = listingOf(r);
    const trend = L.gain > 0 ? "is-gain" : L.gain < 0 ? "is-loss" : "";
    const top = Math.max(L.price, L.issue, 1);
    return `
    <article class="lm-card lm-card-listed ${trend}" data-slug="${esc(r.marketId)}" data-status="Listed" tabindex="0" role="button" aria-label="${esc(r.name)} — listed, open details">
      <header class="lm-card-head">
        <span class="lm-avatar" aria-hidden="true">${esc(initials(r.name))}</span>
        <div class="lm-card-title">
          <h3 title="${esc(r.name)}">${esc(r.name)}</h3>
          <div class="lm-tags">${statusTag("Listed")}${r.board ? tag(r.board) : ""}${r.exchange ? tag(r.exchange) : ""}</div>
        </div>
      </header>
      <div class="lm-result">
        ${L.price ? `
        <div class="lm-result-main"><span>Listing price</span><b>${inr2(L.price)}</b>
          ${L.issue ? `<em class="${tone(L.gain)}">${L.gain > 0 ? "+" : ""}${pct(L.gain)}</em>` : ""}</div>
        ${L.issue ? `<div class="lm-result-bars" role="img" aria-label="Issue price ${esc(inr2(L.issue))}, listing price ${esc(inr2(L.price))}">
          <div><span>Issue</span><i style="--w:${(L.issue / top * 100).toFixed(1)}%"></i><b>${inr2(L.issue)}</b></div>
          <div class="is-list"><span>Listed</span><i style="--w:${(L.price / top * 100).toFixed(1)}%"></i><b>${inr2(L.price)}</b></div></div>` : ""}`
        : `<div class="lm-result-main"><span>Listing price</span><b class="muted">Not published yet</b></div>`}
      </div>
      <dl class="lm-facts">
        <div><dt>Issue price</dt><dd>${priceText(r)}</dd></div>
        <div><dt>Listed on</dt><dd>${r.listingDate ? esc(dFull(r.listingDate)) : "—"}</dd></div>
        ${r.issueSize ? `<div><dt>Issue size</dt><dd>${r.issueSizeEstimated ? "~" : ""}₹${num(r.issueSize)} Cr</dd></div>` : ""}
        ${r.subscription > 0 ? `<div><dt>Subscribed</dt><dd>${esc(r.subscriptionText)}</dd></div>` : ""}
        ${r.lotSize ? `<div><dt>Lot size</dt><dd>${num(r.lotSize)} shares</dd></div>` : ""}
        ${r.openDate && r.closeDate ? `<div><dt>Bidding</dt><dd>${esc(dShort(r.openDate))} – ${esc(dShort(r.closeDate))}</dd></div>` : ""}
      </dl>
      <footer class="lm-card-foot"><button class="btn btn-sm btn-ghost" type="button" data-act="details" data-id="${esc(r.marketId)}">Details</button></footer>
    </article>`;
  }

  function card(r) {
    if (r.status === "Listed") return listedCard(r);
    const up = r.gmpAmount > 0, down = r.gmpAmount < 0;
    const hasGmp = !!(r.gmpAmount || r.gmpPercent);
    const subW = r.subscription > 0 ? Math.min(100, Math.log10(1 + r.subscription) / Math.log10(101) * 100) : 0;
    return `
    <article class="lm-card" data-slug="${esc(r.marketId)}" data-status="${esc(r.status)}" tabindex="0" role="button" aria-label="${esc(r.name)} — open details">
      <header class="lm-card-head">
        <span class="lm-avatar" aria-hidden="true">${esc(initials(r.name))}</span>
        <div class="lm-card-title">
          <h3 title="${esc(r.name)}">${esc(r.name)}</h3>
          <div class="lm-tags">${statusTag(r.status)}${r.board ? tag(r.board) : ""}${r.exchange ? tag(r.exchange) : ""}${r.tentative ? tag("Tentative", "badge-warn") : ""}</div>
        </div>
      </header>
      <dl class="lm-facts">
        <div><dt>Price band</dt><dd>${priceText(r)}</dd></div>
        <div><dt>Lot size</dt><dd>${r.lotSize ? `${num(r.lotSize)} shares` : "—"}</dd></div>
        <div><dt>Min. investment</dt><dd>${r.minInvestment ? inr0(r.minInvestment) : "—"}</dd></div>
        <div><dt>Issue size</dt><dd>${r.issueSize ? `${r.issueSizeEstimated ? "~" : ""}₹${num(r.issueSize)} Cr` : "—"}</dd></div>
      </dl>
      <div class="lm-gmp ${up ? "is-up" : down ? "is-down" : ""}">
        ${hasGmp ? `
          <div class="lm-gmp-main"><span>Grey market premium</span><b>${r.gmpAmount ? signedInr(r.gmpAmount) : "—"}</b><em>${r.gmpPercent > 0 ? "+" : ""}${pct(r.gmpPercent, 1)}</em></div>
          <div class="lm-gmp-sub"><span>Est. listing <b>${r.estListing ? inr0(r.estListing) : "—"}</b></span>${r.expectedProfit ? `<span>Per lot <b class="${tone(r.expectedProfit)}">${signedInr(r.expectedProfit)}</b></span>` : ""}</div>
          ${r.gmpSource === "backup" ? `<div class="lm-gmp-src" title="The main source had no GMP for this IPO${r.gmpUpdated ? "; updated " + esc(r.gmpUpdated) : ""}">GMP from backup source</div>` : ""}`
        : `<div class="lm-gmp-main"><span>Grey market premium</span><b class="muted">Not available</b></div>`}
      </div>
      ${r.subscription > 0 ? `<div class="lm-sub" title="Subscribed ${esc(r.subscriptionText)} overall"><span>Subscribed</span><div class="lm-meter" style="--w:${subW.toFixed(1)}%"><i></i><u></u></div><b>${esc(r.subscriptionText)}</b></div>` : ""}
      ${cardRail(r)}
      <footer class="lm-card-foot"><button class="btn btn-sm btn-ghost" type="button" data-act="details" data-id="${esc(r.marketId)}">Details</button></footer>
    </article>`;
  }

  const skeleton = () => `<div class="lm-grid" aria-busy="true">${Array.from({ length: 6 }, () => `<div class="lm-card lm-skel"><i></i><i></i><i></i><i></i></div>`).join("")}</div>`;

  function draw() {
    const body = $("#lm-body");
    const meta = $("#lm-meta");
    if (loading && !data) { body.innerHTML = skeleton(); meta.textContent = "Loading…"; return; }
    if (error && !data) {
      meta.textContent = "";
      body.innerHTML = `<div class="lm-notice"><b>Live market is unavailable right now.</b><span>${esc(error)}</span><span class="muted">The site refreshes its data on a schedule. Click the data status in the header to see which feeds are working.</span><button class="btn btn-sm" type="button" data-act="retry">Try again</button></div>`;
      return;
    }
    const all = (data && data.rows) || [];
    const rows = visible();
    const open = all.filter(r => r.status === "Open").length, soon = all.filter(r => r.status === "Upcoming").length;
    meta.textContent = data ? `${rows.length} of ${all.length} IPOs · ${open} open · ${soon} upcoming · updated ${new Date(data.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${data.stale ? " (saved copy — refresh failed)" : ""}` : "";
    if (!rows.length) {
      body.innerHTML = `<div class="lm-notice"><b>No IPOs match these filters.</b><span class="muted">${all.length ? "Try a different status or clear the search." : "No IPOs with announced dates right now."}</span>${all.length ? `<button class="btn btn-sm" type="button" data-act="clear">Clear filters</button>` : ""}</div>`;
      return;
    }
    body.innerHTML = `<div class="lm-grid">${rows.map(card).join("")}</div>`;
  }

  // "Exchange holidays: 17 saved · synced 15 Oct, 10:02 · Sync now" — refund / listing dates skip these days.
  async function drawHolidays() {
    const el = $("#lm-hol"); if (!el) return;
    try {
      const s = await api.market.holidayStatus();
      if (!s) { el.innerHTML = ""; return; }
      const when = s.lastSyncAt ? new Date(s.lastSyncAt).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
      el.innerHTML = `Refund and listing dates skip weekends and exchange holidays (${s.count ? `${s.count} saved` : "none saved yet"}${when ? `, synced ${esc(when)}` : ""}${s.lastError ? ` — last sync failed` : ""}).`;
      el.title = s.lastError || "";
    } catch (_) { el.innerHTML = ""; }
  }

  async function load(force) {
    loading = true; error = "";
    const rb = $("#lm-refresh"); rb.disabled = true; rb.classList.add("is-busy");
    draw();
    try { data = await api.market.list(force); }
    catch (e) { error = (e && e.message) || String(e); if (data) ui.toast("Refresh failed: " + error, "warn"); }
    loading = false;
    rb.disabled = false; rb.classList.remove("is-busy");
    draw();
    drawHolidays();
  }

  // Keep the timelines moving while the screen stays open: redraw just the rails once a minute.
  function swapNode(old, html) { const t = document.createElement("template"); t.innerHTML = html.trim(); const n = t.content.firstElementChild; if (n && old.parentNode) { n.classList.add("no-anim"); old.replaceWith(n); } }
  function tickRails() {
    if (!document.contains(host)) { clearInterval(railTimer); return; }
    ((data && data.rows) || []).forEach(r => {
      const el = host.querySelector(`.lm-card[data-slug="${CSS.escape(r.marketId)}"] .lm-rail`);
      if (el) swapNode(el, cardRail(r));
    });
    if (ov && ov.d && ov.tab === "overview") { const st = ov.node.querySelector(".lm-stepper"); if (st) swapNode(st, stepperHtml(timelineSteps(ov.d))); }
  }
  const railTimer = setInterval(tickRails, 60000);

  // ------------------------------------------------------------------------
  // Detail overlay
  // ------------------------------------------------------------------------
  const TABS = [["overview", "Overview"], ["gmp", "GMP"], ["subscription", "Subscription"], ["lots", "Lots & profit"], ["reservation", "Reservation"], ["financials", "Financials"], ["company", "Company"]];
  let ov = null;

  function disposePane() { if (ov) { (ov.disposers || []).forEach(fn => { try { fn(); } catch (_) {} }); ov.disposers = []; } }
  function closeOverlay() {
    if (!ov) return;
    const cur = ov; ov = null;
    (cur.disposers || []).forEach(fn => { try { fn(); } catch (_) {} });
    document.removeEventListener("keydown", cur.keyHandler, true);
    window.removeEventListener("resize", cur.onResize);
    cur.node.classList.add("is-closing");
    setTimeout(() => cur.node.remove(), 180);
    if (cur.opener && document.contains(cur.opener)) { try { cur.opener.focus({ preventScroll: true }); } catch (_) {} }
  }

  async function openOverlay(slug, force = false, opener = null) {
    const live = ((data && data.rows) || []).find(r => r.marketId === slug) || { marketId: slug, name: slug, status: "Upcoming" };
    if (ov) { document.removeEventListener("keydown", ov.keyHandler, true); window.removeEventListener("resize", ov.onResize); (ov.disposers || []).forEach(fn => { try { fn(); } catch (_) {} }); ov.node.remove(); ov = null; }
    const node = document.createElement("div");
    node.className = "lm-overlay dt-drawer-ignore";
    node.innerHTML = `
      <div class="lm-panel" role="dialog" aria-modal="true" aria-label="${esc(live.name)} details" tabindex="-1">
        <header class="lm-head">
          <span class="lm-avatar lg" data-status="${esc(live.status)}" aria-hidden="true">${esc(initials(live.name))}</span>
          <div class="lm-head-main"><h2>${esc(live.name)}</h2><div class="lm-tags"><span class="lm-sub-line">Loading the full details…</span></div></div>
          <button class="btn btn-ghost lm-x" type="button" data-ov="close" title="Close (Esc)" aria-label="Close">×</button>
        </header>
        <div class="lm-body"><div class="lm-loading"><i></i><i></i><i></i><i></i></div></div>
      </div>`;
    document.body.appendChild(node);
    const keyHandler = (e) => { if (e.key === "Escape") { e.stopPropagation(); closeOverlay(); } };
    document.addEventListener("keydown", keyHandler, true);
    const onResize = () => placeIndicator(false);
    window.addEventListener("resize", onResize);
    ov = { node, keyHandler, onResize, slug, d: null, tab: ov && ov.slug === slug ? ov.tab : "overview", whatIf: null, disposers: [], opener };
    node.addEventListener("mousedown", (e) => { if (e.target === node) closeOverlay(); });
    node.addEventListener("click", onOverlayClick);
    node.addEventListener("keydown", onTabKeys);
    node.querySelector(".lm-panel").focus({ preventScroll: true });
    const mine = ov;
    try {
      mine.d = await api.market.details(slug, force);
      if (ov !== mine) return;
      drawOverlay();
    } catch (e) {
      if (ov !== mine) return;
      node.querySelector(".lm-body").innerHTML = `<div class="lm-notice"><b>Could not load this IPO's details.</b><span>${esc((e && e.message) || e)}</span><span class="muted">Check your connection and try again.</span><button class="btn btn-sm" type="button" data-ov="refresh">Try again</button></div>`;
      node.querySelector(".lm-tags").innerHTML = `<span class="lm-sub-line">Failed to load</span>`;
    }
  }

  // Listing outcome for the overlay: listing price vs issue price.
  function listingOfDetail(d) {
    const price = Number(d.listingPrice) || 0;
    const issue = d.priceHigh || 0;
    let gain = Number(d.listingGainPercent);
    if (!Number.isFinite(gain) || gain === 0) gain = price && issue ? (price / issue - 1) * 100 : 0;
    return { price, issue, gain: Math.round(gain * 100) / 100 };
  }

  function drawOverlay() {
    const d = ov.d, node = ov.node;
    const panel = node.querySelector(".lm-panel");
    panel.innerHTML = `
      <header class="lm-head">
        <span class="lm-avatar lg" data-status="${esc(d.status)}" aria-hidden="true">${esc(initials(d.name))}</span>
        <div class="lm-head-main">
          <h2>${esc(d.name)}${d.aliasName && !String(d.name || "").toLowerCase().startsWith(String(d.aliasName).toLowerCase()) ? ` <small>${esc(d.aliasName)}</small>` : ""}</h2>
          <div class="lm-tags">${statusTag(d.status)}${d.board ? tag(d.board) : ""}${d.exchange ? tag(d.exchange) : ""}${d.issueKind ? tag(d.issueKind) : ""}${d.tentative ? tag("Tentative", "badge-warn") : ""}<span class="lm-sub-line">Fetched ${esc(new Date(d.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}</span></div>
        </div>
        <button class="btn btn-ghost lm-x" type="button" data-ov="close" title="Close (Esc)" aria-label="Close">×</button>
      </header>
      <nav class="lm-tabs" role="tablist" aria-label="Sections">
        ${TABS.map(([k, label]) => `<button type="button" role="tab" class="lm-tab" id="lm-tab-${k}" data-tab="${k}" aria-controls="lm-pane" aria-selected="${k === ov.tab}" tabindex="${k === ov.tab ? 0 : -1}">${esc(label)}</button>`).join("")}
        <span class="lm-tab-ind" aria-hidden="true"></span>
      </nav>
      <div class="lm-body" id="lm-pane" role="tabpanel"></div>
      <footer class="lm-foot">
        <button class="btn" type="button" data-ov="refresh"><span class="lm-spin-ico" aria-hidden="true">⟳</span> Refresh data</button>
        <span class="grow"></span>
        <button class="btn" type="button" data-ov="close">Close</button>
      </footer>`;
    placeIndicator(false);
    renderPane(false);
  }

  // The sliding highlight under the active tab.
  function placeIndicator(animate = true) {
    if (!ov) return;
    const nav = ov.node.querySelector(".lm-tabs"), ind = nav && nav.querySelector(".lm-tab-ind"), act = nav && nav.querySelector(".lm-tab[aria-selected='true']");
    if (!ind || !act) return;
    if (!animate) ind.style.transition = "none";
    ind.style.width = act.offsetWidth + "px";
    ind.style.transform = `translateX(${act.offsetLeft}px)`;
    if (!animate) { void ind.offsetWidth; ind.style.transition = ""; }
    if (animate && act.scrollIntoView) act.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }

  function selectTab(key, focus = false) {
    if (!ov || !ov.d || ov.tab === key) return;
    ov.tab = key;
    ov.node.querySelectorAll(".lm-tab").forEach(b => { const on = b.dataset.tab === key; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    placeIndicator(true);
    renderPane(true);
  }
  function onTabKeys(e) {
    const t = e.target.closest && e.target.closest(".lm-tab");
    if (!t || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const keys = TABS.map(x => x[0]); let i = keys.indexOf(t.dataset.tab);
    i = e.key === "Home" ? 0 : e.key === "End" ? keys.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + keys.length) % keys.length;
    selectTab(keys[i], true);
  }

  function renderPane(animate) {
    if (!ov || !ov.d) return;
    disposePane();
    const pane = ov.node.querySelector("#lm-pane");
    const builders = { overview: paneOverview, gmp: paneGmp, subscription: paneSubscription, lots: paneLots, reservation: paneReservation, financials: paneFinancials, company: paneCompany };
    let out;
    try { out = (builders[ov.tab] || paneOverview)(ov.d); }
    catch (e) { out = { html: emptyBlock("This section could not be shown", "The data for it was not in a format the app recognised.") }; }
    pane.setAttribute("aria-labelledby", `lm-tab-${ov.tab}`);
    pane.innerHTML = `<div class="lm-pane${animate ? " lm-pane-in" : ""}">${out.html}</div>`;
    pane.scrollTop = 0;
    if (out.mount) { const r = out.mount(pane); if (typeof r === "function") ov.disposers.push(r); else if (Array.isArray(r)) ov.disposers.push(...r); }
  }

  // ---- Overview ------------------------------------------------------------
  function timelineSteps(d) {
    const dt = d.dates || {}, est = d.datesEstimated || {};
    return [
      { label: "Opens", date: dt.open, note: "Bidding starts" },
      { label: "Closes", date: dt.close, note: "Last day to apply" },
      { label: "Allotment", date: dt.allotment, est: est.allotment, note: "Basis of allotment" },
      { label: "Refund & credit", date: dt.refund, est: est.refund, note: "Funds unblocked, shares credited" },
      { label: "Listing", date: dt.listing, est: est.listing, note: d.exchange || "First trading day" }
    ].filter(s => s.date);
  }
  function stepperHtml(steps) {
    const m = railModel(steps);
    return `<ol class="lm-stepper" aria-label="Timeline${m.marker > 0 ? " — " + esc(NOW_TITLE(steps, m)) : ""}">${steps.map((s, i) => `
          <li class="is-${m.st[i]}${m.marker === i ? " has-now" : ""}"${segAttr(m, i)}>${nowDot(steps, m, i)}<i></i><span>${esc(s.label)}</span><b>${esc(dFull(s.date))}</b><em>${esc(dWeekday(s.date))}${s.est ? " · estimated" : m.st[i] === "now" ? " · today" : ""}</em><small>${esc(s.note)}</small></li>`).join("")}</ol>`;
  }
  function paneOverview(d) {
    const g = d.gmp || {}, sub = d.subscription, price = d.priceHigh || 0;
    const retail1 = (d.lotTable || []).find(r => r.category === "retail" && r.bound === "min");
    const hasGmp = g.current || g.current === 0 ? (g.observations && g.observations.length) || g.current : false;
    const steps = timelineSteps(d);
    const listed = d.status === "Listed", L = listingOfDetail(d);
    const timeline = steps.length ? `
      <section class="lm-sec"><h4>Timeline</h4>
        ${stepperHtml(steps)}
        <p class="lm-note">The line moves with the clock between steps. Refunds and share credit happen on the next working day after allotment (weekends and exchange holidays skipped).</p>
      </section>` : "";
    const holding = d.promoterHoldingPre ? `${pct(d.promoterHoldingPre)} → ${d.promoterHoldingPost ? pct(d.promoterHoldingPost) : "—"}` : "";
    const fo = (x) => x ? `${x.shares ? num(x.shares) + " shares" : ""}${x.shares && x.crore ? " · " : ""}${x.crore ? "₹" + num(x.crore) + " Cr" : ""}` : "";
    return { html: `
      ${d.warnings && d.warnings.length ? `<div class="lm-notice warn">${d.warnings.map(esc).join("<br>")}</div>` : ""}
      <div class="lm-kpis">
        ${kpi("Price band", price ? `${d.priceLow && d.priceLow !== price ? num(d.priceLow) + " – " : ""}${num(price)}` : "—", d.faceValue ? `Face value ₹${num(d.faceValue)}` : "")}
        ${kpi("Lot size", d.lotSize ? `${num(d.lotSize)} shares` : "—", retail1 ? `Min. ${inr0(retail1.amount)}` : d.minInvestment ? `Min. ${inr0(d.minInvestment)}` : "")}
        ${kpi("Issue size", d.issueSizeCr ? `₹${num(d.issueSizeCr)} Cr` : "—", `${d.issueShares ? num(d.issueShares) + " shares" : ""}${d.issueSizeEstimated ? " (estimated)" : ""}`)}
        ${listed ? `
        ${kpi("Listing price", L.price ? inr2(L.price) : "—", L.price ? (d.dates.listing ? "On " + dShort(d.dates.listing) : "") : "Not published yet", tone(L.gain))}
        ${kpi("Listing gain", L.price && L.issue ? `${L.gain > 0 ? "+" : ""}${pct(L.gain)}` : "—", L.issue ? `Issue price ${inr0(L.issue)}` : "", tone(L.gain))}` : `
        ${kpi("GMP now", hasGmp ? inr0(g.current) : "—", g.percent ? `${g.percent > 0 ? "+" : ""}${pct(g.percent, 1)}${g.asOf ? " · " + dShort(g.asOf) + (g.asOfTime ? " " + g.asOfTime : "") : ""}` : "", tone(g.current))}
        ${kpi("Est. listing", price && hasGmp ? inr0(price + g.current) : "—", g.min != null && g.max != null ? `GMP range ${inr0(g.min)} to ${inr0(g.max)}` : "")}`}
        ${kpi("Subscription", sub && sub.total != null ? sx(sub.total) : "—", sub ? `QIB ${sx(sub.qib)} · NII ${sx(sub.nii)} · Retail ${sx(sub.retail)}` : "Not published yet")}
      </div>
      ${timeline}
      <section class="lm-sec"><h4>Issue details</h4>
        <dl class="lm-defs">
          ${defRow("Issue type", esc(d.issueType))}${defRow("Structure", esc(d.issueKind))}
          ${defRow("Fresh issue", fo(d.freshIssue))}${defRow("Offer for sale", fo(d.offerForSale))}
          ${defRow("Retail portion", d.retailPortion ? pct(d.retailPortion) : "")}${defRow("Minimum investment", d.minInvestment ? inr0(d.minInvestment) : "")}
          ${defRow("Listing on", esc(d.exchange))}${defRow("Registrar", esc(d.registrar))}
          ${defRow("Lead managers", esc(d.leadManagers))}${defRow("Anchor bidding", d.dates.anchor ? dFull(d.dates.anchor) : "")}
          ${defRow("DRHP approved", d.drhpApproved ? dFull(d.drhpApproved) : "")}${defRow("Promoter holding (pre → post)", holding)}
          ${defRow("Incorporated", esc(d.incorporated))}${defRow("Employees", esc(d.employees))}
          ${d.lastClose ? defRow("Last close", `${inr2(d.lastClose.price)} ${d.lastClose.percent ? `<span class="${tone(d.lastClose.percent)}">(${d.lastClose.percent > 0 ? "+" : ""}${pct(d.lastClose.percent)})</span>` : ""}`) : ""}
          ${d.high52 ? defRow("52-week high / low", `${inr2(d.high52)} / ${inr2(d.low52)}`) : ""}
        </dl>
      </section>` };
  }

  // ---- GMP -------------------------------------------------------------------
  function gmpItems(obs) {
    return obs.map(o => {
      const p = dparts(o.date), tm = /^(\d{2}):(\d{2})$/.exec(o.time || "");
      const x = p ? Date.UTC(p.y, p.m - 1, p.d, tm ? +tm[1] : 12, tm ? +tm[2] : 0) : 0;
      return { label: `${p ? p.d : ""} ${p ? MONTHS[p.m - 1] : ""}${o.time ? " " + o.time : ""}`.trim(), value: o.gmp, x };
    });
  }
  function paneGmp(d) {
    const g = d.gmp || {}, obs = g.observations || [], price = d.priceHigh || 0;
    const listed = d.status === "Listed", L = listingOfDetail(d);
    if (!obs.length && !g.current) return { html: emptyBlock("No GMP yet", "Grey-market premium appears here once it starts trading. It is unofficial and can change quickly.") };
    const items = gmpItems(obs);
    const rows = obs.slice().reverse().map(o => `<tr><td>${esc(dFull(o.date))}${o.time ? ` <span class="muted">${esc(o.time)}</span>` : ""}</td><td class="text-right ${tone(o.gmp)}"><b>${inr0(o.gmp)}</b></td><td class="text-right ${tone(o.change)}">${o.change == null ? "—" : o.change === 0 ? inr0(0) : signedInr(o.change)}</td><td class="text-right">${pct(o.gmpPercent, 1)}</td><td class="text-right">${o.indicativePrice ? inr0(o.indicativePrice) : "—"}</td></tr>`).join("");
    return { html: `
      <div class="lm-kpis lm-kpis-4">
        ${kpi(listed ? "Last GMP" : "GMP now", inr0(g.current), g.percent ? `${g.percent > 0 ? "+" : ""}${pct(g.percent, 1)} of the upper band` : "", tone(g.current))}
        ${kpi("Indicative price", price ? inr0(g.indicative || price + g.current) : "—", price ? `Upper band ${inr0(price)} + GMP` : "")}
        ${kpi("Recorded range", g.min != null && g.max != null ? `${inr0(g.min)} – ${inr0(g.max)}` : "—", `${obs.length} observation${obs.length === 1 ? "" : "s"}`)}
        ${listed && L.price ? kpi("Actual listing price", inr2(L.price), L.issue ? `${L.gain > 0 ? "+" : ""}${pct(L.gain)} over the issue price` : "", tone(L.gain)) : kpi("Last updated", g.asOf ? dFull(g.asOf) : "—", g.asOfTime || "")}
      </div>
      <section class="lm-sec"><h4>GMP trend</h4>
        <div class="lm-chart" id="lm-gmp-chart">${items.length > 1 ? "" : emptyBlock("Not enough observations", "A trend line needs at least two readings.")}</div>
        <p class="lm-note">Unofficial grey-market figure — not published by any exchange, and not a promise of the listing price.${g.source === "backup" ? " This GMP comes from the backup source (the main source had none), so the history is shorter." : ""}</p>
      </section>
      ${rows ? `<section class="lm-sec"><h4>All observations</h4><div class="lm-scroll"><table class="table lm-table"><thead><tr><th>Date &amp; time</th><th class="text-right">GMP</th><th class="text-right">Change</th><th class="text-right">GMP %</th><th class="text-right">Indicative price</th></tr></thead><tbody>${rows}</tbody></table></div></section>` : ""}`,
      mount: (pane) => {
        const el = pane.querySelector("#lm-gmp-chart");
        if (!el || items.length < 2) return null;
        return mountResponsive(el, (w, first) => lineChart(items, { width: w, height: w < 520 ? 240 : 300, format: (v) => "₹" + num(v), zero: false, animate: first, aria: "GMP over time" }));
      } };
  }

  // ---- Subscription ------------------------------------------------------------
  const SUB_LABEL = { qib: "QIB", nii: "NII (all HNI)", bhni: "bHNI  (above ₹10 L)", shni: "sHNI  (₹2–10 L)", retail: "Retail", employee: "Employee", shareholder: "Shareholder", total: "Total" };
  const SUB_SHORT = { qib: "QIB", nii: "NII", bhni: "bHNI", shni: "sHNI", retail: "Retail", employee: "Employee", shareholder: "Shareholder", total: "Total" };
  function catTable(map, cols) {
    const rows = Object.entries(map || {}).map(([k, v]) => `<tr><td>${esc(SUB_SHORT[k] || ({ fii: "FIIs", dii: "DIIs", "mutual fund": "Mutual funds", other: "Others" }[k]) || k)}</td>${cols.map(([f, fmtFn]) => `<td class="text-right">${v[f] != null ? fmtFn(v[f]) : "—"}</td>`).join("")}</tr>`).join("");
    return rows ? `<div class="lm-scroll"><table class="table lm-table"><thead><tr><th>Category</th>${cols.map(([, , label]) => `<th class="text-right">${esc(label)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>` : "";
  }
  function paneSubscription(d) {
    const sub = d.subscription;
    if (!sub) {
      const when = d.dates && d.dates.open && d.status === "Upcoming" ? `Bidding opens on ${dFull(d.dates.open)} — figures appear once the exchanges publish them.` : "Live subscription figures have not been published yet.";
      return { html: emptyBlock("No subscription data yet", when) };
    }
    const keys = ["qib", "nii", "bhni", "shni", "retail", "employee", "shareholder", "total"].filter(k => sub[k] != null);
    const max = Math.max(...keys.map(k => sub[k]), 1);
    const bars = keys.map((k, i) => `<div class="lm-bar ${k === "total" ? "is-total" : ""}" style="--w:${Math.max(1.2, sub[k] / max * 100).toFixed(1)}%;--d:${i * 55}ms"><span>${esc(SUB_LABEL[k])}</span><div><i></i></div><b>${sx(sub[k])}</b></div>`).join("");
    const days = sub.dayWise || [];
    const dayCols = ["qib", "nii", "bhni", "shni", "retail", "employee", "total"].filter(k => days.some(r => r[k] != null));
    const dayMax = Math.max(1, ...days.flatMap(r => dayCols.map(k => r[k] || 0)));
    const dayTable = days.length ? `<div class="lm-scroll"><table class="table lm-table lm-heat"><thead><tr><th>As on</th>${dayCols.map(k => `<th class="text-right">${esc(SUB_SHORT[k])}</th>`).join("")}</tr></thead><tbody>${days.map(r => `<tr><td>Day ${esc(r.day)} <span class="muted">${esc(r.date ? dShort(r.date) : "")}${r.time ? " " + esc(r.time) : ""}</span></td>${dayCols.map(k => `<td class="text-right" style="--h:${Math.min(1, (r[k] || 0) / dayMax).toFixed(3)}">${r[k] != null ? sx(r[k]) : "—"}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : "";
    const n0 = (v) => num(v), n2 = (v) => num(Math.round(v * 100) / 100);
    const shares = catTable(sub.shares, [["offer", n0, "Shares offered"], ["applied", n0, "Shares applied"], ["times", sx, "Times"]]);
    const apps = catTable(sub.applications, [["offer", n0, "Reserved"], ["applied", n0, "Applications"], ["times", sx, "Times"]]);
    const cr = catTable(sub.crore, [["offer", n2, "Offered (₹ Cr)"], ["applied", n2, "Demand (₹ Cr)"], ["times", sx, "Times"]]);
    const totalItems = days.filter(r => r.total != null).map(r => ({ label: `Day ${r.day}`, value: r.total }));
    return { html: `
      <div class="lm-headline"><div><span class="muted">Subscribed overall</span><b>${sub.total != null ? sx(sub.total) : "—"}</b></div>
        <span class="muted">${sub.asOf ? `As of ${esc(dFull(sub.asOf))}${sub.asOfTime ? " " + esc(sub.asOfTime) : ""}` : ""}${sub.totalApplications ? ` · ${num(sub.totalApplications)} applications` : ""}</span></div>
      <section class="lm-sec"><h4>By category</h4><div class="lm-bars">${bars}</div></section>
      ${days.length ? `<section class="lm-sec"><h4>Day by day</h4>${dayTable}${totalItems.length > 1 ? `<div class="lm-chart" id="lm-sub-chart"></div>` : ""}</section>` : ""}
      <section class="lm-sec lm-accs">${acc("Shares offered vs applied", shares)}${acc("By number of applications", apps)}${acc("Demand in ₹ crore", cr)}</section>`,
      mount: (pane) => {
        const el = pane.querySelector("#lm-sub-chart");
        if (!el || totalItems.length < 2) return null;
        return mountResponsive(el, (w, first) => lineChart(totalItems, { width: w, height: 200, format: (v) => sx(v), zero: true, animate: first, aria: "Total subscription by day" }));
      } };
  }

  // ---- Lots & profit -----------------------------------------------------------------
  function profitTable(d, gmpNow) {
    const rows = (d.lotTable || []).map(r => { const profit = r.shares * gmpNow; return { ...r, profit, ret: r.amount > 0 ? profit / r.amount * 100 : 0 }; });
    const CAT = { retail: "Retail", shni: "sHNI", bhni: "bHNI" };
    return rows.length ? `<div class="lm-scroll"><table class="table lm-table"><thead><tr><th>Category</th><th class="text-right">Lots</th><th class="text-right">Shares</th><th class="text-right">Amount</th><th class="text-right">Profit at GMP</th><th class="text-right">Return</th></tr></thead>
      <tbody>${rows.map(p => `<tr><td>${esc(CAT[p.category] || p.category)} <span class="muted">${p.bound}</span></td><td class="text-right">${num(p.lots)}</td><td class="text-right">${num(p.shares)}</td><td class="text-right">${inr0(p.amount)}</td><td class="text-right ${tone(p.profit)}"><b>${signedInr(p.profit)}</b></td><td class="text-right ${tone(p.ret)}">${p.ret.toFixed(1)}%</td></tr>`).join("")}</tbody></table></div>` : emptyBlock("Lot sizes not available yet", "They appear once the price band is announced.");
  }
  function paneLots(d) {
    const g = d.gmp || {};
    const live = g.current || 0;
    const note = `${d.lotTableComputed ? "Lot sizes are calculated from the price band (retail up to ₹2 L, sHNI ₹2–10 L, bHNI above) because the lot table is not published yet. " : ""}Profit = shares × GMP, before brokerage and taxes. It is only realised if shares are allotted and the premium holds at listing.`;
    return { html: `
      <section class="lm-sec"><h4>Profit estimate</h4>
        <div class="lm-whatif"><label for="lm-whatif">If GMP is</label><div class="lm-money"><span>₹</span><input id="lm-whatif" type="number" step="1" value="${ov.whatIf != null ? ov.whatIf : live}"></div>
          <button class="btn btn-sm" type="button" data-ov="resetgmp">Use live GMP (${inr0(live)})</button></div>
        <div id="lm-profit">${profitTable(d, ov.whatIf != null ? ov.whatIf : live)}</div>
        <p class="lm-note">${esc(note)}</p></section>`,
      mount: (pane) => {
        const input = pane.querySelector("#lm-whatif"), out = pane.querySelector("#lm-profit");
        if (!input) return null;
        const on = () => { const v = Number(input.value); ov.whatIf = input.value !== "" && Number.isFinite(v) ? v : null; out.innerHTML = profitTable(d, ov.whatIf != null ? ov.whatIf : live); };
        input.addEventListener("input", on);
        return () => input.removeEventListener("input", on);
      } };
  }

  // ---- Reservation ----------------------------------------------------------------------
  const RES_LABEL = { anchor: "Anchor investors", qib: "QIB", nii: "NII (HNI)", bhni: "bHNI  (above ₹10 L)", shni: "sHNI  (₹2–10 L)", retail: "Retail", employee: "Employee", shareholder: "Shareholder", marketMaker: "Market maker", total: "Total" };
  const RES_COLOR = { anchor: "var(--c-info)", qib: "var(--c-brand)", nii: "var(--c-success)", bhni: "var(--c-success)", shni: "color-mix(in oklab, var(--c-success) 62%, var(--c-text-muted))", retail: "var(--c-warn)", employee: "color-mix(in oklab, var(--c-brand) 55%, var(--c-warn))", shareholder: "color-mix(in oklab, var(--c-danger) 60%, var(--c-warn))", marketMaker: "var(--c-text-muted)" };
  function paneReservation(d) {
    const r = d.reservation;
    if (!r) return { html: emptyBlock("Reservation not published", "The split of shares between investor categories is not available yet.") };
    const keys = Object.keys(r).filter(k => k !== "total");
    // Show the finer bHNI / sHNI split when it is published, otherwise the combined NII row (never both).
    const split = !!(r.bhni || r.shni);
    const segs = keys.filter(k => !(split ? k === "nii" : (k === "bhni" || k === "shni"))).filter(k => r[k].percent > 0);
    const rows = Object.entries(r).map(([k, v]) => `<tr class="${k === "total" ? "is-total" : ""}"><td>${k === "total" ? "" : `<i class="lm-dot" style="background:${RES_COLOR[k] || "var(--c-border)"}"></i>`}${esc(RES_LABEL[k] || k)}</td><td class="text-right">${num(v.shares)}</td><td class="text-right">${v.percent ? pct(v.percent) : "—"}</td><td class="text-right">${v.maxAllottees ? num(v.maxAllottees) : "—"}</td></tr>`).join("");
    return { html: `
      <section class="lm-sec"><h4>Who gets how much</h4>
        ${segs.length ? `<div class="lm-stack" role="img" aria-label="Share of the issue by category">${segs.map((k, i) => `<span style="flex:${r[k].percent};background:${RES_COLOR[k] || "var(--c-border)"};--d:${i * 70}ms" title="${esc(RES_LABEL[k] || k)} ${pct(r[k].percent)}"></span>`).join("")}</div>
        <div class="lm-legend">${segs.map(k => `<span><i class="lm-dot" style="background:${RES_COLOR[k] || "var(--c-border)"}"></i>${esc(RES_LABEL[k] || k)} <b>${pct(r[k].percent, 1)}</b></span>`).join("")}</div>` : ""}
        <div class="lm-scroll"><table class="table lm-table"><thead><tr><th>Category</th><th class="text-right">Shares offered</th><th class="text-right">% of issue</th><th class="text-right">Max allottees</th></tr></thead><tbody>${rows}</tbody></table></div>
      </section>` };
  }

  // ---- Financials ---------------------------------------------------------------------------
  const VAL_LABEL = { eps: "EPS (₹)", pe: "P/E", pb: "Price / book", ronw: "RoNW", roe: "ROE", roce: "ROCE", patMargin: "PAT margin", marketCap: "Market cap", debtEquity: "Debt / equity" };
  const VAL_UNIT = { ronw: "%", roe: "%", roce: "%", patMargin: "%", marketCap: " Cr" };
  function paneFinancials(d) {
    const fin = d.financials, val = d.valuation, peers = d.peers;
    if (!fin && !val && !peers) return { html: emptyBlock("No financial data yet", "Financials and valuation appear once the offer document is summarised.") };
    const valHtml = val ? `<div class="lm-vals">${Object.entries(val).map(([k, v]) => {
      const u = VAL_UNIT[k] || "";
      const body = typeof v === "object" ? `<span class="lm-pv"><b>${v.pre != null ? num(v.pre) : "—"}</b><small>pre-IPO</small></span>${v.post != null ? `<span class="lm-pv"><b class="lm-post">${num(v.post)}</b><small>post-IPO</small></span>` : ""}` : `<b>${k === "marketCap" ? "₹" : ""}${num(v)}${u}</b>`;
      return `<div class="lm-val"><span>${esc(VAL_LABEL[k] || k)}</span><div>${body}</div></div>`;
    }).join("")}</div>` : "";
    let finHtml = "";
    if (fin) {
      finHtml = `<div class="lm-scroll"><table class="table lm-table lm-fin"><thead><tr><th>₹ crore</th>${fin.columns.map(c => `<th class="text-right">${esc(c)}</th>`).join("")}</tr></thead><tbody>${fin.rows.map(r => {
        return `<tr><td>${esc(r.label)}</td>${r.values.map(x => `<td class="text-right ${r.key === "pat" ? tone(x) : ""}">${x == null ? "—" : fmt.acct(x, 2)}</td>`).join("")}</tr>`;
      }).join("")}</tbody></table></div>`;
    }
    const peerHtml = peers && peers.rows.length ? `<div class="lm-scroll"><table class="table lm-table"><thead><tr>${(peers.columns || ["Company", ...peers.rows[0].slice(1).map((_, i) => `Metric ${i + 1}`)]).map((c, i) => `<th class="${i ? "text-right" : ""}">${esc(c)}</th>`).join("")}</tr></thead><tbody>${peers.rows.map(r => `<tr>${r.map((c, i) => `<td class="${i ? "text-right" : ""}">${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : "";
    return { html: `${valHtml ? `<section class="lm-sec"><h4>Valuation</h4>${valHtml}</section>` : ""}${finHtml ? `<section class="lm-sec"><h4>Financials</h4>${finHtml}</section>` : ""}${peerHtml ? `<section class="lm-sec"><h4>Peer comparison</h4>${peerHtml}</section>` : ""}` };
  }

  // ---- Company ---------------------------------------------------------------------------------
  const paras = (b) => b ? [...(b.paragraphs || []).map(p => `<p>${esc(p)}</p>`), ...(b.rows || []).length ? [`<div class="lm-scroll"><table class="table lm-table"><tbody>${b.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`] : []].join("") : "";
  const bullets = (b) => b && b.paragraphs && b.paragraphs.length ? `<ul class="lm-list">${b.paragraphs.map(p => `<li>${esc(p)}</li>`).join("")}</ul>` : "";
  function contactCard(title, c) {
    if (!c) return "";
    return `<div class="lm-contact"><b>${esc(title)}</b>${c.address ? `<span>${esc(c.address)}</span>` : ""}${c.phone ? `<span><em>Phone</em>${esc(c.phone)}</span>` : ""}${c.email ? `<span><em>Email</em>${esc(c.email)}</span>` : ""}${c.website ? `<span><em>Website</em>${esc(c.website)}</span>` : ""}</div>`;
  }
  function paneCompany(d) {
    const parts = [
      d.about ? `<section class="lm-sec"><h4>About the company</h4><div class="lm-prose">${paras(d.about)}</div></section>` : "",
      d.promoters ? `<section class="lm-sec"><h4>Promoters</h4><p>${esc(d.promoters)}</p>${d.promoterHoldingPre ? `<div class="lm-holding"><span>Before the issue <b>${pct(d.promoterHoldingPre)}</b></span><span>After the issue <b>${d.promoterHoldingPost ? pct(d.promoterHoldingPost) : "—"}</b></span></div>` : ""}</section>` : "",
      d.objectives ? `<section class="lm-sec"><h4>Objects of the issue</h4><div class="lm-prose">${paras(d.objectives)}</div></section>` : "",
      d.anchorInvestors ? `<section class="lm-sec"><h4>Anchor investors</h4><div class="lm-prose">${paras(d.anchorInvestors)}</div></section>` : "",
      (d.strengths || d.risks) ? `<section class="lm-sec lm-two"><div class="lm-pro"><h4>Strengths</h4>${bullets(d.strengths) || `<p class="muted">Not listed.</p>`}</div><div class="lm-con"><h4>Risks</h4>${bullets(d.risks) || `<p class="muted">Not listed.</p>`}</div></section>` : "",
      d.contact ? `<section class="lm-sec"><h4>Contact</h4><div class="lm-contacts">${contactCard("Company", d.contact.company)}${contactCard("Registrar", d.contact.registrar)}</div></section>` : ""
    ].filter(Boolean);
    return { html: parts.length ? parts.join("") : emptyBlock("No company profile yet", "Business description, promoters and risks appear once the offer document is summarised.") };
  }

  async function onOverlayClick(ev) {
    const t = ev.target.closest("[data-ov],[data-tab]");
    if (!t || !ov) return;
    if (t.dataset.tab) return selectTab(t.dataset.tab);
    const act = t.dataset.ov;
    if (act === "close") return closeOverlay();
    if (act === "resetgmp") { ov.whatIf = null; return renderPane(false); }
    if (act === "refresh") { const s = ov.slug; return openOverlay(s, true, ov.opener); }
  }

  // Leaving the IPO screen while a detail overlay is open must not leave it floating over another view.
  const onHash = () => { closeOverlay(); if (!document.contains(host)) window.removeEventListener("hashchange", onHash); };
  window.addEventListener("hashchange", onHash);

  host.addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-act]");
    if (!b) { const c = ev.target.closest(".lm-card[data-slug]"); if (c && !c.classList.contains("lm-skel")) openOverlay(c.dataset.slug, false, c); return; }
    const id = b.dataset.id, act = b.dataset.act;
    if (act === "details") return openOverlay(id, false, b.closest(".lm-card"));
    if (act === "retry") return load(true);
    if (act === "clear") { q = ""; statusF = "all"; boardF = "all"; prefs.set(P.status, statusF); prefs.set(P.board, boardF); $("#lm-q").value = ""; $("#lm-status").value = "all"; $("#lm-board").value = "all"; return draw(); }
  });
  host.addEventListener("keydown", (ev) => {
    const c = ev.target.classList && ev.target.classList.contains("lm-card") ? ev.target : null;
    if (c && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); openOverlay(c.dataset.slug, false, c); }
  });
  $("#lm-q").addEventListener("input", (e) => { clearTimeout(searchTimer); const v = e.target.value.trim().toLowerCase(); searchTimer = setTimeout(() => { q = v; draw(); }, 120); });
  $("#lm-status").addEventListener("change", (e) => { statusF = e.target.value; prefs.set(P.status, statusF); draw(); });
  $("#lm-board").addEventListener("change", (e) => { boardF = e.target.value; prefs.set(P.board, boardF); draw(); });
  $("#lm-sort").addEventListener("change", (e) => { sortF = e.target.value; prefs.set(P.sort, sortF); draw(); });
  $("#lm-rev").addEventListener("click", () => { revF = !revF; prefs.set(P.rev, revF); paintRev(); draw(); });
  $("#lm-refresh").addEventListener("click", () => load(true));

  return { load: (force) => load(force), loaded: () => !!data, close: closeOverlay, openDetail: (slug) => { if (slug) return openOverlay(String(slug), false, null); } };
}
