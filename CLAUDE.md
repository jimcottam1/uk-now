# UK Now: notes for agents

A static site, the UK sister of Ireland Now (`../ireland-now`) and World Now (`../world-now`), built from World Now's machinery: GitHub Actions runs `scripts/build.js` every hour, which fetches each data layer into `site/data/*.json` and deploys `site/` to GitHub Pages. There is no server. See README.md for every source.

## Commands
- `npm test`: runs `test/*.test.js` (Node's built-in runner, no network). Must pass before any commit.
- `npm run build`: fetches every live source into `site/` (needs network; webcams need `WINDY_API_KEY`, so they fall back to their last good copy locally without it).
- `npx serve site`: preview at http://localhost:3000. After changing only `public/`, copy `public/app.js` and `public/styles.css` into `site/` instead of rebuilding.
- `npm run counties -- <folder>`: regenerate `public/data/counties.geojson` (rarely). Needs Ordnance Survey Boundary-Line unzipped by hand first; see the top of `scripts/prepare-counties.js`.

## How we work
- **Test first.** A new layer or a changed parser needs a test in `test/` with a saved sample response in `test/fixtures/`. Use `mockHttp` and `loadLayer` from `test/helpers.js`. Tests must not depend on today's date.
- **Check a test catches the bug.** After writing one, break the code on purpose and confirm the test fails, then put the code back.
- **Never push, deploy or create GitHub issues without asking the owner.** Pushing to `main` deploys the live site.
- **Look at the real page.** For anything visible, check it in a browser at desktop width and at phone width (390 px). Check the browser console for errors.
- Ask the owner before adding a user-visible feature or a new data source; suggest a recommended option.

## Data rules
- **Only public, permitted sources.** Check `robots.txt` and the source's terms first. Never use a private API key taken from another site's page, never get around CAPTCHAs or bot checks, and never scrape a site whose `robots.txt` disallows it. GDACS, for example, only allows visits 04:00–06:45 UTC, one page a minute.
- **Mind free-tier limits.** Open-Meteo allows 10,000 calls a day. It counts each place in a request as a call, and a place asked for more than 10 variables as more than one (14 variables = 1.4 calls), so keep each request to 10 or fewer. Weather now (97 places, every run), its forecast (every 6 hours) and air quality (every 3 hours) come to about 3,500 a day if a run happens every hour.
- **Every figure shows its age at the source**, not when we fetched it, with an orange ⚠ when it's older than the source's usual update cycle.
- **A failed source keeps its last good copy.** A layer should throw on anything it doesn't recognise rather than publish empty or wrong data.
- Credit every source in its `SOURCE` object (name, URL, licence); the footer lists them automatically.
- No secrets in the page or the repo; keys are GitHub repository secrets.
- **Borders:** Ordnance Survey Boundary-Line ceremonial counties (England), preserved counties (Wales) and lieutenancy areas (Scotland), plus OSNI's six counties, all under the Open Government Licence. Don't hand-edit borders; the few display names changed are listed in `DISPLAY` in `scripts/prepare-counties.js`.

## Code layout
- `scripts/layers/<name>.js`: one per source, exporting `fetch<Name>()` that returns `{ updatedAt, source, sourceTime, ... }`. Register it in `scripts/build.js` with its cache age in hours.
- `scripts/lib/`: `http` (polite fetch with retries; on HTTP 429 it waits a minute and tries once more, unless the limit is daily), `geo` (county lookups: `countyAt`, `countyHas`, `COUNTIES`), `osgb` (British National Grid to GPS), `state` (cache between runs), `redact` (keeps keys out of errors).
- County ids are slugs of the name (`greater-london`, `city-of-edinburgh`); each has `nation` and a `lat`/`lon` well inside it, where weather and air quality are fetched.
- `public/app.js`: the whole front end. `public/styles.css`: copied from Ireland Now, light and dark themes.

## Writing
Plain British English, short sentences, no jargon on the page. Words users will read need the owner's agreement. Times show in the reader's own time zone unless marked UK time.
