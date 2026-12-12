// ============================================================================
// js/app.js — page controller: three tabs (Live market · GMP Board · Calendar),
// theme, and the "data status" chip. The tabs themselves are the original views.
// ============================================================================
import { api } from "./api.js";
import { prefs } from "./ui-prefs.js";
import { mountLiveMarket } from "./views/live-market.js";
import { mountGmpBoard } from "./views/gmp-board.js";
import { mountCalendar } from "./views/calendar.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
const TABS = ["live", "gmp", "calendar"];
const TITLES = { live: "Live market", gmp: "GMP Board", calendar: "Calendar" };
const hhmm = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };

// ---------------------------------------------------------------- theme
const THEMES = ["midnight", "dark", "light"];
const THEME_ICON = { midnight: "☾", dark: "◐", light: "☼" };
function paintTheme() {
  const t = document.documentElement.getAttribute("data-theme") || "midnight";
  const b = $("#btn-theme"); b.textContent = THEME_ICON[t] || "☼"; b.title = `Theme: ${t} (click to change)`;
}
$("#btn-theme").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  const next = THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length];
  document.documentElement.setAttribute("data-theme", next);
  prefs.set("theme", next); paintTheme();
});
paintTheme();

// ---------------------------------------------------------------- tabs
const panes = { live: $("#pane-live"), gmp: $("#pane-gmp"), calendar: $("#pane-calendar") };
const views = { live: null, gmp: null, calendar: null };
let active = null;

function tabFromHash() {
  const seg = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (seg[0] === "ipo") seg.shift();                                   // links made for the desktop app: #/ipo/gmp
  return TABS.includes(seg[0]) ? seg[0] : "live";
}

function mount(tab) {
  if (views[tab]) return views[tab];
  // Each tab is an add-on of the others: if one cannot even start, the other tabs stay usable.
  try {
    if (tab === "live") views.live = mountLiveMarket(panes.live);
    else if (tab === "gmp") views.gmp = mountGmpBoard(panes.gmp);
    else views.calendar = mountCalendar(panes.calendar, {
      // choosing an IPO in the calendar opens its details in the Live market tab
      onOpenIpo: (slug) => { show("live", { push: true }); try { const v = views.live; if (v && v.openDetail) v.openDetail(slug); } catch (e) { console.error("[app] could not open the IPO details", e); } }
    });
  } catch (e) {
    console.error(`[app] ${TITLES[tab]} failed to start`, e);
    panes[tab].innerHTML = `<div class="lm-notice"><b>The ${esc(TITLES[tab])} tab could not be shown.</b><span class="muted">The other tabs are not affected.</span></div>`;
    return null;
  }
  return views[tab];
}

function show(tab, { push = false } = {}) {
  if (!TABS.includes(tab)) tab = "live";
  const changed = tab !== active;
  active = tab;
  for (const t of TABS) panes[t].hidden = t !== tab;
  document.querySelectorAll("#ipo-tabs [data-tab]").forEach((b) => {
    const on = b.dataset.tab === tab; b.classList.toggle("btn-primary", on); b.setAttribute("aria-selected", String(on));
  });
  document.title = `${TITLES[tab]} · IPO Radar`;
  const want = `#/${tab}`;
  if (location.hash !== want) { try { (push && changed ? history.pushState : history.replaceState).call(history, null, "", want); } catch (_) { /* file:// preview */ } }
  const v = mount(tab);
  if (v && !v.loaded()) v.load(false);
}

