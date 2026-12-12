// ============================================================================
// renderer/core/charts.js
// Zero-dependency SVG chart primitives. Enough to draw the KPI charts, bars,
// and pies the reports need — without dragging Chart.js/D3 in for Phase 4.
// The Phase-5 polish pass will swap in Chart.js for animation + tooltips if
// the extra weight is worth it.
//
// All charts return a string of SVG so callers can drop the result into
// innerHTML. Colors come from CSS variables so themes apply automatically.
// ============================================================================

const PALETTE = [
  "var(--c-brand)",
  "var(--c-success)",
  "var(--c-warn)",
  "var(--c-danger)",
  "var(--c-info)",
  "#c084fc",
  "#f472b6",
  "#22d3ee",
  "#a3e635",
  "#facc15"
];

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, c =>
    ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;" }[c]));
}

// ---------------------------------------------------------------------------
// Horizontal bar chart. Best for "top N by X".
//   items: [{ label, value }]
// ---------------------------------------------------------------------------
export function hbar(items, opts = {}) {
  const rows = (items || []).slice(0, opts.max || 10);
  if (!rows.length) return `<div class="chart-empty">No data.</div>`;
  const max = Math.max(...rows.map(r => Math.abs(r.value) || 0), 1);
  const W = opts.width || 480, rowH = 28, labelW = opts.labelWidth || 140;
  const H = rows.length * rowH + 12;

  const bars = rows.map((r, i) => {
    const w = Math.max(2, (Math.abs(r.value) / max) * (W - labelW - 90));
    const y = i * rowH + 4;
    // Negatives render in the danger color so profit-loss is visible at a
    // glance (matches vbar's behaviour). Positives keep the per-row palette.
    const color = (r.value < 0)
      ? "var(--c-danger)"
      : PALETTE[i % PALETTE.length];
    const valueLabel = opts.format ? opts.format(r.value) : String(r.value);
    const tip = `${esc(r.label)}: ${esc(valueLabel)}`;
    return `
      <g data-chart-tip="${tip}" class="bar-group">
        <text x="0" y="${y + rowH/2 + 4}" class="chart-lbl">${esc(r.label)}</text>
        <rect x="${labelW}" y="${y + 6}" width="${w}" height="${rowH - 14}" rx="4" ry="4" fill="${color}" />
        <text x="${labelW + w + 8}" y="${y + rowH/2 + 4}" class="chart-val">${esc(valueLabel)}</text>
      </g>
    `;
  }).join("");

  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="${esc(opts.aria || "bar chart")}">${bars}</svg>`;
}

// ---------------------------------------------------------------------------
// Vertical bar (timeseries) chart for monthly trends.
//   items: [{ label, value }]  (ordered)
// ---------------------------------------------------------------------------
export function vbar(items, opts = {}) {
  const rows = items || [];
  if (!rows.length) return `<div class="chart-empty">No data.</div>`;
  const W = opts.width || 560, H = 200, padL = 44, padR = 12, padT = 12, padB = 28;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const max = Math.max(...rows.map(r => Math.abs(r.value) || 0), 1);
  const bw = innerW / rows.length;

  const bars = rows.map((r, i) => {
    const h = (Math.abs(r.value) / max) * innerH;
    const x = padL + i * bw + bw * 0.15;
    const w = bw * 0.7;
    const y = padT + innerH - h;
    const color = r.value < 0 ? "var(--c-danger)" : "var(--c-brand)";
    const text = `${r.label}: ${opts.format ? opts.format(r.value) : r.value}`;
    return `
      <g class="bar-group" data-chart-tip="${esc(text)}">
        <title>${esc(text)}</title>
        <rect class="bar" x="${x}" y="${y}" width="${w}" height="${Math.max(1, h)}" rx="3" fill="${color}"/>
        <text x="${x + w/2}" y="${padT + innerH + 16}" text-anchor="middle" class="chart-lbl">${esc(r.label)}</text>
      </g>
    `;
  }).join("");

  // Grid + max label
  const grid = `
    <line x1="${padL}" y1="${padT + innerH}" x2="${W - padR}" y2="${padT + innerH}" stroke="var(--c-border-soft)"/>
    <text x="0" y="${padT + 4}" class="chart-lbl">${esc(opts.format ? opts.format(max) : max)}</text>
    <text x="0" y="${padT + innerH}" class="chart-lbl">0</text>
  `;

  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="${esc(opts.aria || "trend chart")}">${grid}${bars}</svg>`;
}

