// ============================================================================
// js/app.js — page controller: three tabs (Live market · GMP Board · Calendar), theme,
// and the automatic refresh of what is on screen.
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
  if (seg[0] === "ipo") seg.shift();                                   // older links: #/ipo/gmp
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

// ---------------------------------------------------------------- keeping the data fresh
// The lists (Live market, GMP Board, Calendar) are re-read once an hour while the page is open. The details of an
// IPO that is open on screen are re-read every 15 minutes by the Live market view itself (see DETAIL_REFRESH_MS there).
const LISTS_REFRESH_MS = 60 * 60 * 1000;
let manifest = null, lastMain = null, lastCheck = Date.now();

function reloadMounted() {
  // a view that is already loading (its own Refresh was pressed) is skipped
  for (const t of TABS) { const v = views[t]; if (v && v.loaded() && !panes[t].querySelector(".is-busy")) v.load(true); }
}
window.addEventListener("ipo:manifest", (e) => {
  manifest = e.detail;
  $("#demo-banner").hidden = !(manifest && manifest.mode === "demo");
  if (lastMain === null) lastMain = manifest.main;
});
async function refreshLists() {
  lastCheck = Date.now();
  const m = await api.meta(true);
  if (!m) return;
  if (lastMain !== null && m.main !== lastMain) { lastMain = m.main; reloadMounted(); }
}
setInterval(() => { if (!document.hidden) refreshLists(); }, LISTS_REFRESH_MS);
// coming back to a tab that was in the background for more than an hour
document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastCheck > LISTS_REFRESH_MS) refreshLists(); });

// ---------------------------------------------------------------- go
// Always open on the Live market feed on a fresh page load. This mounts and loads
// the live feed immediately instead of waiting for the Live market tab to be clicked.
show("live");
api.meta(true);
