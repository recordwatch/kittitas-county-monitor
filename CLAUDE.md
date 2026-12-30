# Kittitas Jail Roster — Project Context

## Pending verification
Built and merged but not yet seen in production. Remove an item once it's
confirmed, noting the date and evidence.
1. **Reappearance** (added 2026-12-27): the first real `REAPPEARED` line in a
   run log. Check that booking keeps its earlier release in
   `releaseReversals` and has no duplicate record.

## What it is
A public jail roster monitor for Kittitas County, WA, built from the same
template as `recordwatch/skagit-county-monitor`, `clark-county-monitor`,
`lewis-county-monitor` and `cowlitz-county-monitor` (modeled on the Kitsap
monitor). Scrapes the jail roster, tracks bookings and releases, and serves a
static site.

## Source
https://www.co.kittitas.wa.us/sheriff/roster.aspx — one ASP.NET WebForms page
with two tables:
- `#tblRoster-here` (in custody): name, age, city & state, Local ID, arrest
  date+time.
- `#tblRoster-released` (about the last 2 days): name, age, city & state,
  arrest date, released date+time.

Each row's "Details" button carries the booking id (`id="id-47726"`). Details
(sex, charges with statute / offense / case / court, total bail) come from
replaying the button's **form postback**: POST the page's `__VIEWSTATE`,
`__VIEWSTATEGENERATOR`, `__EVENTVALIDATION`, the hidden `hfID` = booking id and
`btnGetDetails=GetDetails`; the response is the whole page (~190 KB) with
`#pnDetails` filled in. The old `robots/JailRoster.asmx/GetInmateDetails`
endpoint returns 401 — don't use it. Details still load after release.

## Architecture
- **Scraper:** `scrape.js` (orchestrator) + `scrapers/kittitas.js` (Cheerio parsing), Node 20 built-in fetch
- **Schedule:** `.github/workflows/scrape.yml`, cron every 30 min (backup only — see Scheduling)
- **Storage:** JSON committed to `data/` — no server, no database
- **Frontend:** React + Vite in `frontend/`, built and pushed to the `gh-pages` branch

## Key facts / gotchas
- Booking `id` = the Details button id. It's unique per booking and shared by
  both tables, so releases match exactly. `localId` is per person.
- The county's page sometimes repeats an identical row; dedupe by id.
- Details cost one ~190 KB request each. Each run fetches details for new
  bookings, new releases (final charges) and released-list-only bookings,
  plus `REFRESH_PER_RUN` (20) least-recently-checked people, 500 ms apart —
  with about 105 people and hourly runs everyone refreshes about every 5 to 6
  hours. The first run fetches all (~130,
  ~3 min).
- Bookings that start and end between runs only appear in the released
  table; they're added with `fromReleasedList: true`.
- Release: `releaseSource: 'official'` from the released table, else
  `'observed'` (scrape time); retried for 3 days. Only a release time that
  is a real time (`isLocalIso()` in `scrapers/kittitas.js`: right shape and
  every part in range) counts, because `toLocalIso()` returns the county's
  raw text when it can't parse it (fixed 2026-12-27; before, "Pending" would
  have been stored as an official time; 0 bad values in the data then). A
  row with an unreadable time is logged as `RELEASE TIME UNREADABLE` and
  ignored until it parses, so a released-list-only booking is added later.
- Reappearance: if a booking marked released is listed again, it goes back
  to `in_custody`, the run logs `REAPPEARED`, and the undone release is kept
  in `releaseReversals` (`{ releasedAt, releaseSource, reversedAt }`, oldest
  first; added 2026-12-27, same as Clark). Before that the release was
  silently erased, so "0 reversals" in older data proves nothing.