$("#ipo-tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) show(b.dataset.tab, { push: true }); });
const onNav = () => { const t = tabFromHash(); if (t !== active) show(t); };
window.addEventListener("hashchange", onNav);
window.addEventListener("popstate", onNav);

// ---------------------------------------------------------------- data status chip
const FEED_NAMES = { market: "Live market list", details: "IPO details", gmp: "GMP Board", calendar: "Calendar", holidays: "Exchange holidays" };
const FEED_ORDER = ["market", "details", "gmp", "calendar", "holidays"];
const ago = (iso) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (!Number.isFinite(m)) return "";
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const feedState = (f) => (f.ok ? "ok" : f.stale ? "warn" : "bad");
let manifest = null, lastGen = null;

function paintStatus() {
  const chip = $("#status-chip"), text = $("#status-text"), panel = $("#status-panel");
  $("#demo-banner").hidden = !(manifest && manifest.mode === "demo");
  if (!manifest) {
    chip.dataset.state = "bad"; text.textContent = "No data yet";
    panel.innerHTML = `<h4>Data status</h4><p class="sp-foot" style="margin:0">No data has been published yet. Run the “Update data and deploy” workflow once from the repository’s Actions tab (see README).</p>`;
    return;
  }
  const feeds = FEED_ORDER.filter((k) => manifest.feeds[k]).map((k) => [k, manifest.feeds[k]]);
  const bad = feeds.filter(([, f]) => !f.ok).length;
  const asOf = (manifest.feeds.market && manifest.feeds.market.at) || manifest.generatedAt;
  const age = (Date.now() - new Date(asOf).getTime()) / 60000;
  chip.dataset.state = manifest.mode === "demo" ? "demo" : bad >= feeds.length ? "bad" : bad || age > 180 ? "warn" : "ok";
  text.textContent = manifest.mode === "demo" ? "Demo data" : `Data ${hhmm(asOf)} · ${ago(asOf)}`;
  panel.innerHTML = `<h4>Data status${manifest.mode === "demo" ? " — demo" : ""}</h4><ul>${feeds.map(([k, f]) => `
    <li data-state="${feedState(f)}"><i class="dot" aria-hidden="true"></i><span><b>${esc(FEED_NAMES[k] || k)}</b> — ${f.ok ? "up to date" : f.stale ? "showing the last good copy" : "not available"}${f.count != null && f.count !== "" ? ` · ${esc(f.count)} item${f.count === 1 ? "" : "s"}` : ""}${f.at ? ` · ${esc(hhmm(f.at))}` : ""}</span>${f.error ? `<span class="err">${esc(f.error)}</span>` : ""}</li>`).join("")}</ul>
    <p class="sp-foot">Built ${esc(new Date(manifest.generatedAt).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}. The site updates on a schedule; “Refresh” in a tab loads the newest snapshot.</p>`;
}

function reloadMounted() {
  // a view that is already loading (its own Refresh was pressed) is skipped
  for (const t of TABS) { const v = views[t]; if (v && v.loaded() && !panes[t].querySelector(".is-busy")) v.load(true); }
}
window.addEventListener("ipo:manifest", (e) => {
  manifest = e.detail; paintStatus();
  const first = lastGen === null; const changed = manifest.generatedAt !== lastGen; lastGen = manifest.generatedAt;
  if (!first && changed) reloadMounted();
});
async function checkForNewData() { await api.meta(true); if (!manifest) paintStatus(); }

$("#status-chip").addEventListener("click", (e) => {
  e.stopPropagation();
  const panel = $("#status-panel"); panel.hidden = !panel.hidden; $("#status-chip").setAttribute("aria-expanded", String(!panel.hidden));
});
document.addEventListener("click", (e) => { const p = $("#status-panel"); if (!p.hidden && !p.contains(e.target)) { p.hidden = true; $("#status-chip").setAttribute("aria-expanded", "false"); } });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { const p = $("#status-panel"); if (!p.hidden) { p.hidden = true; $("#status-chip").setAttribute("aria-expanded", "false"); } } });

// Pick up a new build while the page stays open (the manifest is tiny; nothing else is fetched unless it changed).
setInterval(() => { if (!document.hidden) checkForNewData(); }, 5 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && lastGen !== null) checkForNewData(); });
setInterval(() => { if (manifest) paintStatus(); }, 60 * 1000);          // keep "7 min ago" honest

// ---------------------------------------------------------------- go
show(tabFromHash());
checkForNewData();
