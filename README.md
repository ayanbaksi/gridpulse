# GridPulse

**A carbon-aware scheduler for the Great Britain grid.** GridPulse shows how clean the electricity is right now and over the next 48 hours, and tells people and machines *when* to run the things that can wait: charging an EV, the washing machine or dishwasher, a CI build, a nightly batch job. Save a job with a deadline and GridPulse keeps it in the greenest slot as the forecast changes, then reminds you when to start. Scripts can ask the same question over a small REST API or wait for a signed webhook.

_Live demo link goes here after deploy._

The demo server (`DEMO=1`) runs a simulated grid on a fast clock, with 30 days of backfilled history, a few planned jobs and a sample webhook log. Every page and every chart says **Simulated data** when that is what you are looking at.

| Dashboard, dark | Dashboard, light |
| --- | --- |
| ![Current intensity, the greenest windows ahead, the 48-hour forecast and the generation mix](docs/screenshots/dashboard-dark.png) | ![The same dashboard in the light theme](docs/screenshots/dashboard-light.png) |

## Why it matters

The carbon cost of a kilowatt-hour on the GB grid changes by a factor of three or more within a single day, and by more between regions: a windy night in the north of Scotland can sit under 30 gCO2/kWh while South Wales is above 250 at the evening peak. Most of what we plug in doesn't care *when* it runs, only that it's done by morning. Moving a 28 kWh EV charge from the 18:00 peak to the greenest four hours before 07:00 typically avoids a few kilograms of CO2 for nothing. GridPulse makes that the default rather than a chore, for a household and for a build server alike.

## Features

**Now**
- **Live dashboard.** Current intensity in gCO2/kWh with its index (very low to very high, shown with an icon and a label, never colour alone), the lowest and highest point in the next 24 hours, the low-carbon share, and the best time to run something with the greenest three-hour windows ahead.
- **48-hour forecast chart** with a "now" marker and the greenest windows shaded, a hover and keyboard crosshair, and a table view.
- **Generation mix** for the current half hour: a stacked bar by fuel group plus a ranked list.
- **Live updates** over Socket.IO, a "last updated" clock, and a reconnect banner if the connection drops.

