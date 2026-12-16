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
| **Subscription and GMP history of IPOs that are open today** | every **15 minutes**, 08:37–23:22 IST |
| **Everything else** — Live market list, GMP Board, Calendar, all other IPO details | every **hour** (a full run when the last one is 50+ minutes old, and always once at the start of each Indian day) |
| Overnight (23:47–07:47 IST) | one full run an hour |
| The open page | checks for new data every **15 minutes** while it is on screen; it downloads the open IPO's details when they changed and the three lists when a new full build exists |

A static site cannot know whether anyone is looking at it, so the 15-minute run is kept light instead: it only touches IPOs whose bidding is open today, and when none is open it does nothing at all (no request, no deployment) — on such a day only the hourly run changes anything, and that is **normal, not a fault**. Pressing **Refresh** in a tab, or **Refresh data** in a details window, loads the newest published data at once.

### Overlapping, delayed and queued runs

GitHub's scheduler is "best effort": a run can start late (the start of every hour is named as a busy time) and some are dropped; and for each *concurrency group* GitHub keeps **one running and one waiting** run and cancels any older waiting one. The workflow is built around those rules:

* **Every run is "latest wins".** It reads the data as it is *now* and publishes it, so a late or missing tick only makes the data a little older, never wrong, and nothing has to be caught up.
* **No run can outlive the 15-minute tick.** The data build has a time budget (6 min for a full run, 3 min for a fast one); past it nothing new is requested, what has been read is published and the rest keeps its last good copy. The build step is cut off at 8 minutes and the job at 10. (Without a budget, a source that hangs could keep a run busy for far longer than the tick; the next ticks then queue behind it, get replaced or cancelled, and a run that is cut off deploys nothing.)
* **Ticks released together collapse into one.** A run that finds the last build under 4 minutes old does nothing and deploys nothing.
* **One run at a time.** `concurrency: group: pages` with `cancel-in-progress: false`: a newer run waits for the one in progress and is never allowed to cancel a deployment half way; if several wait, only the newest stays. Deployments therefore never overlap.
* **No two scheduled runs are ever closer than 15 minutes**, and none starts on a round time. At the two moments the schedule changes between *every 15 minutes* and *hourly* the lines are 25 and 50 minutes apart. Cron times are UTC; India has no daylight saving (IST = UTC + 5:30 all year), and `tests/site.test.js` checks the schedule in Indian time.
* **A new Indian day starts with a full run**, so "open today" is never worked out from yesterday's list.

### What visitors can see