- "Arrest Date" is used as `bookedAt` (it's the only intake time given).
- Blank city & state prints as ","; stored as null.
- First county with demographics: age (roster) and sex (details). No
  arresting agency, arrest type or housing location.
- Court codes: SUP Superior, LDC / UDC = Lower / Upper Kittitas District
  Court, USM = U.S. Marshals hold; OS, CEMU, OCC unknown.
- Dates are `M/D/YYYY h:mm:ss AM/PM` Pacific; stored as `YYYY-MM-DDTHH:MM:SS`.
- Safety: if the roster comes back empty, or more than 15% **and** more than
  5 of the people in custody last run are missing from it by booking id,
  the run exits non-zero without marking anyone released (was a 50% head
  count drop until 2026-12-09). 15%, like Skagit, because it runs hourly and
  releases bunch up per run: a backtest of 1,651 runs (2026-10..12-09) found
  at most 8 of 115 people (7.0%) leaving between two runs. A trip writes
  nothing, so it repeats every run until handled: for a real large drop, run
  the workflow by hand with `allow_large_drop` checked (`ALLOW_LARGE_DROP=1`).
  An empty roster is never accepted.
- Column headers are checked before any table is read (`ROSTER_HEADERS`,
  `RELEASED_HEADERS`, `DETAILS_HEADERS` in `scrapers/kittitas.js`, added
  2026-12-09), because columns are read by position. A changed in-custody
  header fails the run with nothing written. A changed released header logs
  the error and drops that table, so release times fall back to `observed`
  (retried for 3 days). A changed details header counts as a failed details
  fetch, so the charges we have are kept.
- Tests: `npm test` (parser header checks, release-time checks and
  reappearance, and end-to-end runs of `scrape.js` against built pages in a
  throwaway `DATA_DIR`, with `SKIP_DETAILS=1`).

## Scheduling (important)
- GitHub's own `schedule:` cron is unreliable for small repos — Kitsap's
  measured gaps were 3–9 hours (median ~5.5 h), not 30 minutes.
- The real trigger is an external **cron-job.org** job that POSTs about
  every hour (measured 2026-12-21: median gap 1 hour over the last 100 runs) to
  `https://api.github.com/repos/recordwatch/kittitas-county-monitor/actions/workflows/scrape.yml/dispatches`
  with body `{"ref":"main"}`.
- Each cron-job.org job has its own fine-grained GitHub token (Actions:
  read & write); it is not one shared token (corrected 2026-12-27). This
  repo's is **"kittitas co"**, which **expires Aug 1, 2027** (matched by name in GitHub's token list on 2026-12-27; not yet confirmed from a run). After
  that, runs silently fall back to GitHub's slow schedule: renew it and
  update the job's `Authorization` header before then. To see which token a job sends, open its latest attempt's DETAILS in
  cron-job.org: GitHub's reply header `github-authentication-token-expiration`
  is that token's expiry date.

## Data files
- `data/change_log.json` — every booking ever seen, newest `bookedAt` first
- `data/stats.json` — precomputed stats (`stats.js`)
- `data/status.json` — `{ inCustody, lastUpdated }`

## Look
- Gray look since 2026-12-30, shared with wajaildata.org: palette in `frontend/src/theme.css` (from `mason-jail-roster` `GRAY_COLORS`), Barlow Condensed headings, Lato body, Cardo italic names in a lighter card, charcoal top bar, double line kept under the header
- Light only: dark mode and its toggle were removed (user's call); page is cream `#F2EFE6`, name cards `#FBF9F4`
- Red, yellow and green are only for data, never decoration; no blue
- Dates read like the dateline at the top (`prettyDateTime` and `longDateTime` in `frontend/src/format.js`)

## Local dev
- `ROSTER_HTML_FILE=page.html SKIP_DETAILS=1 node scrape.js` parses a saved
  page without posting for details
- Node's fetch ignores HTTPS_PROXY; in a proxied sandbox run with
  `NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=<ca bundle>`
- Frontend: copy `data/*.json` into `frontend/public/data/`, then `cd frontend && npm run dev`