// ---------------------------------------------------------------------------
// Line chart (timeseries): smooth monotone curve + soft area, "nice" y ticks,
// overlap-free x labels, hover tooltips and a draw-in animation.
//   items: [{ label, value, x? }]   (ordered; optional numeric `x` = real position,
//                                    e.g. a timestamp, so uneven gaps look uneven)
//   opts : width, height, format, labelEvery, aria, color,
//          zero (default true: the y-axis always includes 0 — set false to zoom on the data),
//          area (default true), smooth (default true), animate (default true)
//
// Bug fix: the old draw-in animation hard-coded `stroke-dasharray: 400`, so any
// line longer than 400px was drawn as dash / gap / dash — "half-drawn" lines with
// loose dots. The path now carries pathLength="1" and the CSS dashes are 1 / 1,
// i.e. exactly one full-length dash whatever the real length is.
// ---------------------------------------------------------------------------
let _chartUid = 0;
const f2 = (n) => Math.round(n * 100) / 100;

// Round the y-range to friendly tick values.
export function niceScale(min, max, count = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) { min = 0; max = 1; }
  if (min === max) { const pad = Math.abs(min) * 0.1 || 1; min -= pad; max += pad; }
  const rawStep = (max - min) / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step + 1e-9) * step, hi = Math.ceil(max / step - 1e-9) * step;
  const ticks = [];
  for (let i = 0, v = lo; v <= hi + step / 2 && i < 40; i++, v = lo + i * step) ticks.push(+v.toFixed(10));
  return { lo: ticks[0], hi: ticks[ticks.length - 1], ticks, step };
}