**Plan**
- **Best-window finder.** Say how long a job runs and when it has to be done; GridPulse finds the greenest contiguous window that fits and how much CO2 that saves against starting now. Presets for an EV (7 kW for 4 h, 28 kWh), washing machine (1 kWh), dishwasher (1.2 kWh) and a CI build (0.5 kWh), or your own numbers.
- **Planned jobs.** Save the result as a job. The engine re-optimises every planned job when the forecast changes (only for a real gain, so jobs don't flap), walks it through *planned → due → done*, sends a reminder by **Web Push** and an in-app toast when the slot starts, and records the CO2 saved. A savings tracker shows the total and a weekly chart.
- **Alerts.** "Tell me when intensity in my region drops below X" and "tell me when today's greenest window starts". Both are edge-triggered: they fire once when the condition begins, not every five minutes while it lasts.

**Regions and history**
- **Regions.** All 14 GB distribution regions plus the national figure, as a tile cartogram (no map tiles, no external requests) and a ranked bar list. Pick a region once and every page follows it.
- **History.** 30 days per region: daily averages against the period average, an hour × day heatmap, the usually cleanest and dirtiest hours, and a CSV export.

**For developers**
- **REST API** at `/api/v1` with API keys created in the app (stored as SHA-256 hashes, shown once), a per-key rate limit, and an **OpenAPI 3.1** document at `/api/v1/openapi.json` rendered as a readable reference on the Developers page.
- **Webhooks** for `green_window_started` and `intensity_below`, signed with HMAC-SHA256, retried with exponential backoff, with every attempt in a delivery log you can open in the UI.
- **Examples** in [`examples/`](examples): a dependency-free CLI that sleeps until the green window (`npx ./examples/cli`), a GitHub Actions workflow that waits for the greenest hour before a heavy job, and a webhook receiver that verifies signatures.

**Polish**
- Responsive down to a phone, light and dark themes, installable as a PWA.
- Accessible charts: every chart has a table view, tooltips are reachable with the keyboard (arrow keys move between points), and status always has an icon and a word.
- Empty, loading and error states on every page, and a 404.
- Fonts self-hosted with `@fontsource` (Instrument Sans, Instrument Serif, IBM Plex Mono); the app makes no third-party requests from the browser.

## Screens

| Best-window finder | Planned jobs and savings |
| --- | --- |
| ![An EV charge planned for 03:00 tomorrow, 2.4 kg CO2 saved against starting now](docs/screenshots/planner.png) | ![Upcoming jobs, a weekly savings chart and the finished jobs table](docs/screenshots/jobs.png) |

| Regions | History |
| --- | --- |
| ![Tile cartogram of the 14 regions and a ranked list, cleanest first](docs/screenshots/regions.png) | ![Daily averages and an hour-by-day heatmap for 30 days](docs/screenshots/history.png) |

| Developers: keys, webhooks, delivery log, reference | Alerts |
| --- | --- |
| ![A newly created API key, a webhook, the delivery log and the API reference](docs/screenshots/developers.png) | ![Alert rules and recent notifications](docs/screenshots/alerts.png) |

| Phone | Phone, light theme |
| --- | --- |
| ![The dashboard on a phone](docs/screenshots/mobile-dashboard.png) | ![The best-window result on a phone](docs/screenshots/mobile-plan.png) |

## How it works

```mermaid
flowchart LR
  subgraph Upstream
    ESO[Carbon Intensity API<br/>National Grid ESO]
    SIM[Simulator<br/>deterministic by seed]
  end
  ESO -->|provider: ukCarbon.js| P[Poller<br/>one per server, every 5 min,<br/>backoff on errors]
  SIM -->|provider: simulated.js| P
  P -->|current reading per region| S[(Store<br/>SQLite or PostgreSQL)]
  P -->|snapshot changed| IO[Socket.IO]
  IO -->|overview, region state| B[Browsers]
  P -->|every poll| E[Engine]
  E -->|re-optimise, planned → due → done| S
  E -->|notify| IO
  E -->|reminder| WP[Web Push<br/>VAPID]
  WP --> SW[Service worker]
  E -->|events| WH[Webhook dispatcher<br/>HMAC-SHA256, retries]
  WH -->|signed POST| R[Your endpoint]
  WH -->|delivery log| S
  API[REST API /api/v1<br/>API keys, rate limit] -->|reads the cached snapshot| P
```

- **One poller, never the browser.** The server holds the only upstream connection. It polls every five minutes (configurable), keeps the latest snapshot in memory, writes the current half hour for every region to the store, and broadcasts only when something actually changed (a fingerprint of every value a client can see). Browsers and API clients read the cached snapshot, so a thousand dashboards cost the upstream exactly the same as one.
- **Backoff and fallback.** After a failed poll the next upstream call waits 5, 10, 20, 40 minutes, up to an hour, while the server keeps ticking. With `DATA_SOURCE=uk` (the default) a failing upstream falls back to the simulator, and every page shows a banner saying the numbers are simulated until the real feed is back.
- **Regional forecasts are polite.** The national forecast is one request; the 14 regional forecasts are 14 more, so they are cached for 30 minutes and fetched one at a time. If one fails, the last good forecast for that region is kept.
- **The engine** runs after every poll and on a short timer. It re-optimises planned jobs, moves them through their states, evaluates alert and webhook rules, and retries deliveries that are due.
- **Web Push.** VAPID keys come from the environment or are generated once and kept in the store. Subscriptions are per workspace; a subscription the push service reports as gone (404 or 410) is deleted.
- **Webhooks.** Each delivery is a row in the store before the first attempt, so retries survive a restart. The body is signed as `X-GridPulse-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`, with `X-GridPulse-Event` and `X-GridPulse-Delivery` alongside. Anything but a 2xx within 10 s is retried after 30 s, 2 min, 10 min and 1 h, then marked failed. URLs pointing at private or loopback addresses are refused unless `WEBHOOK_ALLOW_PRIVATE=1`.
- **Workspaces instead of accounts.** The first visit creates a workspace and keeps its key in `localStorage`; the server stores only a hash. Jobs, alerts, API keys and webhooks belong to a workspace.
- **Storage** goes through one async interface with two implementations: [`server/store/sqlite.js`](server/store/sqlite.js) on Node's built-in `node:sqlite` (the default) and [`server/store/postgres.js`](server/store/postgres.js) on `pg` (when `DATABASE_URL` is set). Every method returns the same plain objects from either, and every caller awaits; the interface is documented in [`server/store/README.md`](server/store/README.md). See [Storage](#storage).

### The best-window algorithm

The forecast comes in 30-minute settlement periods. A job of *h* hours needs *k* = ⌈2*h*⌉ consecutive periods.

1. Take the periods from the one containing *now* up to the deadline. The window may start now (mid-period) and must **end by the deadline**.
2. Slide a window of *k* periods across them, keeping a running sum, so the whole search is O(*n*). A gap in the data resets the run: a window never bridges missing periods.
3. Pick the lowest average. **Ties go to the earliest window**: same carbon, less waiting.
4. Compare it with the window that starts right now (the *baseline*). The saving is `(baseline average − best average) × kWh`, reported in grams, along with the percentage and how long you would wait.

It answers with an error rather than a bad answer when the deadline has passed, when the deadline is too soon for the job (HTTP 422, `deadline_too_soon`) or when there is no forecast yet. If the deadline is beyond the 48-hour forecast, it searches what exists and says so (`horizonLimited`).

Re-optimising a saved job uses the same search, but only moves the job when the new slot is better by more than 2 g or 2 %, whichever is larger, and never once the slot has started. Each move is recorded on the job.

## Data source and attribution

Grid data comes from the **[Carbon Intensity API](https://carbonintensity.org.uk) by National Grid ESO**, licensed CC BY 4.0. It covers **Great Britain** (England, Scotland and Wales; not Northern Ireland): national intensity with actuals, a 48-hour forecast, the generation mix, and forecasts for the 14 distribution network regions. GridPulse uses `/intensity`, `/intensity/{from}/fw48h`, `/generation`, `/regional` and `/regional/intensity/{from}/fw48h/regionid/{id}`, plus the history endpoints for backfill. It needs no key.

Providers sit behind a small interface ([`server/providers/README.md`](server/providers/README.md)): turn an operator's feed into a normalised snapshot of 30-minute periods per region. Another grid is one new file. India, for example, would fit once a public, documented carbon-intensity feed for its grid exists; GridPulse doesn't claim one does today.

The **simulator** ([`server/providers/simulated.js`](server/providers/simulated.js)) is deterministic for a given seed. It models demand with morning and evening peaks, wind that drifts over days, solar that follows the season's day length with a midday dip in intensity, gas filling the gap, and regional differences (cleaner in Scotland, dirtier in South Wales). Its forecasts are re-issued every three hours with error that grows with lead time, so planned jobs genuinely move. It exists for the demo and as a fallback; whenever its numbers are on screen, the page and each chart say so, and API responses carry `meta.simulated: true`.

## Honest limits

- **Regional data is forecast only.** The upstream API publishes actuals for the national figure, not for regions, so regional "now" is the forecast for the current half hour.
- **Savings are estimates.** They compare forecast intensity for two windows times the energy you entered. They are not measured at the plug, and they use average (not marginal) intensity, as the source does.
- **No accounts.** A workspace lives in one browser's `localStorage`. Clear it and you lose access to that workspace's jobs and keys (they stay on the server until pruned). Fine for a household or a team box; not a multi-user product yet.
- **Push needs a supported browser.** Web Push works in current Chrome, Edge and Firefox, and in Safari (on iPhone and iPad, once the site is added to the home screen). Without it you still get in-app toasts.
- **One process.** The poller, engine and Socket.IO rooms live in one Node process. With PostgreSQL the data is shared and webhook retries are claimed atomically, so two processes never send the same delivery, but live rooms would still need a Socket.IO adapter to scale out.
- **Free hosting forgets with SQLite.** On a host without a persistent disk the SQLite file is reset on restart; set `DATABASE_URL` to a hosted Postgres to keep everything.

## Storage

GridPulse picks its database in one place ([`server/store/index.js`](server/store/index.js)) and says which at startup:

- **SQLite (default).** With `DATABASE_URL` unset, everything lives in one file, `DATABASE_FILE` (`data/gridpulse.db`). Nothing to install; ideal for local use, the demo and a host with a persistent disk. The log says `Storage: SQLite`.
- **PostgreSQL.** Set `DATABASE_URL` and the same data goes to Postgres instead. The log says `Storage: PostgreSQL` (the URL and password are never logged). Use this on free hosts without a disk, where the SQLite file would be wiped on every restart.

On first start against an empty database the server creates its tables and indexes itself and records the step in a `schema_migrations` table, so restarts and later schema changes are safe; there is nothing to run by hand. Times are stored as epoch milliseconds (`BIGINT`), flags as `BOOLEAN` and rule state as `JSONB`; only SHA-256 hashes of workspace and API keys are stored. History writes are batched upserts, webhook retries are claimed with `FOR UPDATE SKIP LOCKED` so two server processes can't send the same one, and the history page, heatmap and CSV come out identical on either engine (a test checks this).

**Getting a free Postgres.** Create a database with any of these (you make the account; GridPulse needs nothing else):

- [Neon](https://neon.tech): create a project, then copy the connection string from *Connection details*.
- [Supabase](https://supabase.com): create a project, then *Connect* → *Connection string* (the session pooler or direct URI).
- [Render Postgres](https://render.com/docs/postgresql): *New* → *Postgres*, then copy the *Internal Database URL* if GridPulse runs on Render too, or the *External* one otherwise.

The string looks like `postgres://user:password@host:5432/dbname?sslmode=require`. Paste it as `DATABASE_URL` in your host's environment settings (on Render: the service's *Environment* tab; the blueprint already lists the variable with `sync: false`). It contains a password, so never commit it, put it in `render.yaml`, or bake it into a Docker image; pass it at run time (`docker run -e DATABASE_URL=... gridpulse`).

**SSL.** Hosted Postgres needs SSL. It is on when the URL has `?sslmode=require` (or `ssl=true`), or when `PGSSLMODE=require` is set; it is off otherwise, which suits a local server. With SSL on, the connection is encrypted but the server's certificate is not checked against a CA (`rejectUnauthorized: false`), because Neon, Supabase and Render use certificates Node can't verify without their CA bundle. Local Docker Postgres needs no SSL setting.

## Stack

Node 22 (`node:sqlite`, `node:test`), Express 5, Socket.IO 4, `web-push`, and `pg` for optional PostgreSQL. React 19 with React Router 7, built by Vite. Charts are hand-written SVG and HTML, with no chart library. No ORM and no CSS framework; no database server unless you choose Postgres.

## Run it locally

Needs Node 22.13 or newer.

```bash
npm install
npm run build
npm start              # live mode: http://localhost:3000, real GB data (falls back to simulated if unreachable)
DEMO=1 npm start       # demo: simulated grid at 60x speed, 30 days of history, sample jobs (workspace key "demo")
```

For development with hot reload, run `npm run dev:server` and `npm run dev:client` in two terminals (or `npm run dev` for both) and open http://localhost:5173.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | unset | PostgreSQL connection string. Set → PostgreSQL; unset → SQLite. Keep it in your host's environment settings, never in the repo |
| `DATABASE_FILE` | `data/gridpulse.db` | SQLite file (created if missing). Ignored when `DATABASE_URL` is set |
| `PGSSLMODE` | unset | `require` turns on SSL for Postgres if the URL doesn't say (`?sslmode=require` in the URL does the same) |
| `PG_POOL_MAX` | `10` | Most Postgres connections the server opens |
| `DATA_SOURCE` | `uk` | `uk` for the Carbon Intensity API (falls back to simulated, with a banner, if it fails) or `simulated` |
| `DEMO` | off | `1` for the demo: simulated data, fast clock, backfilled history, sample jobs and webhook log |
| `DEMO_SPEED` | `60` | How many times faster than real time the demo clock runs |
| `POLL_INTERVAL_MS` | `300000` | How often to poll upstream (minimum 30 s outside the demo) |
| `UK_API_URL` | `https://api.carbonintensity.org.uk` | Upstream base URL |
| `SIM_SEED` | `7` | Seed for the simulator |
| `API_RATE_LIMIT` | `60` | Requests per minute per API key |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | generated | Web Push keys. Generated and stored on first run if unset |
| `VAPID_SUBJECT` | `mailto:gridpulse@example.com` | Contact the push services see; set your own |
| `WEBHOOK_ALLOW_PRIVATE` | off | `1` to allow webhooks to localhost and private addresses (local testing) |
| `TRUST_PROXY` | off | `1` behind a reverse proxy, so rate limits see the client address |

## API

Create a key on the Developers page and send it as a bearer token. Every response is `{ data, meta }`, where `meta` says where the numbers came from (`source`, `simulated`, `updatedAt`, `attribution`). Regions are an id (0 = Great Britain, 1–14) or a slug such as `london` or `north-scotland`.

```bash
export GRIDPULSE_URL=http://localhost:3000
export GRIDPULSE_KEY=gp_live_...

# Intensity and mix now
curl -H "Authorization: Bearer $GRIDPULSE_KEY" "$GRIDPULSE_URL/api/v1/now?region=london"

# 48-hour forecast with the three greenest 3-hour windows
curl -H "Authorization: Bearer $GRIDPULSE_KEY" "$GRIDPULSE_URL/api/v1/forecast?region=gb"

# Greenest 2 hours finishing within the next 12, for a 1.2 kWh job
curl -H "Authorization: Bearer $GRIDPULSE_KEY" \
  "$GRIDPULSE_URL/api/v1/best-window?hours=2&within=12&kwh=1.2&region=london"

# Or with an absolute deadline
curl -H "Authorization: Bearer $GRIDPULSE_KEY" \
  "$GRIDPULSE_URL/api/v1/best-window?hours=4&before=2026-12-17T07:00:00Z&region=13"
```

```json
{
  "data": {
    "region": { "id": 13, "slug": "london", "name": "London" },
    "window": { "from": "2026-12-17T03:00:00.000Z", "to": "2026-12-17T05:00:00.000Z", "average": 127, "index": "moderate" },
    "startNow": { "from": "2026-12-16T09:10:00.000Z", "to": "2026-12-16T11:10:00.000Z", "average": 214, "index": "high" },
    "waitMinutes": 1070,
    "savingPerKwh": 87,
    "savingPercent": 40.7,
    "kwh": 1.2,
    "savedGrams": 104,
    "horizonLimited": false
  },
  "meta": { "source": "uk", "simulated": false, "updatedAt": "2026-12-16T09:05:00.000Z", "attribution": "Carbon Intensity API, National Grid ESO (carbonintensity.org.uk), CC BY 4.0" }
}
```

Each key gets `API_RATE_LIMIT` requests per minute; responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`, and a 429 carries `Retry-After`. The full description is at `/api/v1/openapi.json`.

**Webhooks.** Add one on the Developers page with a URL, the events, a region and (for `intensity_below`) a threshold. The secret is shown once. To verify a delivery, recompute the HMAC over `"<t>.<raw body>"` and compare in constant time; reject anything older than five minutes. [`examples/webhook-receiver/server.mjs`](examples/webhook-receiver/server.mjs) does exactly that.

```json
{
  "id": "evt_3f9c2a71b0e44d18",
  "type": "green_window_started",
  "createdAt": "2026-12-16T13:00:00.000Z",
  "webhookId": "whk_…",
  "data": {
    "region": { "id": 13, "slug": "london", "name": "London" },
    "simulated": false,
    "window": { "from": 1797426000000, "to": 1797433200000, "hours": 2, "average": 71, "index": "low" },
    "intensity": 74
  }
}
```

**In CI.** [`examples/github-actions/green-build.yml`](examples/github-actions/green-build.yml) asks for the greenest hour in the next six, sleeps until it starts, then runs the heavy job. If GridPulse can't be reached it runs straight away, so the scheduler never blocks a build.

## Tests

```bash
npm test
```

89 tests in 14 files, using `node:test` with an in-memory SQLite store, a hand-driven clock, a fake `web-push` and a fake webhook endpoint. Nothing touches the network.

Every test that touches storage (store, API, v1, socket, engine, push, webhooks, poller, history, demo) runs once per available engine: SQLite always, and PostgreSQL too when `PG_TEST_URL` points at a server. Each Postgres test gets a fresh, randomly named `gridpulse_test_*` database that is dropped afterwards. With Postgres the suite is 136 tests, including Postgres-only ones for concurrency (20 parallel delivery claims, retries, API-key uses, notifications, VAPID inits and history upserts across two connection pools, none colliding), migrations running twice and in parallel, and SQLite/Postgres parity of the history, heatmap and CSV. To run them locally with Docker:

```bash
docker run --rm -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
PG_TEST_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres npm test
```

CI does the same with a `postgres:16` service, so every push runs both engines.

- `providers.test.js` parses hand-written fixtures in the Carbon Intensity API's documented shapes (national, 48-hour forecast, generation, regional in both object and array forms), checks the regional forecast cache and error handling, and checks the simulator is deterministic by seed, plausible, seasonal and labelled as simulated.
- `scheduler.test.js` covers the best-window search: the saving against starting now, the deadline, a deadline too soon, ties going to the earliest window, starting mid-period, rounding to half hours, gaps, a deadline past the forecast, greenest windows, and UK days across clock changes.
- `jobs.test.js` covers planning, re-optimisation (moves, ignored tiny gains, started jobs left alone), *planned → due → done* with the saving, and weekly buckets.
- `poller.test.js` checks dedupe of unchanged snapshots, exponential backoff with a cap, the labelled fallback and recovery, shared in-flight polls, and history writes.
- `api.test.js` runs the HTTP API: state and overview, best window with a 422, workspace keys stored only as hashes, jobs and isolation between workspaces, alerts, webhooks with the secret shown once, CSV export and JSON errors.
- `v1.test.js` checks API keys (hash at rest, bearer and `X-API-Key`, revocation), the v1 endpoints and their `meta`, the per-key rate limit with headers, and the OpenAPI document.
- `webhooks.test.js` checks the signature against an independent HMAC, verification failures, URL validation, delivery headers, retries with backoff, giving up, and both trigger rules firing once.
- `push.test.js` covers VAPID key storage, subscribe, test send and unsubscribe, removal of expired subscriptions, and a reminder pushed when a job's slot starts.
- `socket.test.js` runs real Socket.IO clients: the initial overview, region rooms getting only their region, no broadcast for an unchanged poll, notifications reaching only their workspace, and delivery-log updates.
- `engine.test.js`, `history.test.js`, `store.test.js` and `demo.test.js` cover alerts and webhooks firing end to end, a job moved by a forecast change, history summaries and CSV, the store interface (types, atomic delivery claims, key hashes, merged upserts, engine choice and SSL options), and the demo seed.
- `postgres.test.js` holds the Postgres-only concurrency, migration and parity tests (skipped without `PG_TEST_URL`).

## Deploy

The repo includes a `render.yaml` blueprint for Render's free web service, which supports WebSockets. Create a Blueprint from this repo; it builds with `npm ci && npm run build`, starts with `npm start` and reads the real Carbon Intensity API (`DATA_SOURCE=uk`). To run the demo instead, set `DEMO` to `1` in the service's environment. The free instance sleeps when idle and has no persistent disk, so with SQLite workspaces and history reset on restart; for real use paste a free Postgres connection string into `DATABASE_URL` in the service's *Environment* tab (see [Storage](#storage)), or attach a disk and point `DATABASE_FILE` at it, and set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (generate them once with `npx web-push generate-vapid-keys`) so push subscriptions survive restarts.

A `Dockerfile` is included for any container host. It builds the client in one stage and runs as a non-root user with a health check on `/api/health`:

```bash
docker build -t gridpulse .
docker run -p 3000:3000 -v gridpulse-data:/data gridpulse            # live GB data
docker run -p 3000:3000 -v gridpulse-data:/data -e DEMO=1 gridpulse  # demo
docker run -p 3000:3000 -e DATABASE_URL="$DATABASE_URL" gridpulse    # PostgreSQL, URL from your shell, not the image
```

Run a single instance: the poller and the live rooms live in one process.

## Roadmap

- **More than one instance**: a Socket.IO adapter (Postgres or Redis) and a leader for the poller, now that the data can live in Postgres.
- **More grids** through the provider interface, wherever a public, documented carbon-intensity feed exists.
- **Smart-plug integrations** (Home Assistant, Shelly, Tasmota) that switch a load on when its slot starts, rather than only reminding you.
- Accounts with shared team workspaces, and marginal-emissions estimates alongside average intensity.

## License

[MIT](LICENSE) © Ayan Baksi. Grid data © National Grid ESO, CC BY 4.0.

Repository: [github.com/ayanbaksi/gridpulse](https://github.com/ayanbaksi/gridpulse)
