# Storage

Everything GridPulse keeps goes through one module, `sqlite.js`, built on Node's built-in
`node:sqlite` (`DatabaseSync`). There is no ORM and no other place that talks SQL.

The rules every implementation follows, so a Postgres store can drop in later:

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
| Settings | `getSetting(key)`, `setSetting(key, value)` |
| Readings | `upsertReadings(regionId, periods, source)`, `getReadings(regionId, from, to)`, `countReadings(regionId)`, `pruneReadings(before)` |
| Workspaces | `createWorkspace(ws)`, `getWorkspace(id)`, `getWorkspaceByKeyHash(hash)` |
| Jobs | `createJob`, `getJob`, `listJobs(workspaceId)`, `listJobsByStatus(statuses)`, `updateJob(id, patch)`, `deleteJob(id)` |
| Alerts | `createAlert`, `getAlert`, `listAlerts(workspaceId)`, `listEnabledAlerts()`, `updateAlert`, `deleteAlert` |
| Notifications | `addNotification(n)`, `listNotifications(workspaceId, limit)` |
| API keys | `createApiKey`, `getApiKeyByHash(hash)`, `listApiKeys(workspaceId)`, `updateApiKey`, `touchApiKey(id, now)` |
| Webhooks | `createWebhook`, `getWebhook`, `listWebhooks(workspaceId)`, `listEnabledWebhooks()`, `updateWebhook`, `deleteWebhook` |
| Deliveries | `createDelivery`, `getDelivery`, `updateDelivery`, `listDeliveries(workspaceId, { webhookId, limit })`, `listDueDeliveries(now)` |
| Push | `savePushSubscription(sub)`, `listPushSubscriptions(workspaceId)`, `deletePushSubscription(endpoint)` |
| Lifecycle | `close()` |

`upsertReadings` merges by `(regionId, period start)`: a later write fills in `actual`
without losing the `forecast` written earlier. `getReadings` returns
`{ regionId, from, to, forecast, actual, intensity, index, source }`, where `intensity` is the
actual when known and the forecast otherwise.

## Moving to Postgres

Write `postgres.js` exporting `createPostgresStore(url)` with the same methods, using the
column names in `SCHEMA` (all types map directly; use `jsonb` for the JSON columns and
`bigint` for times), and pick it in `server/index.js` from `DATABASE_URL`. The test suite
runs against `':memory:'` today; point it at the new store to check parity.
