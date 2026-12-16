# IPO Radar

The **IPO tabs** of IPO Manager as a website you host yourself on GitHub Pages:

| Tab | What it shows |
|---|---|
| **Live market** | Open / upcoming / recently listed IPOs as cards, with a details overlay (overview, subscription, GMP history, financials, valuation, reservation, company, dates). Filters, search and sorting. |
| **GMP Board** | The grey-market premium table, sortable. |
| **Calendar** | Agenda and month views of opens, closes, allotments, listings and exchange holidays. Clicking an IPO opens its details in *Live market*. |

Not included, because they need the desktop app's local database or its other tools: *My IPOs*, Create / Update IPO, Apply (IPO Bridge), "Sync holidays" button.

---

## How it works

A web page cannot read other websites (the browser blocks it), so the data is collected **ahead of time**:

```
GitHub Actions (every 15 min)            GitHub Pages
  node scraper/build-data.js     ──►     site/            (static HTML/JS/CSS)
     │  the original app's parsers       site/data/*.json  (fresh snapshots)
     └─ writes site/data/*.json
```

* `scraper/` — the original IPO Manager parsers, unchanged, plus `build-data.js` which runs them and writes JSON files.
* `site/` — the website. It only reads `site/data/*.json` from its own address, so it works at `https://<you>.github.io/<repo>/` and on a custom domain alike.
* `.github/workflows/pages.yml` — builds the data on a schedule (every 15 min from 08:30 to 23:30 IST, hourly overnight), on every push, and on demand, then deploys `site/`.

If one source is down, the site keeps that feed's **last good data**, marks it *stale*, and says why in the status chip in the header. Feeds are independent — a failing GMP table never takes down the Live market or the Calendar. If nothing has ever loaded, each tab shows a plain explanation instead of an empty page.

---

## Deploy (3 steps)

1. **Put the files in a GitHub repository.** Use a dedicated repository (GitHub allows one Pages site per repository). Copy the contents of this folder to its root, commit and push to `main` (or `master`).
2. **Settings → Pages → Build and deployment → Source = "GitHub Actions".**
3. **Actions tab → "Update data and deploy" → Run workflow.** After about a minute the site is live at the URL shown in the run's *deploy* step. From then on it refreshes itself.

That is all; there is nothing to install on your side and no secrets to add.

> The first push also runs the tests. The first run may deploy before the Pages source was switched — if so, switch it (step 2) and run the workflow again.

---

## Try it locally

Node 22 or newer. No `npm install` is needed — there are no dependencies.

```bash
npm run demo        # builds sample data offline and serves the site on http://localhost:8080
npm run build:data  # builds real data into site/data (needs internet access to the sources)
npm run serve       # serves site/ on http://localhost:8080  (npm run serve -- --port 9000 --base /ipo-radar/)
npm test            # 102 tests: parsers, build pipeline, site adapter, static checks
```

`npm run demo` uses made-up sample pages, shows a "demo data" banner, and never touches the network.

---

## Settings you may want to change

| What | Where |
|---|---|
| How often the data refreshes | the two `cron:` lines in `.github/workflows/pages.yml` (UTC). GitHub may delay scheduled runs by a few minutes. |
| Source addresses, the wording searched for on the pages | `scraper/config/market-urls.js` — the one file to edit when a source changes its layout. |
| How many IPO detail pages are fetched per run, pauses, keep-last-good windows | `TUNE` at the top of `scraper/build-data.js`. |
| Page title, colours | `site/index.html`, `site/styles/tokens.css`. |

---

## Troubleshooting

**The site says "No data has been published yet".** Run the workflow once (step 3). Check that Pages → Source is *GitHub Actions*.

**The header chip says "stale" or a feed shows an error.** Open the latest run in the Actions tab; the *Build the data* step prints each feed's status and the reason. Common causes:

* *A source refuses the request (HTTP 403 / 429 / timeouts).* Some sites block the shared IP ranges GitHub's hosted runners use. Options: lower the schedule frequency; or use a **self-hosted runner** (any always-on computer, even a Raspberry Pi — change `runs-on: ubuntu-latest` to `runs-on: self-hosted` in the `build` job, keep `deploy` as is); or run `npm run build:data` yourself and commit `site/data`.
* *The source changed its page layout.* The run uploads a `market-debug` artifact (kept 3 days) with the raw page the parser could not read. Add the new wording to the lists in `scraper/config/market-urls.js`.

**The schedule stopped.** GitHub disables scheduled workflows after 60 days without repository activity. The workflow re-enables itself on every scheduled run, which normally prevents it; if it ever happens, press *Enable workflow* in the Actions tab.

**Private repository.** GitHub Pages from a private repo needs a paid GitHub plan, and Actions minutes are limited (2,000 a month on the free plan). The default schedule is about 70 runs a day, each billed as roughly 2 minutes (the build and the deploy job, each rounded up) — around 4,000 minutes a month — so on a private repo lower the frequency (for example hourly).

---

## Good to know

* **Freshness.** The site shows a snapshot, at most about 15 minutes old during the day. The page checks for a newer snapshot every 5 minutes and when you return to the tab, and refreshes itself.
* **Dates** are Indian calendar dates (the build runs in `Asia/Kolkata`).
* **Sources are not named** anywhere on the site, in the data files or in error messages — the addresses live only in `scraper/config/market-urls.js`. Check the sources' terms of use before publishing their data on a public website; if in doubt, keep the repository private or restrict who can view the Pages site.
* **Search engines:** the page carries `noindex`.
* **Security:** the page has a strict Content-Security-Policy (same-origin only, no inline scripts, no third-party requests, no cookies, no analytics).
* **Not financial advice.** The data is scraped, unofficial and can be wrong or late; the page footer says so.
