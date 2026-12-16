# Storage

Everything GridPulse keeps goes through one interface with two implementations:

- `sqlite.js`, on Node's built-in `node:sqlite` (`DatabaseSync`), the default;
- `postgres.js`, on `pg` (node-postgres) with a pool, used when `DATABASE_URL` is set.

`index.js` is the only place that picks one (`openStore(config)`), and it logs `Storage: SQLite`
or `Storage: PostgreSQL`. `fields.js` holds the field ↔ column map both share, so rows come back
in the same shapes. There is no ORM and no other place that talks SQL.

The rules every implementation follows:

- **Every method is `async`**, even though SQLite is synchronous here. Callers always `await`.
- **Plain objects in, plain objects out.** Field names are camelCase; times are epoch
  milliseconds; JSON columns (`history`, `state`, `events`, `payload`, `keys`) come back
  decoded; boolean columns come back as `true`/`false`.
- **Unknown fields throw.** `createX`/`updateX` reject a field the table doesn't have, so a
  typo can't silently drop data.
- **Secrets are never stored in the clear** except webhook signing secrets, which the server
  needs to sign with. Workspace and API keys are stored as SHA-256 hashes.

`createSqliteStore(file)` takes a path or `':memory:'` (tests). `DATABASE_FILE` sets the path.

## Interface

| Area | Methods |
|---|---|
| Settings | `getSetting(key)`, `setSetting(key, value)`, `setSettingIfAbsent(key, value)` (first writer wins; returns the stored value) |
| Readings | `upsertReadings(regionId, periods, source)`, `getReadings(regionId, from, to)`, `countReadings(regionId)`, `pruneReadings(before)` |
| Workspaces | `createWorkspace(ws)`, `getWorkspace(id)`, `getWorkspaceByKeyHash(hash)` |
| Jobs | `createJob`, `getJob`, `listJobs(workspaceId)`, `listJobsByStatus(statuses)`, `updateJob(id, patch)`, `deleteJob(id)` |
| Alerts | `createAlert`, `getAlert`, `listAlerts(workspaceId)`, `listEnabledAlerts()`, `updateAlert`, `deleteAlert` |
| Notifications | `addNotification(n)`, `listNotifications(workspaceId, limit)` |
| API keys | `createApiKey`, `getApiKeyByHash(hash)`, `listApiKeys(workspaceId)`, `updateApiKey`, `touchApiKey(id, now)` |
| Webhooks | `createWebhook`, `getWebhook`, `listWebhooks(workspaceId)`, `listEnabledWebhooks()`, `updateWebhook`, `deleteWebhook` |
| Deliveries | `createDelivery`, `getDelivery`, `updateDelivery`, `listDeliveries(workspaceId, { webhookId, limit })`, `listDueDeliveries(now)`, `claimDueDeliveries(now, { leaseMs, limit })` |
| Push | `savePushSubscription(sub)`, `listPushSubscriptions(workspaceId)`, `deletePushSubscription(endpoint)` |
| Lifecycle | `close()` |

`upsertReadings` merges by `(regionId, period start)`: a later write fills in `actual`
without losing the `forecast` written earlier. `getReadings` returns
`{ regionId, from, to, forecast, actual, intensity, index, source }`, where `intensity` is the
actual when known and the forecast otherwise.

`claimDueDeliveries` is what the webhook dispatcher uses to retry: in one atomic step it picks
the due deliveries and pushes their `next_attempt_at` forward by a lease (longer than one
attempt), so two server processes can't send the same retry. If a process dies mid-send the
lease runs out and the retry is due again.

## PostgreSQL

`createPostgresStore(url, { max })` resolves once the schema is ready. Notes:

- **Schema and migrations.** `MIGRATIONS` in `postgres.js` is a numbered list; on start the
  store takes an advisory lock, creates `schema_migrations` if needed, and applies what isn't
  recorded there, all in one transaction. Every statement is also `IF NOT EXISTS`. To change the
  schema, append a migration with the next number; never edit an applied one.
- **Types.** Times are `BIGINT` epoch ms (parsed back to JS numbers), flags `BOOLEAN`, reals
  `DOUBLE PRECISION`, rule state, events, job history and settings `JSONB`. A delivery's
  `payload` is `JSON`, not `JSONB`, so a retry sends exactly the bytes signed the first time.
  Because JSONB reorders object keys, the engine compares saved state key-order-insensitively.
- **Concurrency.** `upsertReadings` merges duplicates within the call the way sequential
  upserts would, then writes batches of 2,000 with `INSERT … SELECT unnest(…) ON CONFLICT DO
  UPDATE` in one transaction, in a fixed key order. `claimDueDeliveries` uses
  `FOR UPDATE SKIP LOCKED`. `touchApiKey` increments in place; notification ids are an identity
  column; `setSettingIfAbsent` is `ON CONFLICT DO NOTHING`.
- **SSL.** On when the URL has `sslmode=require` (or `ssl=true`) or `PGSSLMODE=require`; the
  certificate is then not verified (`rejectUnauthorized: false`) so hosted providers work
  without a CA bundle. `poolConfig()` builds the options and is unit-tested.
- **History queries.** The history page, heatmap and CSV are computed in `server/history.js`
  from `getReadings`, which returns identical rows from either engine (checked by a test), so
  there is no engine-specific time bucketing.

## Tests

`test/engines.js` lists the engines: SQLite always, PostgreSQL when `PG_TEST_URL` is set. Each
Postgres store in a test gets its own `gridpulse_test_<random>` database, dropped on close.
