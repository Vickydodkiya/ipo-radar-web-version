// ============================================================================
// views/calendar.js — "Calendar" tab.
//
// Day-by-day IPO calendar: which IPOs open, close, get their allotment, list (or have listed), plus exchange
// holidays. Two views of the same data — an Agenda (grouped by day) and a Month grid with a day panel.
// Sits beside "Live market" and "GMP Board" and uses the same toolbar and card styles.
// Read-only; a failure only shows a message in this tab. The data is the snapshot
// data/calendar.json written by scraper/build-data.js; filtering / grouping / the month grid are
// pure functions in calendar-model.js. Choosing an IPO opens its details in the Live market tab (onOpenIpo).
// Board / event-type / view choices are remembered (ui-prefs.js).
// ============================================================================

import { api } from "../api.js";
import { ui } from "../ui.js";
import { prefs } from "../ui-prefs.js";
import { KINDS, kindMeta, cleanHiddenKinds, filterEvents, countBoards, groupByDay, kindCounts, monthGrid, pickDay, dayLabel, relativeLabel, todayOf } from "../calendar-model.js";

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
const BOARD_KEYS = ["all", "main", "sme"];
const VIEW_KEYS = ["agenda", "month"];
const P = { board: "ipo.cal.board", hidden: "ipo.cal.hidden", view: "ipo.cal.view" };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const kindLabel = (e) => e.kind === "other" ? (e.label ? e.label.charAt(0).toUpperCase() + e.label.slice(1) : "Event") : kindMeta(e.kind).label;