// Fritsch–Carlson monotone cubic: smooth, never overshoots the data.
function monotonePath(pts) {
  const n = pts.length;
  if (n < 2) return "";
  const M = (p) => `${f2(p.x)},${f2(p.y)}`;
  if (n === 2) return `M${M(pts[0])}L${M(pts[1])}`;
  const dx = [], m = [], t = new Array(n);
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1].x - pts[i].x; m[i] = dx[i] ? (pts[i + 1].y - pts[i].y) / dx[i] : 0; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], h = Math.hypot(a, b);
    if (h > 3) { const k = 3 / h; t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${M(pts[0])}`;
  for (let i = 0; i < n - 1; i++) {
    const c = dx[i] / 3;
    d += `C${f2(pts[i].x + c)},${f2(pts[i].y + t[i] * c)} ${f2(pts[i + 1].x - c)},${f2(pts[i + 1].y - t[i + 1] * c)} ${M(pts[i + 1])}`;
  }
  return d;
}

export function line(items, opts = {}) {
  const rows = (items || []).filter(r => r && Number.isFinite(Number(r.value)));
  if (!rows.length) return `<div class="chart-empty">No data.</div>`;
  const W = Math.max(240, opts.width || 560), H = opts.height || 200;
  const fmtV = (v) => (opts.format ? opts.format(v) : String(v));
  const color = opts.color || "var(--c-brand)";
  const uid = ++_chartUid;

  // y-scale
  const vals = rows.map(r => Number(r.value));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (opts.zero !== false) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  const sc = niceScale(lo, hi, opts.yTicks || 4);
  const tickLabels = sc.ticks.map(v => fmtV(v));
  const padL = Math.max(44, Math.ceil(Math.max(...tickLabels.map(t => String(t).length)) * 6.4) + 16);
  const padR = 16, padT = 14, padB = 30;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const yOf = (v) => padT + innerH - ((v - sc.lo) / (sc.hi - sc.lo || 1)) * innerH;

  // x-scale (index based unless every row carries a numeric x)
  const useX = rows.every(r => Number.isFinite(Number(r.x)));
  const xs = rows.map((r, i) => (useX ? Number(r.x) : i));
  const xMin = Math.min(...xs), xMax = Math.max(...xs);
  const xOf = (x) => (xMax === xMin ? padL + innerW / 2 : padL + ((x - xMin) / (xMax - xMin)) * innerW);
  const pts = rows.map((r, i) => ({ x: xOf(xs[i]), y: yOf(Number(r.value)), value: Number(r.value), label: r.label }));

  // paths
  const smooth = opts.smooth !== false && pts.length > 2;
  const d = pts.length > 1 ? (smooth ? monotonePath(pts) : "M" + pts.map(p => `${f2(p.x)},${f2(p.y)}`).join("L")) : "";
  const baseY = yOf(Math.min(Math.max(0, sc.lo), sc.hi));
  const areaD = d && opts.area !== false ? `${d}L${f2(pts[pts.length - 1].x)},${f2(baseY)}L${f2(pts[0].x)},${f2(baseY)}Z` : "";

  // grid + y labels
  const grid = sc.ticks.map((v, i) => {
    const y = f2(yOf(v)), isZero = v === 0 && sc.lo < 0;
    return `<line class="chart-grid${isZero ? " chart-zero" : ""}" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"/>` +
           `<text class="chart-lbl" x="${padL - 8}" y="${y + 4}" text-anchor="end">${esc(tickLabels[i])}</text>`;
  }).join("");

  // x labels — greedy, never overlapping
  const lastIdx = pts.length - 1, every = Math.max(1, Math.floor(opts.labelEvery || 1));
  const chosen = [];
  let lastEnd = -Infinity;
  pts.forEach((pt, i) => {
    if (every > 1 && i % every !== 0 && i !== lastIdx) return;
    const w = String(pt.label).length * 6.2;
    if (pt.x - w / 2 >= lastEnd + 10) { chosen.push(i); lastEnd = pt.x + w / 2; }
  });
  if (!chosen.includes(lastIdx)) {
    const w = String(pts[lastIdx].label).length * 6.2;
    while (chosen.length && pts[lastIdx].x - w / 2 < pts[chosen[chosen.length - 1]].x + String(pts[chosen[chosen.length - 1]].label).length * 3.1 + 10) chosen.pop();
    chosen.push(lastIdx);
  }
  const labels = chosen.map(i => {
    const pt = pts[i], w = String(pt.label).length * 6.2;
    const anchor = pt.x - w / 2 < padL - 6 ? "start" : pt.x + w / 2 > W - 2 ? "end" : "middle";
    return `<text class="chart-lbl" x="${f2(pt.x)}" y="${padT + innerH + 18}" text-anchor="${anchor}">${esc(pt.label)}</text>`;
  }).join("");

  // points (every point is a hover target; dots drawn for short series)
  const showDots = pts.length <= 48;
  const dots = pts.map((pt, i) => {
    const text = `${pt.label}: ${fmtV(pt.value)}`;
    const isLast = i === lastIdx;
    return `<g class="line-point-group${isLast ? " is-last" : ""}" data-chart-tip="${esc(text)}" style="--i:${i}">
      <title>${esc(text)}</title>
      <circle class="line-hit" cx="${f2(pt.x)}" cy="${f2(pt.y)}" r="${pts.length > 80 ? 4 : 11}"/>
      ${showDots || isLast ? `${isLast ? `<circle class="line-halo" cx="${f2(pt.x)}" cy="${f2(pt.y)}" r="8" style="fill:${color}"/>` : ""}<circle class="line-point" cx="${f2(pt.x)}" cy="${f2(pt.y)}" r="${isLast ? 4.5 : 3.5}" style="fill:${color}"/>` : ""}
    </g>`;
  }).join("");

  const anim = opts.animate === false ? " no-anim" : "";
  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg chart-line${anim}" role="img" aria-label="${esc(opts.aria || "line chart")}">
    <defs><linearGradient id="lg-${uid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" style="stop-color:${color};stop-opacity:.30"/><stop offset="100%" style="stop-color:${color};stop-opacity:0"/>
    </linearGradient></defs>
    ${grid}
    ${areaD ? `<path class="line-area" d="${areaD}" style="fill:url(#lg-${uid})"/>` : ""}
    ${d ? `<path class="line-path" d="${d}" pathLength="1" fill="none" style="stroke:${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>` : ""}
    ${dots}
    <g>${labels}</g>
  </svg>`;
}

// ---------------------------------------------------------------------------
// Shared hover tooltip for any chart markup carrying data-chart-tip="…".
// Delegated, so it survives innerHTML re-renders of the chart host.
// ---------------------------------------------------------------------------
export function attachChartTips(root) {
  if (!root || root.__chartTips) return;
  root.__chartTips = true;
  let tip = document.querySelector(".chart-tooltip");
  if (!tip) { tip = document.createElement("div"); tip.className = "chart-tooltip"; document.body.appendChild(tip); }
  const target = (e) => (e.target && e.target.closest ? e.target.closest("[data-chart-tip]") : null);
  const show = (e) => {
    const n = target(e); if (!n) return;
    tip.textContent = n.getAttribute("data-chart-tip") || "";
    tip.style.left = `${e.clientX}px`; tip.style.top = `${e.clientY - 6}px`;
    tip.classList.add("visible");
  };
  root.addEventListener("pointerover", show);
  root.addEventListener("pointermove", show);
  root.addEventListener("pointerout", (e) => { if (!e.relatedTarget || !root.contains(e.relatedTarget) || !target({ target: e.relatedTarget })) tip.classList.remove("visible"); });
  root.addEventListener("pointerleave", () => tip.classList.remove("visible"));
}

// ---------------------------------------------------------------------------
// Draw a chart at the REAL width of its container (no up-scaled giant labels) and
// redraw when the container is resized. `draw(width, firstDraw)` returns SVG/HTML.
// Returns a dispose() function.
// ---------------------------------------------------------------------------
export function mountResponsive(host, draw, { minWidth = 260 } = {}) {
  if (!host) return () => {};
  let last = 0, first = true, raf = 0, ro = null;
  const render = () => {
    const w = Math.max(minWidth, Math.floor(host.clientWidth || host.getBoundingClientRect().width || 0));
    if (!first && Math.abs(w - last) < 6) return;
    try { host.innerHTML = draw(w, first); } catch (e) { host.innerHTML = `<div class="chart-empty">Chart unavailable.</div>`; }
    last = w; first = false; attachChartTips(host);
  };
  render();
  if (typeof ResizeObserver === "function") { ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); }); ro.observe(host); }
  return () => { if (ro) ro.disconnect(); cancelAnimationFrame(raf); };
}

// ---------------------------------------------------------------------------
// Doughnut. Good for composition (own / investor / agent).
//   items: [{ label, value }]
// ---------------------------------------------------------------------------
export function doughnut(items, opts = {}) {
  const rows = (items || []).filter(r => (r.value || 0) > 0);
  if (!rows.length) return `<div class="chart-empty">No data.</div>`;
  const total = rows.reduce((s, r) => s + Math.abs(r.value), 0) || 1;

  const W = opts.width || 260, H = 260, cx = W/2, cy = H/2;
  const rOuter = 100, rInner = 62;

  let start = -Math.PI / 2;
  const arcs = rows.length === 1
    ? `<circle cx="${cx}" cy="${cy}" r="${(rOuter + rInner) / 2}" fill="none" stroke="${PALETTE[0]}" stroke-width="${rOuter - rInner}"><title>${esc(rows[0].label)}: ${esc(opts.format ? opts.format(rows[0].value) : rows[0].value)}</title></circle>`
    : rows.map((r, i) => {
    const frac = Math.abs(r.value) / total;
    const end = start + frac * Math.PI * 2;
    const large = frac > 0.5 ? 1 : 0;
    const x1 = cx + rOuter * Math.cos(start), y1 = cy + rOuter * Math.sin(start);
    const x2 = cx + rOuter * Math.cos(end),   y2 = cy + rOuter * Math.sin(end);
    const x3 = cx + rInner * Math.cos(end),   y3 = cy + rInner * Math.sin(end);
    const x4 = cx + rInner * Math.cos(start), y4 = cy + rInner * Math.sin(start);
    const d = [
      `M ${x1} ${y1}`,
      `A ${rOuter} ${rOuter} 0 ${large} 1 ${x2} ${y2}`,
      `L ${x3} ${y3}`,
      `A ${rInner} ${rInner} 0 ${large} 0 ${x4} ${y4}`,
      "Z"
    ].join(" ");
    start = end;
    return `<path d="${d}" fill="${PALETTE[i % PALETTE.length]}"><title>${esc(r.label)}: ${esc(opts.format ? opts.format(r.value) : r.value)}</title></path>`;
  }).join("");

  const legend = rows.map((r, i) =>
    `<div class="chart-legend-row"><span class="chart-swatch" style="background:${PALETTE[i % PALETTE.length]}"></span>${esc(r.label)}
      <span class="muted" style="margin-left:auto">${esc(opts.format ? opts.format(r.value) : r.value)}</span></div>`
  ).join("");

  return `
    <div class="chart-doughnut">
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="${esc(opts.aria || "composition")}">
        ${arcs}
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" class="chart-lbl">Total</text>
        <text x="${cx}" y="${cy + 16}" text-anchor="middle" class="chart-doughnut-total">${esc(opts.format ? opts.format(total) : total)}</text>
      </svg>
      <div class="chart-legend">${legend}</div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// KPI grid — small component so reports can render header cards consistently.
