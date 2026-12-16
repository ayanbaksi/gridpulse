// PostgreSQL storage on node-postgres (`pg`) with a connection pool. Same async interface and
// row shapes as ./sqlite.js (see ./README.md), so no caller knows which one it has.
//
// Types: times are epoch milliseconds in BIGINT columns and come back as JS numbers; booleans
// are BOOLEAN; JSON fields are JSONB, except a webhook delivery's payload, which is JSON so the
// exact bytes that were signed and sent the first time are sent again on every retry.
import pg from 'pg';
import { SQL_TABLE, TABLES } from './fields.js';

const INT8_OID = 20;
// BIGINT comes back from pg as a string by default; every BIGINT here is epoch ms or a
// row id, all well inside Number.MAX_SAFE_INTEGER, so parse them to numbers.
const pgTypes = {
  getTypeParser: (oid, format) => (oid === INT8_OID && format !== 'binary' ? (v) => (v === null ? null : Number(v)) : pg.types.getTypeParser(oid, format)),
};

/** Numbered schema changes. Append new ones; never edit or reorder applied ones. */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);

CREATE TABLE IF NOT EXISTS readings (
  region_id INTEGER NOT NULL,
  period_start BIGINT NOT NULL,
  period_end BIGINT NOT NULL,
  forecast DOUBLE PRECISION,
  actual DOUBLE PRECISION,
  intensity DOUBLE PRECISION NOT NULL,
  idx TEXT,
  source TEXT NOT NULL,
  PRIMARY KEY (region_id, period_start)
);
CREATE INDEX IF NOT EXISTS readings_start ON readings (period_start);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  preset TEXT,
  region_id INTEGER NOT NULL,
  duration_min INTEGER NOT NULL,
  deadline BIGINT NOT NULL,
  kwh DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned', 'due', 'done', 'cancelled')),
  slot_start BIGINT NOT NULL,
  slot_end BIGINT NOT NULL,
  slot_avg DOUBLE PRECISION NOT NULL,
  baseline_avg DOUBLE PRECISION NOT NULL,
  saved_g DOUBLE PRECISION,
  revisions INTEGER NOT NULL DEFAULT 0,
  history_json JSONB NOT NULL DEFAULT '[]',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  due_at BIGINT,
  done_at BIGINT
);
CREATE INDEX IF NOT EXISTS jobs_ws ON jobs (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('intensity_below', 'green_window_started')),
  region_id INTEGER NOT NULL,
  threshold DOUBLE PRECISION,
  window_hours DOUBLE PRECISION,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  state_json JSONB NOT NULL DEFAULT '{}',
  last_fired_at BIGINT,
  fire_count INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS alerts_ws ON alerts (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT,
  ts BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_ws ON notifications (workspace_id, ts);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at BIGINT NOT NULL,
  last_used_at BIGINT,
  use_count INTEGER NOT NULL DEFAULT 0,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS api_keys_ws ON api_keys (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  events_json JSONB NOT NULL,
  region_id INTEGER NOT NULL,
  threshold DOUBLE PRECISION,
  window_hours DOUBLE PRECISION,
  secret TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  state_json JSONB NOT NULL DEFAULT '{}',
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS webhooks_ws ON webhooks (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  event TEXT NOT NULL,
  payload JSON NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'retrying', 'succeeded', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  response_status INTEGER,
  error TEXT,
  duration_ms INTEGER,
  next_attempt_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS deliveries_ws ON webhook_deliveries (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS deliveries_due ON webhook_deliveries (next_attempt_at) WHERE status = 'retrying';

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS push_ws ON push_subscriptions (workspace_id);
`,
  },
];

// Any constant works; it only has to be the same in every GridPulse process on the database.
const MIGRATION_LOCK = 0x67726964; // "grid"

const SSL_ON = new Set(['require', 'verify-ca', 'verify-full', 'no-verify']);

/**
 * Pool options from a connection URL. SSL is on only when the URL (`?sslmode=require`, or
 * `?ssl=true`) or PGSSLMODE asks for it; then the server certificate is not verified
 * (`rejectUnauthorized: false`), which is what Neon, Supabase and Render Postgres need from a
 * client without their CA bundle. The traffic is still encrypted.
 */
export function poolConfig(url, env = process.env, { max } = {}) {
  const parsed = new URL(url);
  const mode = (parsed.searchParams.get('sslmode') ?? (parsed.searchParams.get('ssl') === 'true' ? 'require' : null) ?? env.PGSSLMODE ?? '').toLowerCase();
  // pg would re-read these from the string and override `ssl`, so pass the choice explicitly.
  for (const p of ['sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) parsed.searchParams.delete(p);
  const poolMax = Number(max ?? env.PG_POOL_MAX);
  return {
    connectionString: parsed.toString(),
    ssl: SSL_ON.has(mode) ? { rejectUnauthorized: false } : false,
    max: Number.isInteger(poolMax) && poolMax > 0 ? poolMax : 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    types: pgTypes,
  };
}

/** Run every migration not yet recorded, under an advisory lock so concurrent starts take turns. */
export async function migrate(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at BIGINT NOT NULL)');
    const { rows } = await client.query('SELECT version FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.version));
    const ran = [];
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      await client.query(m.sql);
      await client.query('INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)', [m.version, m.name, Date.now()]);
      ran.push(m.version);
    }
    await client.query('COMMIT');
    return ran;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// BIGINT columns hold epoch ms. JS callers can hand over Infinity (an open range) or, in
// theory, a fractional ms; SQLite takes those as REAL, Postgres needs a whole number in range.
const BIGINT_MAX = 9223372036854775807n;
function int(v) {
  if (typeof v !== 'number') return v;
  if (Number.isNaN(v)) return null;
  if (v >= 9.2e18) return BIGINT_MAX.toString();
  if (v <= -9.2e18) return (-BIGINT_MAX - 1n).toString();
  return Number.isInteger(v) ? v : Math.round(v);
}

function toRow(table, obj) {
  const cols = TABLES[table];
  const out = {};
  for (const [field, value] of Object.entries(obj)) {
    const def = cols[field];
    if (!def) throw new Error(`Unknown ${table} field: ${field}`);
    const [col, kind] = def;
    // JSON is sent as text: pg would turn a JS array into a Postgres array literal.
    out[col] = value === undefined || value === null ? null : kind === 'j' ? JSON.stringify(value) : kind === 'b' ? Boolean(value) : kind === 'i' ? int(value) : value;
  }
  return out;
}

function fromRow(table, row) {
  if (!row) return null;
  const out = {};
  for (const [field, [col, kind]] of Object.entries(TABLES[table])) {
    const v = row[col];
    out[field] = v === null || v === undefined ? null : kind === 'b' ? v === true : kind === 'i' || kind === 'r' ? Number(v) : v; // pg has already decoded JSON
  }
  return out;
}

const readingFromRow = (r) => ({
  regionId: r.region_id, from: r.period_start, to: r.period_end, forecast: r.forecast, actual: r.actual,
  intensity: r.intensity, index: r.idx, source: r.source,
});

const READINGS_BATCH = 2000;

/**
 * Collapse writes to the same period within one call the way sequential upserts would:
 * the later write wins, except that a null forecast or actual keeps the earlier one.
 * (One INSERT … ON CONFLICT DO UPDATE may not touch the same row twice.)
 */
function mergeReadings(periods) {
  const byStart = new Map();
  for (const p of periods) {
    const value = p.actual ?? p.forecast;
    if (value === null || value === undefined) continue;
    const prev = byStart.get(p.from);
    byStart.set(p.from, {
      from: p.from,
      to: p.to,
      forecast: p.forecast ?? prev?.forecast ?? null,
      actual: p.actual ?? prev?.actual ?? null,
      intensity: value,
      index: p.index ?? null,
    });
  }
  return [...byStart.values()].sort((a, b) => a.from - b.from); // a fixed lock order across writers
}

/**
 * @param url  postgres://user:password@host:5432/db[?sslmode=require]
 * @param opts { max } pool size (default PG_POOL_MAX or 10)
 * Resolves once the schema is migrated.
 */
export async function createPostgresStore(url, { env = process.env, max, logger = console } = {}) {
  const pool = new pg.Pool(poolConfig(url, env, { max }));
  // An idle client losing its connection must not crash the process; the pool replaces it.
  pool.on('error', (err) => logger.error?.('[postgres] idle client error:', err.message));
  try {
    await migrate(pool);
  } catch (err) {
    await pool.end().catch(() => {});
    throw err;
  }

  const q = (sql, params) => pool.query(sql, params);
  const one = async (table, sql, params) => fromRow(table, (await q(sql, params)).rows[0]);
  const all = async (table, sql, params) => (await q(sql, params)).rows.map((r) => fromRow(table, r));

  async function tx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function insert(table, obj) {
    const row = toRow(table, obj);
    const cols = Object.keys(row);
    return one(table, `INSERT INTO ${SQL_TABLE[table]} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, Object.values(row));
  }
  async function update(table, id, patch) {
    const row = toRow(table, patch);
    const cols = Object.keys(row);
    if (!cols.length) return get(table, id);
    return one(table, `UPDATE ${SQL_TABLE[table]} SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1} RETURNING *`, [...Object.values(row), id]);
  }
  const get = (table, id) => one(table, `SELECT * FROM ${SQL_TABLE[table]} WHERE id = $1`, [id]);
  const remove = async (table, id) => (await q(`DELETE FROM ${SQL_TABLE[table]} WHERE id = $1`, [id])).rowCount > 0;

  let closed = false;

  return {
    engine: 'postgres',

    // ---- settings ----
    async getSetting(key) {
      const { rows } = await q('SELECT value FROM settings WHERE key = $1', [key]);
      return rows.length ? rows[0].value : null;
    },
    async setSetting(key, value) {
      await q('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
    },
    async setSettingIfAbsent(key, value) {
      await q('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, JSON.stringify(value)]);
      // A separate statement, so under READ COMMITTED it sees a row another process just committed.
      return (await q('SELECT value FROM settings WHERE key = $1', [key])).rows[0].value;
    },

    // ---- readings (history) ----
    async upsertReadings(regionId, periods, source) {
      const rows = mergeReadings(periods);
      if (!rows.length) return;
      // Batched: the demo backfill writes ~1,500 periods per region; one statement per 2,000.
      await tx(async (client) => {
        for (let i = 0; i < rows.length; i += READINGS_BATCH) {
          const batch = rows.slice(i, i + READINGS_BATCH);
          await client.query(
            `INSERT INTO readings (region_id, period_start, period_end, forecast, actual, intensity, idx, source)
             SELECT $1::int, t.s, t.e, t.f, t.a, t.i, t.x, $2::text
             FROM unnest($3::bigint[], $4::bigint[], $5::float8[], $6::float8[], $7::float8[], $8::text[]) AS t(s, e, f, a, i, x)
             ON CONFLICT (region_id, period_start) DO UPDATE SET
               forecast = COALESCE(EXCLUDED.forecast, readings.forecast), actual = COALESCE(EXCLUDED.actual, readings.actual),
               intensity = EXCLUDED.intensity, idx = EXCLUDED.idx, source = EXCLUDED.source, period_end = EXCLUDED.period_end`,
            [
              regionId,
              source,
              batch.map((r) => int(r.from)),
              batch.map((r) => int(r.to)),
              batch.map((r) => r.forecast),
              batch.map((r) => r.actual),
              batch.map((r) => r.intensity),
              batch.map((r) => r.index),
            ],
          );
        }
      });
    },
    async getReadings(regionId, from, to) {
      const { rows } = await q('SELECT * FROM readings WHERE region_id = $1 AND period_start >= $2 AND period_start < $3 ORDER BY period_start', [regionId, int(from), int(to)]);
      return rows.map(readingFromRow);
    },
    async countReadings(regionId) {
      const { rows } = regionId === undefined ? await q('SELECT COUNT(*) AS n FROM readings') : await q('SELECT COUNT(*) AS n FROM readings WHERE region_id = $1', [regionId]);
      return Number(rows[0].n);
    },
    async pruneReadings(before) {
      return (await q('DELETE FROM readings WHERE period_start < $1', [int(before)])).rowCount;
    },

    // ---- workspaces ----
    async createWorkspace(ws) {
      return insert('workspaces', { isDemo: false, ...ws });
    },
    async getWorkspace(id) {
      return get('workspaces', id);
    },
    async getWorkspaceByKeyHash(keyHash) {
      return one('workspaces', 'SELECT * FROM workspaces WHERE key_hash = $1', [keyHash]);
    },

    // ---- jobs ----
    async createJob(job) {
      return insert('jobs', { revisions: 0, history: [], ...job });
    },
    async getJob(id) {
      return get('jobs', id);
    },
    async listJobs(workspaceId) {
      return all('jobs', 'SELECT * FROM jobs WHERE workspace_id = $1 ORDER BY slot_start DESC', [workspaceId]);
    },
    async listJobsByStatus(statuses) {
      return all('jobs', 'SELECT * FROM jobs WHERE status = ANY($1::text[]) ORDER BY slot_start', [statuses]);
    },
    async updateJob(id, patch) {
      return update('jobs', id, patch);
    },
    async deleteJob(id) {
      return remove('jobs', id);
    },

    // ---- alerts and in-app notifications ----
    async createAlert(alert) {
      return insert('alerts', { enabled: true, state: {}, fireCount: 0, ...alert });
    },
    async getAlert(id) {
      return get('alerts', id);
    },
    async listAlerts(workspaceId) {
      return all('alerts', 'SELECT * FROM alerts WHERE workspace_id = $1 ORDER BY created_at DESC', [workspaceId]);
    },
    async listEnabledAlerts() {
      return all('alerts', 'SELECT * FROM alerts WHERE enabled');
    },
    async updateAlert(id, patch) {
      return update('alerts', id, patch);
    },
    async deleteAlert(id) {
      return remove('alerts', id);
    },
    async addNotification(n) {
      const { rows } = await q('INSERT INTO notifications (workspace_id, kind, title, body, url, ts) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [n.workspaceId, n.kind, n.title, n.body, n.url ?? null, int(n.ts)]);
      return { id: rows[0].id, ...n, url: n.url ?? null };
    },
    async listNotifications(workspaceId, limit = 20) {
      const { rows } = await q('SELECT * FROM notifications WHERE workspace_id = $1 ORDER BY ts DESC, id DESC LIMIT $2', [workspaceId, limit]);
      return rows.map((r) => ({ id: r.id, workspaceId: r.workspace_id, kind: r.kind, title: r.title, body: r.body, url: r.url, ts: r.ts }));
    },

    // ---- API keys (only SHA-256 hashes are stored; lookups go through the unique key_hash index) ----
    async createApiKey(key) {
      return insert('apiKeys', { useCount: 0, ...key });
    },
    async getApiKeyByHash(keyHash) {
      return one('apiKeys', 'SELECT * FROM api_keys WHERE key_hash = $1', [keyHash]);
    },
    async listApiKeys(workspaceId) {
      return all('apiKeys', 'SELECT * FROM api_keys WHERE workspace_id = $1 ORDER BY created_at DESC', [workspaceId]);
    },
    async updateApiKey(id, patch) {
      return update('apiKeys', id, patch);
    },
    async touchApiKey(id, ts) {
      // One atomic statement, so parallel requests each count.
      await q('UPDATE api_keys SET last_used_at = $1, use_count = use_count + 1 WHERE id = $2', [int(ts), id]);
    },

    // ---- webhooks and deliveries ----
    async createWebhook(hook) {
      return insert('webhooks', { enabled: true, state: {}, ...hook });
    },
    async getWebhook(id) {
      return get('webhooks', id);
    },
    async listWebhooks(workspaceId) {
      return all('webhooks', 'SELECT * FROM webhooks WHERE workspace_id = $1 ORDER BY created_at DESC', [workspaceId]);
    },
    async listEnabledWebhooks() {
      return all('webhooks', 'SELECT * FROM webhooks WHERE enabled');
    },
    async updateWebhook(id, patch) {
      return update('webhooks', id, patch);
    },
    async deleteWebhook(id) {
      return remove('webhooks', id);
    },
    async createDelivery(d) {
      return insert('deliveries', { attempts: 0, ...d });
    },
    async getDelivery(id) {
      return get('deliveries', id);
    },
    async updateDelivery(id, patch) {
      return update('deliveries', id, patch);
    },
    async listDeliveries(workspaceId, { webhookId, limit = 50 } = {}) {
      if (webhookId) return all('deliveries', 'SELECT * FROM webhook_deliveries WHERE workspace_id = $1 AND webhook_id = $2 ORDER BY created_at DESC LIMIT $3', [workspaceId, webhookId, limit]);
      return all('deliveries', 'SELECT * FROM webhook_deliveries WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2', [workspaceId, limit]);
    },
    async listDueDeliveries(now, limit = 50) {
      return all('deliveries', "SELECT * FROM webhook_deliveries WHERE status = 'retrying' AND next_attempt_at <= $1 ORDER BY next_attempt_at LIMIT $2", [int(now), limit]);
    },
    /**
     * Claim due retries in one statement: rows are locked with FOR UPDATE SKIP LOCKED and their
     * next_attempt_at pushed to `now + leaseMs`, so another process (or a parallel call) can
     * neither wait on them nor claim them. A crashed claimer's lease simply runs out.
     */
    async claimDueDeliveries(now, { leaseMs = 60_000, limit = 50 } = {}) {
      return all(
        'deliveries',
        `WITH due AS (
           SELECT id, next_attempt_at AS was FROM webhook_deliveries
           WHERE status = 'retrying' AND next_attempt_at <= $1
           ORDER BY next_attempt_at, id LIMIT $3
           FOR UPDATE SKIP LOCKED
         ), claimed AS (
           UPDATE webhook_deliveries d SET next_attempt_at = $2 FROM due WHERE d.id = due.id RETURNING d.*, due.was
         )
         SELECT * FROM claimed ORDER BY was, id`,
        [int(now), int(now + leaseMs), limit],
      );
    },

    // ---- web push subscriptions ----
    async savePushSubscription({ workspaceId, endpoint, keys, createdAt }) {
      await q(
        `INSERT INTO push_subscriptions (endpoint, workspace_id, p256dh, auth, created_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (endpoint) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
        [endpoint, workspaceId, keys.p256dh, keys.auth, int(createdAt)],
      );
      return { endpoint, workspaceId, keys: { ...keys }, createdAt };
    },
    async listPushSubscriptions(workspaceId) {
      const { rows } = await q('SELECT * FROM push_subscriptions WHERE workspace_id = $1 ORDER BY created_at', [workspaceId]);
      return rows.map((r) => ({ endpoint: r.endpoint, workspaceId: r.workspace_id, keys: { p256dh: r.p256dh, auth: r.auth }, createdAt: r.created_at }));
    },
    async deletePushSubscription(endpoint) {
      return (await q('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint])).rowCount > 0;
    },

    async close() {
      if (closed) return;
      closed = true;
      await pool.end();
    },
  };
}