export function mountCalendar(host, { onOpenIpo } = {}) {
  let data = null, error = "", loading = false;
  let q = "", searchTimer = 0, selDay = "";
  let boardF = prefs.choice(P.board, BOARD_KEYS, "all");
  let hidden = cleanHiddenKinds(prefs.get(P.hidden, []));
  let viewF = prefs.choice(P.view, VIEW_KEYS, "agenda");

  host.classList.add("lm-root");
  host.innerHTML = `
    <div class="lm-toolbar" role="search">
      <label class="lm-search"><svg class="lm-search-ico" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13 13l4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
        <input id="cal-q" type="search" placeholder="Search IPOs by name" autocomplete="off" aria-label="Search IPOs" /></label>
      <select id="cal-board" aria-label="Board">
        <option value="all">Mainboard &amp; SME</option><option value="main">Mainboard</option><option value="sme">SME</option>
      </select>
      <div class="cal-seg" role="group" aria-label="View">
        <button class="btn" type="button" data-view="agenda">☰ Agenda</button><button class="btn" type="button" data-view="month">▦ Month</button>
      </div>
      <button class="btn" id="cal-refresh" type="button"><span class="lm-spin-ico" aria-hidden="true">⟳</span> Refresh</button>
      <span class="lm-meta" id="cal-meta" aria-live="polite"></span>
    </div>
    <div class="cal-kinds" id="cal-kinds" role="group" aria-label="Event types">
      ${KINDS.map(k => `<button class="cal-chip" type="button" data-kind="${k.key}" aria-pressed="true" title="Show / hide “${esc(k.label)}” events">${esc(k.label)}</button>`).join("")}
    </div>
    <div id="cal-body"></div>
    <p class="lm-foot-note">Dates come from a public IPO calendar and can change — the exchange and registrar notices are final. Allotment and listing days marked “Est.” follow the standard timetable. Choose an IPO to open its details in the Live market tab.</p>`;
  const $ = (s) => host.querySelector(s);
  $("#cal-board").value = boardF;

  function paintControls() {
    host.querySelectorAll("[data-view]").forEach(b => { const on = b.dataset.view === viewF; b.classList.toggle("btn-primary", on); b.setAttribute("aria-pressed", String(on)); });
    host.querySelectorAll(".cal-chip").forEach(b => b.setAttribute("aria-pressed", String(!hidden.includes(b.dataset.kind))));
  }
  function paintBoardCounts() {
    const c = countBoards((data && data.events) || []), sel = $("#cal-board");
    const label = { all: "Mainboard & SME", main: "Mainboard", sme: "SME" };
    [...sel.options].forEach(o => { o.textContent = data ? `${label[o.value]} (${c[o.value]})` : label[o.value]; });
  }
  paintControls();

  const filters = () => ({ q, board: boardF, hidden });

  function evRow(e) {
    const tags = `${e.board ? `<span class="badge">${esc(e.board)}</span>` : ""}${e.exchange ? `<span class="badge">${esc(e.exchange)}</span>` : ""}${e.estimated ? `<span class="badge badge-warn" title="Estimated from the standard timetable — the exchange notice is final">Est.</span>` : ""}`;
    const open = e.slug && onOpenIpo;
    return `<li class="cal-ev${open ? " is-link" : ""}"${open ? ` data-slug="${esc(e.slug)}" tabindex="0" role="button" aria-label="${esc(e.name)} — ${esc(kindLabel(e))}, open details"` : ""}>
      <span class="cal-kind" data-kind="${esc(e.kind)}">${esc(kindLabel(e))}</span><span class="cal-name">${esc(e.name)}</span><span class="lm-tags">${tags}</span></li>`;
  }
  function dayHtml(d, today) {
    const rel = relativeLabel(d.date, today), n = d.events.length;
    return `<section class="cal-day${d.date === today ? " is-today" : ""}" data-date="${esc(d.date)}">
      <header class="cal-day-h"><h3>${esc(dayLabel(d.date))}</h3>${rel ? `<span class="cal-rel${rel === "Today" ? " is-today" : ""}">${rel}</span>` : ""}<span class="muted cal-count">${n} event${n === 1 ? "" : "s"}</span></header>
      ${d.holiday ? `<div class="cal-holiday"><b>Market holiday</b> · ${esc(d.holiday)}</div>` : ""}
      ${n ? `<ul class="cal-list">${d.events.map(evRow).join("")}</ul>` : ""}
    </section>`;
  }
  function cellHtml(c, wi, i, sel) {
    const counts = kindCounts(c.events), n = c.events.length;
    const showMonth = c.firstOfMonth || (wi === 0 && i === 0);
    return `<button type="button" class="cal-cell${c.today ? " is-today" : ""}${c.weekend ? " is-weekend" : ""}${c.holiday ? " is-holiday" : ""}${c.outside ? " is-empty" : ""}${c.date === sel ? " is-sel" : ""}" data-day="${esc(c.date)}" aria-pressed="${c.date === sel}" aria-label="${esc(dayLabel(c.date))}, ${n} event${n === 1 ? "" : "s"}${c.holiday ? ", market holiday" : ""}">
      <span class="cal-dnum">${showMonth ? `<i>${esc(c.month)}</i> ` : ""}${c.day}</span>
      ${c.holiday ? `<span class="cal-hol" title="${esc(c.holiday)}">Holiday</span>` : ""}
      <span class="cal-pills">${counts.map(k => `<span class="cal-pill" data-kind="${esc(k.kind)}" title="${esc(kindMeta(k.kind).label)}">${k.count} ${esc(kindMeta(k.kind).plural)}</span>`).join("")}</span>
    </button>`;
  }

  function draw() {
    const body = $("#cal-body"), meta = $("#cal-meta");
    if (loading && !data) { body.innerHTML = `<div class="lm-grid" aria-busy="true"><div class="lm-card lm-skel"><i></i><i></i><i></i><i></i></div></div>`; meta.textContent = "Loading…"; return; }
    if (error && !data) {
      meta.textContent = "";
      body.innerHTML = `<div class="lm-notice"><b>The IPO calendar is unavailable right now.</b><span>${esc(error)}</span><span class="muted">The other tabs are not affected.</span><button class="btn btn-sm" type="button" data-act="retry">Try again</button></div>`;
      return;
    }
    paintBoardCounts();
    const all = (data && data.events) || [], vis = filterEvents(all, filters());
    const ipoShown = vis.filter(e => e.kind !== "holiday").length, ipoAll = all.filter(e => e.kind !== "holiday").length;
    const when = data && data.fetchedAt ? new Date(data.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    meta.textContent = `${ipoShown} of ${ipoAll} events · updated ${when}${data && data.stale ? " (saved copy — refresh failed)" : ""}`;
    const warn = data && data.warning ? `<div class="lm-notice warn">${esc(data.warning)}</div>` : "";
    if (!ipoShown) {
      body.innerHTML = `${warn}<div class="lm-notice"><b>No IPO events match these filters.</b><span class="muted">${ipoAll ? "Try a different board or event type, or clear the search." : "The calendar has no IPO events right now."}</span>${ipoAll ? `<button class="btn btn-sm" type="button" data-act="clear">Clear filters</button>` : ""}</div>`;
      return;
    }
    const today = todayOf(), days = groupByDay(vis);
    if (viewF === "agenda") { body.innerHTML = `${warn}<div class="cal-agenda">${days.map(d => dayHtml(d, today)).join("")}</div>`; return; }
    selDay = pickDay(vis, selDay, today);
    const grid = monthGrid(vis, today), sel = days.find(d => d.date === selDay);
    body.innerHTML = `${warn}<div class="cal-month" role="group" aria-label="IPO calendar by month">
        <div class="cal-wd" aria-hidden="true">${WEEKDAYS.map(w => `<span>${w}</span>`).join("")}</div>
        ${grid.weeks.map((row, wi) => `<div class="cal-week">${row.map((c, i) => cellHtml(c, wi, i, selDay)).join("")}</div>`).join("")}
      </div>
      <div class="cal-panel" aria-live="polite">${sel ? dayHtml(sel, today) : `<div class="lm-notice"><b>${esc(dayLabel(selDay))}</b><span class="muted">No IPO events on this day.</span></div>`}</div>`;
  }

  async function load(force) {
    loading = true; error = "";
    const rb = $("#cal-refresh"); rb.disabled = true; rb.classList.add("is-busy");
    draw();
    try { data = await api.calendar.list(!!force); }
    catch (e) { error = (e && e.message) || String(e); if (data) ui.toast("Refresh failed: " + error, "warn"); }
    loading = false;
    rb.disabled = false; rb.classList.remove("is-busy");
    draw();
  }

  function openIpo(el) { const slug = el && el.dataset.slug; if (slug && onOpenIpo) onOpenIpo(slug); }
  host.addEventListener("click", (ev) => {
    const a = ev.target.closest("[data-act]");
    if (a) {
      if (a.dataset.act === "retry") return load(true);
      if (a.dataset.act === "clear") {
        q = ""; boardF = "all"; hidden = [];
        prefs.set(P.board, boardF); prefs.set(P.hidden, hidden);
        $("#cal-q").value = ""; $("#cal-board").value = boardF; paintControls(); draw();
      }
      return;
    }
    const v = ev.target.closest("[data-view]");
    if (v) { viewF = v.dataset.view; prefs.set(P.view, viewF); paintControls(); draw(); return; }
    const chip = ev.target.closest(".cal-chip");
    if (chip) {
      const k = chip.dataset.kind;
      hidden = hidden.includes(k) ? hidden.filter(x => x !== k) : [...hidden, k];
      prefs.set(P.hidden, hidden); paintControls(); draw(); return;
    }
    const cell = ev.target.closest(".cal-cell");
    if (cell) { selDay = cell.dataset.day; draw(); const again = host.querySelector(`.cal-cell[data-day="${CSS.escape(selDay)}"]`); if (again) again.focus({ preventScroll: true }); return; }
    const row = ev.target.closest(".cal-ev[data-slug]");
    if (row) openIpo(row);
  });
  host.addEventListener("keydown", (ev) => {
    const row = ev.target.classList && ev.target.classList.contains("cal-ev") ? ev.target : null;
    if (row && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); openIpo(row); }
  });
  $("#cal-q").addEventListener("input", (e) => { clearTimeout(searchTimer); const v = e.target.value.trim().toLowerCase(); searchTimer = setTimeout(() => { q = v; draw(); }, 120); });
  $("#cal-board").addEventListener("change", (e) => { boardF = e.target.value; prefs.set(P.board, boardF); draw(); });
  $("#cal-refresh").addEventListener("click", () => load(true));

  return { load: (force) => load(force), loaded: () => !!data };
}