// ---------------------------------------------------------------------------
export function sparkline(values, opts = {}) {
  const arr = (values || []).filter(v => Number.isFinite(Number(v)));
  if (arr.length < 2) return "";
  const min = Math.min(...arr);
  const max = Math.max(...arr);
  const range = max - min || 1;
  const w = opts.width || 84;
  const h = opts.height || 28;
  const pad = 4;
  const points = arr.map((v, i) => {
    const x = pad + (i / Math.max(1, arr.length - 1)) * (w - pad * 2);
    const y = h - pad - ((Number(v) - min) / range) * (h - pad * 2);
    return `${x},${y}`;
  }).join(" ");
  const color = opts.color || "var(--c-brand)";
  return `
    <svg viewBox="0 0 ${w} ${h}" class="sparkline" role="img" aria-label="trend">
      <polyline points="${points}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  `;
}

export function kpiGrid(items) {
  return `<div class="dash-kpis">${(items || []).map((k, index) => {
    const deltaClass = k.deltaClass || "flat";
    const deltaMarkup = k.delta
      ? `<span class="delta ${deltaClass}">${esc(k.delta)}</span>`
      : ``;
    const sparkMarkup = Array.isArray(k.spark) && k.spark.length > 1
      ? `<div class="spark-wrap">${sparkline(k.spark, { color: k.sparkColor || "var(--c-brand)" })}</div>`
      : "";
    return `
      <div class="kpi" style="--accent:${k.accent || "var(--c-brand)"}; --i:${index};">
        <div class="kpi-top">
          <div class="kpi-label">${esc(k.label)}</div>
          <span class="kpi-dot" aria-hidden="true"></span>
        </div>
        <div class="kpi-value">${esc(k.value)}</div>
        <div class="kpi-body">
          <div class="kpi-foot">
            ${deltaMarkup}
            ${sparkMarkup}
          </div>
          <button class="kpi-action" type="button">View</button>
        </div>
        <div class="kpi-ov">
          <span class="grow">${esc(k.detail || "Quick view")}</span>
          <button class="kpi-menu" type="button" aria-label="Open KPI actions">⋯</button>
        </div>
      </div>`;
  }).join("")}</div>`;
}