The files the site serves contain only what the pages draw: no feed names, no error texts, no parser notes, no addresses. IPO ids are opaque (a keyed hash, so no file name mirrors the data sources' own links), every text is scrubbed of source names, and before each publish the finished files **and the pages** are scanned — if anything still names a source, the publish stops and the site keeps its previous data.

The data addresses are in one file, `scraper/config/sources.js`, and nowhere else. To keep them out of a public repository as well, put them in the repository secret `IPO_SOURCES` (see below) and empty the built-in ones in that file; GitHub then hides them in logs too.

---

## Deploy (3 steps)

1. **Put the files in a GitHub repository.** Use a dedicated repository (GitHub allows one Pages site per repository). Copy the contents of this folder to its root and push to `main` (or `master`).
2. **Settings → Pages → Build and deployment → Source = "GitHub Actions".**
3. **Actions tab → "Update data and deploy" → Run workflow.** After about a minute the site is live at the URL shown in the run's *deploy* step. From then on it refreshes itself.

That is all: no secret is needed.

*Optional — keep the addresses out of the repository:* add a repository secret **`IPO_SOURCES`** (Settings → Secrets and variables → Actions) holding one line of JSON with four web addresses — `site` (the IPO list and details), `gmp` (the grey-market table), `holidayPage` and `holidayApi` (the exchange's holiday page and feed) — and then empty the four built-in values in `scraper/config/sources.js`. A secret that is present but not valid never stops the updates: the build says so in its log and uses the built-in addresses. A second optional secret `IPO_ID_SALT` (any random text) makes the opaque IPO ids unguessable.

---

## Is it updating? (2-minute check)

1. **Actions tab → "Update data and deploy".** During Indian daytime there should be a new run about every 15 minutes (a few minutes late now and then is normal; GitHub may also skip one), and one per hour overnight. The *Event* of those runs is **schedule**. Open one: the first line of its *Summary* says what it did.
   * "**new data → the site is deployed**" — working.
   * "**nothing to refresh (no IPO is open today)**" — working; nothing needed refreshing.
   * "**the last build is only minutes old**" — working; a delayed run that GitHub released together with the previous one stepped aside.
   * "**the data build FAILED or ran out of time**" / a red cross — open the run; the red step names the reason.
   * *Cancelled* runs next to a running one are the waiting-run rule above, not a fault.
2. **Open `https://<you>.github.io/<repo>/data/manifest.json`** in a browser. `at` is the time (UTC) of the last data refresh, `main` the last full (hourly) one.
3. A run that says *success* but shows nothing new is a source problem, not a schedule problem: see *Troubleshooting*.

### Rock-solid 15 minutes (optional)

If GitHub's own scheduler is too slow for you, an outside timer can start the very same run, on time. Any free cron service works (for example cron-job.org):

1. GitHub → your profile → Settings → Developer settings → *Fine-grained personal access tokens* → new token, only this repository, permission **Actions: Read and write**. Copy it.
2. In the timer service create a job, every 15 minutes (use minutes like 5, 20, 35, 50), that sends **POST** to
   `https://api.github.com/repos/<you>/<repo>/actions/workflows/pages.yml/dispatches`
   with the headers `Accept: application/vnd.github+json`, `Authorization: Bearer <token>` and `X-GitHub-Api-Version: 2022-11-28`, and the body `{"ref":"main","inputs":{"mode":"auto"}}`.

Keeping the built-in schedule as well is harmless: the rules above make a second start in the same minutes do nothing.

---

## Try it locally

Node 22 or newer. No `npm install` — there are no dependencies.

```bash
npm run demo        # sample data, fully offline, served on http://localhost:8080
npm test            # parsers, build, public files, pages, workflow, schedule, time budget
```

With real data on your own computer (the built-in addresses are used unless you save your own JSON as `scraper/config/sources.local.json`, which is git-ignored): `npm run build:data` (add `-- --mode fast` for the 15-minute kind of run) and `npm run serve`.

---

## Settings you may want to change

| What | Where |
|---|---|
| Schedule | the two `cron:` lines in `.github/workflows/pages.yml` (UTC; keep the 15-minute line — the tests fail if the schedule becomes hourly only) |
| Page refresh intervals | `LISTS_REFRESH_MS` in `site/js/app.js`, `DETAIL_REFRESH_MS` in `site/js/views/live-market.js` |
| How old the lists may get before a 15-minute run becomes a full one; the time budget of a run | `FULL_EVERY_MS`, `BUDGET_MS`, `FAST_BUDGET_MS`, `MIN_GAP_MS` in `scraper/build-data.js` |
| Page wording / layout rules of the sources | `scraper/config/market-urls.js` |
| Title, colours | `site/index.html`, `site/styles/tokens.css` |

---

## Troubleshooting

**"No data" / "not available yet" on the site.** Run the workflow once (step 4) and check that Pages → Source is *GitHub Actions*.

**A tab says the data is not available right now.** Open the latest run in the Actions tab. The *Build the data* step lists each feed with the reason . Common causes:

* *A source refuses the request (HTTP 403 / 429).* Some sites block the IP ranges of GitHub's hosted runners. Either use a **self-hosted runner** (change `runs-on: ubuntu-latest` to `runs-on: self-hosted` in the `build` job), or run `npm run build:data` yourself and commit `site/data`.
* *A source changed its page layout.* Run the workflow manually with **debug** ticked: the raw pages are kept for a day as the `market-debug` artifact. Then adjust the wording lists in `scraper/config/market-urls.js`.

Meanwhile each tab keeps showing its last good data.

**Runs are not happening at all.** Check, in this order: (1) Settings → Actions → General → *Allow all actions* is selected; (2) the workflow file is on the repository's **default branch** (scheduled runs only ever use that branch's copy); (3) the repository is not a **fork** (GitHub switches schedules off in forks until you press *Enable workflow* in the Actions tab); (4) the `cron:` lines in `.github/workflows/pages.yml` are still the two 15-minute / hourly ones — a single `cron: "32 * * * *"` line means *hourly only*.

**"The deployment was rejected or didn't satisfy other protection rules."** The *deploy* job is refused by the `github-pages` environment before it starts. Open the failed run: the line just above names the reason, usually *Branch "…" is not allowed to deploy to github-pages*. Fix it in **Settings → Environments → github-pages**: under *Deployment branches and tags* choose *No restriction*, or *Selected branches and tags* and add your default branch (`main`); remove *Required reviewers* and *Wait timer* (or approve the waiting run). Runs started by hand on another branch are no longer deployed (the build still runs), so they cannot cause this.

**Runs are red.** Open the run: the red step names the reason. An invalid `IPO_SOURCES` secret is only a warning (the built-in addresses are used).

**The schedule stopped.** GitHub disables scheduled workflows after 60 days without repository activity. The workflow re-enables itself on every scheduled run, which normally prevents it; if it ever happens, press *Enable workflow* in the Actions tab.

**Private repository.** GitHub Pages from a private repo needs a paid GitHub plan. Actions minutes are limited (2,000 a month on the free plan): a 15-minute run takes about a minute when nothing is open and a few when an IPO is open (never more than 10); budget roughly 1,500–3,000 minutes a month, and on a private repo consider a lighter schedule.

---

## Good to know

* **Dates** are Indian calendar dates (the build runs in `Asia/Kolkata`).
* **Search engines:** the page carries `noindex`. It has a strict Content-Security-Policy (same-origin only, no inline scripts, no third-party requests, no cookies, no analytics).
* **The data is scraped, unofficial and can be late or wrong.** The pages carry no disclaimer text by design — add one in `site/index.html` if you publish this for others. Check the sources' terms of use before showing their data publicly.
* **Data content:** names, prices, dates and figures are what the sources print; the layout of the GMP Board and Live market follows the original app.
