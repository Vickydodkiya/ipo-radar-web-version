// ============================================================================
// views/gmp-board.js — "GMP Board" tab.
//
// Every IPO in the backup grey-market table with its premium, estimated listing price
// and profit per lot. Sits beside "Live market" and "Calendar" and uses the same toolbar,
// filters and sort. Read-only; a failure only shows a message in this tab.
// The data is the snapshot data/gmp.json written by scraper/build-data.js.
// Status / board / sort choices are remembered (ui-prefs.js).
// ============================================================================

import { api } from "../api.js";
import { ui } from "../ui.js";
import { fmt } from "../formatters.js";
import { prefs } from "../ui-prefs.js";
import { FEED_SORTS, FEED_SORT_KEYS, sortFeedRows } from "../feed-sort.js";

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dShort = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ""); return m ? `${+m[3]} ${MONTHS[+m[2] - 1]}` : "—"; };
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const inr = (v) => isNum(v) ? fmt.inr(v) : "—";
const signed = (v) => isNum(v) ? `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmt.inr(Math.abs(v))}` : "—";
const pct = (v) => isNum(v) ? `${v > 0 ? "+" : ""}${(Math.round(v * 100) / 100).toString()}%` : "—";
const tone = (v) => !isNum(v) || v === 0 ? "muted" : v > 0 ? "text-success" : "text-danger";
const fire = (n) => n ? "🔥".repeat(Math.min(5, n)) : "—";

const STATUS_KEYS = ["active", "all", "Open", "Upcoming", "Closed", "Allotted", "Listed"];
const BOARD_KEYS = ["all", "main", "sme"];
const P = { status: "ipo.gmp.status", board: "ipo.gmp.board", sort: "ipo.gmp.sort", rev: "ipo.gmp.rev" };