// ---------------------------------------------------------------------------
// Small status pill used across reports for Overdue / Realized / Pending / Awaiting
// Re-usable so view.js can call `badge(status)` and keep styling consistent.
// ---------------------------------------------------------------------------
export function badge(status, opts = {}) {
  const s = String(status || "").toLowerCase();
  let cls = "badge";
  if (s.includes("overdue") || s.includes("due") || s.includes("late")) cls += " badge-danger";
  else if (s.includes("realiz") || s.includes("realized") || s.includes("settled")) cls += " badge-success";
  else if (s.includes("await") || s.includes("pending")) cls += " badge-warn";
  else cls += "";
  const txt = opts.text || String(status || "");
  return `<span class="${cls}">${esc(txt)}</span>`;
}

// ---------------------------------------------------------------------------
// Signed bar chart for period series (months). Unlike vbar() it draws a real
// zero baseline — profits rise above it, losses fall below it — and thins the
// x-axis labels when there are many months.
//   items: [{ label, value }]  (ordered oldest → newest)
// ---------------------------------------------------------------------------
export function signedBars(items, opts = {}) {
  const rows = items || [];
  if (!rows.length) return `<div class="chart-empty">No data.</div>`;
  const W = opts.width || 640, H = 220, padL = 52, padR = 12, padT = 14, padB = 30;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const vals = rows.map(r => Number(r.value) || 0);
  const maxV = Math.max(...vals, 0);
  const minV = Math.min(...vals, 0);
  const span = Math.max(1, maxV - minV);
  const zeroY = padT + (maxV / span) * innerH;
  const bw = innerW / rows.length;
  const every = Math.max(1, Math.ceil(rows.length / (opts.maxLabels || 12)));

  const bars = rows.map((r, i) => {
    const v = Number(r.value) || 0;
    const h = Math.abs(v) / span * innerH;
    const x = padL + i * bw + bw * 0.15;
    const w = Math.max(2, bw * 0.7);
    const y = v >= 0 ? zeroY - h : zeroY;
    const color = v < 0 ? "var(--c-danger)" : "var(--c-brand)";
    const text = `${r.label}: ${opts.format ? opts.format(v) : v}`;
    const lbl = (i % every === 0 || i === rows.length - 1)
      ? `<text x="${x + w / 2}" y="${padT + innerH + 18}" text-anchor="middle" class="chart-lbl">${esc(r.label)}</text>` : "";
    return `
      <g class="bar-group" data-chart-tip="${esc(text)}">
        <title>${esc(text)}</title>
        <rect class="bar" x="${x}" y="${y}" width="${w}" height="${Math.max(1, h)}" rx="3" fill="${color}"/>
        ${lbl}
      </g>`;
  }).join("");

  const fmtV = (v) => (opts.format ? opts.format(v) : v);
  const grid = `
    <line x1="${padL}" y1="${zeroY}" x2="${W - padR}" y2="${zeroY}" stroke="var(--c-border)"/>
    <text x="0" y="${padT + 4}" class="chart-lbl">${esc(fmtV(maxV))}</text>
    ${minV < 0 ? `<text x="0" y="${padT + innerH}" class="chart-lbl">${esc(fmtV(minV))}</text>` : ""}
    <text x="0" y="${zeroY + 4}" class="chart-lbl">0</text>`;

  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="${esc(opts.aria || "period chart")}">${grid}${bars}</svg>`;
}
