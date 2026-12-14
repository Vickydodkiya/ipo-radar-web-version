# IPO Radar

The **IPO tabs** of IPO Manager as a website you host yourself on GitHub Pages:

| Tab | What it shows |
|---|---|
| **Live market** | Open / upcoming / recently listed IPOs as cards, with a details window (overview, GMP, subscription, lots & profit, reservation, financials, company). Filters, search, sorting. |
| **GMP Board** | The grey-market premium table, sortable. |
| **Calendar** | Agenda and month views of opens, closes, allotments, listings and exchange holidays. Clicking an IPO opens its details in *Live market*. |

Not included (they need the desktop app's local database): *My IPOs*, Create / Update IPO, Apply.

---

## How it works

A web page cannot read other websites (the browser blocks it), so the data is collected **ahead of time** by a GitHub Actions workflow and deployed with the pages:

```
GitHub Actions                                          GitHub Pages
  1. collect  → private snapshot (.cache/data)  ─┐
  2. publish  → site/data/*.json (sanitized)    ─┴──►   site/  (static pages + data)
```

* `scraper/` — the original IPO Manager parsers, unchanged, plus the build.
* `site/` — the website; it only reads `site/data/*.json` from its own address.
* `.github/workflows/pages.yml` — the schedule.

### Refresh timing

| What | How often |
|---|---|
| **Subscription and GMP history of IPOs that are open today** | every **15 minutes**, 09:30–19:20 IST |
| **Everything else** — Live market list, GMP Board, Calendar, all other IPO details | every **hour** |
| **NSE/BSE exchange holiday calendar** | once every **30 days** in scheduled runs; manual and code pushes refresh it immediately |
| The open page | re-reads the open IPO's details every **15 minutes**, and the three lists every **hour**, while it is on screen |

A static site cannot know whether anyone is looking at it, so the 15-minute run is kept light instead: it only touches IPOs whose bidding is open today, and when none is open it does nothing at all (no request, no deployment). Pressing **Refresh** in a tab, or **Refresh data** in a details window, loads the newest published data at once.

### What visitors can see

The files the site serves contain only what the pages draw: no feed names, no error texts, no parser notes, no addresses. IPO ids are opaque (a keyed hash, so no file name mirrors the data sources' own links), every text is scrubbed of source names, and before each publish the finished files **and the pages** are scanned — if anything still names a source, the publish stops and the site keeps its previous data.

The three data addresses are **not in this repository either**. They live in one repository secret, `IPO_SOURCES`, and GitHub hides them in workflow logs. A public repository therefore shows no sign of where the data comes from.

---

## Deploy (4 steps)

1. **Put the files in a GitHub repository.** Use a dedicated repository (GitHub allows one Pages site per repository). Copy the contents of this folder to its root and push to `main` (or `master`).
2. **Add the secret.** Settings → Secrets and variables → Actions → *New repository secret* → name **`IPO_SOURCES`**, value: the single line from `IPO_SOURCES-secret-value.txt` (delivered next to this zip — paste it, then keep that file out of the repository).
   *(Optional: a second secret `IPO_ID_SALT` with any random text makes the opaque IPO ids unguessable.)*
3. **Settings → Pages → Build and deployment → Source = "GitHub Actions".**
4. **Actions tab → "Update data and deploy" → Run workflow.** After about a minute the site is live at the URL shown in the run's *deploy* step. From then on it refreshes itself.

If step 2 is missed the run stops with *"The data sources are not configured"* — add the secret and run it again.

The secret holds one line of JSON with four web addresses: `site` (the IPO list and details), `gmp` (the grey-market table), `holidayPage` and `holidayApi` (the exchange's holiday page and feed). See `scraper/config/sources.js`.

---

## Try it locally

Node 22 or newer. No `npm install` — there are no dependencies.

```bash
npm run demo        # sample data, fully offline, served on http://localhost:8080
npm test            # 122 tests: parsers, build, public files, pages, workflow
```

With real data on your own computer: save the same JSON as `scraper/config/sources.local.json` (git-ignored), then `npm run build:data` (add `-- --mode fast` for the 15-minute kind of run) and `npm run serve`.

---

## Settings you may want to change

| What | Where |
|---|---|
| Schedule | the two `cron:` lines in `.github/workflows/pages.yml` (UTC) |
| Page refresh intervals | `LISTS_REFRESH_MS` in `site/js/app.js`, `DETAIL_REFRESH_MS` in `site/js/views/live-market.js` |
| How old the lists may get before a 15-minute run becomes a full one | `FULL_EVERY_MS` in `scraper/build-data.js` |
| Page wording / layout rules of the sources | `scraper/config/market-urls.js` |
| Title, colours | `site/index.html`, `site/styles/tokens.css` |

---

## Troubleshooting

**"No data" / "not available yet" on the site.** Run the workflow once (step 4) and check that Pages → Source is *GitHub Actions*.

**A tab says the data is not available right now.** Open the latest run in the Actions tab. The *Collect and publish the data* step lists each feed with the reason (addresses are shown as `***`). Common causes:

* *A source refuses the request (HTTP 403 / 429).* Some sites block the IP ranges of GitHub's hosted runners. Either lower the schedule, or use a **self-hosted runner** (change `runs-on: ubuntu-latest` to `runs-on: self-hosted` in the `build` job), or run `npm run build:data` yourself and commit `site/data`.
* *A source changed its page layout.* Run the workflow manually with **debug** ticked: the raw pages are kept for a day as the `market-debug` artifact. Then adjust the wording lists in `scraper/config/market-urls.js`.

Meanwhile each tab keeps showing its last good data.

**The schedule stopped.** GitHub disables scheduled workflows after 60 days without repository activity. The workflow re-enables itself on every scheduled run, which normally prevents it; if it ever happens, press *Enable workflow* in the Actions tab.

**Private repository.** GitHub Pages from a private repo needs a paid GitHub plan. Actions minutes are limited (2,000 a month on the free plan): a 15-minute run takes about a minute when nothing is open and about two when an IPO is open; budget roughly 1,500–3,000 minutes a month, and on a private repo consider a lighter schedule.

---

## Good to know

* **Dates** are Indian calendar dates (the build runs in `Asia/Kolkata`).
* **Search engines:** the page carries `noindex`. It has a strict Content-Security-Policy (same-origin only, no inline scripts, no third-party requests, no cookies, no analytics).
* **The data is scraped, unofficial and can be late or wrong.** The pages carry no disclaimer text by design — add one in `site/index.html` if you publish this for others. Check the sources' terms of use before showing their data publicly.
* **Data content:** names, prices, dates and figures are what the sources print; the layout of the GMP Board and Live market follows the original app.