export function mountGmpBoard(host) {
  let data = null, error = "", loading = false;
  let q = "", searchTimer = 0;
  let statusF = prefs.choice(P.status, STATUS_KEYS, "active");
  let boardF = prefs.choice(P.board, BOARD_KEYS, "all");
  let sortF = prefs.choice(P.sort, FEED_SORT_KEYS, "gmpPct");
  let revF = prefs.get(P.rev, false) === true;

  host.classList.add("lm-root");
  host.innerHTML = `
    <div class="lm-toolbar" role="search">
      <label class="lm-search"><svg class="lm-search-ico" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13 13l4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
        <input id="gb-q" type="search" placeholder="Search IPOs by name" autocomplete="off" aria-label="Search IPOs" /></label>
      <select id="gb-status" aria-label="Status">
        <option value="active">Open &amp; upcoming</option>
        <option value="all">All statuses</option>
        <option value="Open">Open</option><option value="Upcoming">Upcoming</option>
        <option value="Closed">Closed</option><option value="Allotted">Allotted</option><option value="Listed">Listed</option>
      </select>
      <select id="gb-board" aria-label="Board">
        <option value="all">Mainboard &amp; SME</option><option value="main">Mainboard</option><option value="sme">SME</option>
      </select>
      <select id="gb-sort" aria-label="Sort by">${FEED_SORTS.map(s => `<option value="${s.key}">${esc(s.label)}</option>`).join("")}</select>
      <button class="btn lm-rev" id="gb-rev" type="button" title="Reverse the order" aria-label="Reverse the order" aria-pressed="false">⇅</button>
      <button class="btn" id="gb-refresh" type="button"><span class="lm-spin-ico" aria-hidden="true">⟳</span> Refresh</button>
      <span class="lm-meta" id="gb-meta" aria-live="polite"></span>
    </div>
    <div id="gb-body"></div>
    <p class="lm-foot-note">Grey-market premium is an unofficial figure, not an exchange price. It can change quickly, may be delayed and is not a promise of the listing price. Profit per lot = GMP × lot size, before brokerage and taxes.</p>`;
  const $ = (s) => host.querySelector(s);
  $("#gb-status").value = statusF; $("#gb-board").value = boardF; $("#gb-sort").value = sortF;
  const paintRev = () => { const b = $("#gb-rev"); b.setAttribute("aria-pressed", String(revF)); b.classList.toggle("btn-primary", revF); };
  paintRev();

  function visible() {
    const rows = ((data && data.rows) || []).filter(r => {
      if (statusF === "active" && !(r.status === "Open" || r.status === "Upcoming")) return false;
      if (statusF !== "active" && statusF !== "all" && r.status !== statusF) return false;
      if (boardF === "main" && r.isSme) return false;
      if (boardF === "sme" && !r.isSme) return false;
      if (q && !String(r.name || "").toLowerCase().includes(q)) return false;
      return true;
    });
    return sortFeedRows(rows, sortF, revF);
  }

  function rowHtml(r) {
    const hist = (r.history || []).map(h => `<span class="gb-chip">${esc(dShort(h.date))} <b class="${tone(h.gmp)}">${signed(h.gmp)}</b></span>`).join("");
    const range = isNum(r.gmpLow) || isNum(r.gmpHigh) ? `${inr(r.gmpLow)} – ${inr(r.gmpHigh)}` : "—";
    return `<tr>
      <td class="gb-name"><b>${esc(r.name)}</b><div class="lm-tags"><span class="lm-status" data-status="${esc(r.status)}">${esc(r.status)}</span><span class="badge">${r.isSme ? "SME" : "Mainboard"}</span>${r.anchor ? `<span class="badge">Anchor</span>` : ""}</div>${hist ? `<div class="gb-hist">${hist}</div>` : ""}</td>
      <td class="text-right ${tone(r.gmp)}"><b>${isNum(r.gmp) ? signed(r.gmp) : "—"}</b><div class="muted gb-sub">${isNum(r.gmpPercent) ? esc(pct(r.gmpPercent)) : ""}</div></td>
      <td class="text-right">${r.estListing ? inr(r.estListing) : "—"}</td>
      <td class="text-right ${tone(r.perLot)}">${r.perLot ? signed(r.perLot) : "—"}<div class="muted gb-sub">${r.lotSize ? `${fmt.num(r.lotSize)} sh/lot` : ""}</div></td>
      <td class="text-right muted">${range}</td>
      <td class="text-right">${r.price ? inr(r.price) : "—"}</td>
      <td class="text-right">${r.subscription != null ? `${fmt.num(r.subscription)}×` : "—"}</td>
      <td class="text-right">${r.issueSizeCr ? `₹${fmt.num(r.issueSizeCr)} Cr` : "—"}</td>
      <td class="text-right" title="Rating">${esc(fire(r.rating))}</td>
      <td class="text-right">${esc(dShort(r.openDate))} – ${esc(dShort(r.closeDate))}</td>
      <td class="text-right">${esc(dShort(r.listingDate))}</td>
      <td class="text-right muted">${r.updatedDate ? `${esc(dShort(r.updatedDate))}${r.updatedTime ? " " + esc(r.updatedTime) : ""}` : "—"}</td>
    </tr>`;
  }

  function draw() {
    const body = $("#gb-body"), meta = $("#gb-meta");
    if (loading && !data) { body.innerHTML = `<div class="lm-grid" aria-busy="true"><div class="lm-card lm-skel"><i></i><i></i><i></i><i></i></div></div>`; meta.textContent = "Loading…"; return; }
    if (error && !data) {
      meta.textContent = "";
      body.innerHTML = `<div class="lm-notice"><b>GMP is unavailable right now.</b><span>${esc(error)}</span><span class="muted">The other tabs are not affected.</span><button class="btn btn-sm" type="button" data-act="retry">Try again</button></div>`;
      return;
    }
    const all = (data && data.rows) || [], rows = visible();
    const when = data && data.fetchedAt ? new Date(data.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    meta.textContent = `${rows.length} of ${all.length} IPOs · updated ${when}${data && data.stale ? " (saved copy — refresh failed)" : ""}`;
    if (!rows.length) {
      body.innerHTML = `<div class="lm-notice"><b>No IPOs match these filters.</b><span class="muted">${all.length ? "Try a different status or clear the search." : "The table has no IPOs right now."}</span>${all.length ? `<button class="btn btn-sm" type="button" data-act="clear">Clear filters</button>` : ""}</div>`;
      return;
    }
    body.innerHTML = `${data && data.warning ? `<div class="lm-notice warn">${esc(data.warning)}</div>` : ""}
      <div class="lm-scroll"><table class="table lm-table gb-table"><thead><tr>
        <th>IPO</th><th class="text-right">GMP</th><th class="text-right">Est. listing</th><th class="text-right">Per lot</th><th class="text-right">Range</th>
        <th class="text-right">Price</th><th class="text-right">Sub.</th><th class="text-right">Issue size</th><th class="text-right">Rating</th>
        <th class="text-right">Bidding</th><th class="text-right">Listing</th><th class="text-right">Updated</th></tr></thead>
        <tbody>${rows.map(rowHtml).join("")}</tbody></table></div>`;
  }

  async function load(force) {
    loading = true; error = "";
    const rb = $("#gb-refresh"); rb.disabled = true; rb.classList.add("is-busy");
    draw();
    try { data = await api.gmp.list(!!force); }
    catch (e) { error = (e && e.message) || String(e); if (data) ui.toast("Refresh failed: " + error, "warn"); }
    loading = false;
    rb.disabled = false; rb.classList.remove("is-busy");
    draw();
  }

  host.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-act]"); if (!b) return;
    if (b.dataset.act === "retry") return load(true);
    if (b.dataset.act === "clear") {
      q = ""; statusF = "all"; boardF = "all";
      prefs.set(P.status, statusF); prefs.set(P.board, boardF);
      $("#gb-q").value = ""; $("#gb-status").value = statusF; $("#gb-board").value = boardF;
      draw();
    }
  });
  $("#gb-q").addEventListener("input", (e) => { clearTimeout(searchTimer); const v = e.target.value.trim().toLowerCase(); searchTimer = setTimeout(() => { q = v; draw(); }, 120); });
  $("#gb-status").addEventListener("change", (e) => { statusF = e.target.value; prefs.set(P.status, statusF); draw(); });
  $("#gb-board").addEventListener("change", (e) => { boardF = e.target.value; prefs.set(P.board, boardF); draw(); });
  $("#gb-sort").addEventListener("change", (e) => { sortF = e.target.value; prefs.set(P.sort, sortF); draw(); });
  $("#gb-rev").addEventListener("click", () => { revF = !revF; prefs.set(P.rev, revF); paintRev(); draw(); });
  $("#gb-refresh").addEventListener("click", () => load(true));

  return { load: (force) => load(force), loaded: () => !!data };
}
