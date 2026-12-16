// SQLite storage on Node's built-in node:sqlite. Every method is async and returns plain
// objects, so another store (Postgres, say) can replace this file without any caller
// changing. The interface is documented in ./README.md.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS readings (
  region_id INTEGER NOT NULL,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  forecast REAL,
  actual REAL,
  intensity REAL NOT NULL,
  idx TEXT,
  source TEXT NOT NULL,
  PRIMARY KEY (region_id, period_start)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  preset TEXT,
  region_id INTEGER NOT NULL,
  duration_min INTEGER NOT NULL,
  deadline INTEGER NOT NULL,
  kwh REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned', 'due', 'done', 'cancelled')),
  slot_start INTEGER NOT NULL,
  slot_end INTEGER NOT NULL,
  slot_avg REAL NOT NULL,
  baseline_avg REAL NOT NULL,
  saved_g REAL,
  revisions INTEGER NOT NULL DEFAULT 0,
  history_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  due_at INTEGER,
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS jobs_ws ON jobs (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('intensity_below', 'green_window_started')),
  region_id INTEGER NOT NULL,
  threshold REAL,
  window_hours REAL,
  enabled INTEGER NOT NULL DEFAULT 1,
  state_json TEXT NOT NULL DEFAULT '{}',
  last_fired_at INTEGER,
  fire_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS alerts_ws ON alerts (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_ws ON notifications (workspace_id, ts);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS api_keys_ws ON api_keys (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  events_json TEXT NOT NULL,
  region_id INTEGER NOT NULL,
  threshold REAL,
  window_hours REAL,
  secret TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  state_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS webhooks_ws ON webhooks (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'retrying', 'succeeded', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  response_status INTEGER,
  error TEXT,
  duration_ms INTEGER,
  next_attempt_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS deliveries_ws ON webhook_deliveries (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS deliveries_due ON webhook_deliveries (status, next_attempt_at);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS push_ws ON push_subscriptions (workspace_id);
`;

// field → [column, kind]. kind: t text, i integer, r real, b boolean, j json
const TABLES = {
  workspaces: { id: ['id', 't'], keyHash: ['key_hash', 't'], name: ['name', 't'], isDemo: ['is_demo', 'b'], createdAt: ['created_at', 'i'] },
  jobs: {
    id: ['id', 't'], workspaceId: ['workspace_id', 't'], name: ['name', 't'], preset: ['preset', 't'], regionId: ['region_id', 'i'],
    durationMin: ['duration_min', 'i'], deadline: ['deadline', 'i'], kwh: ['kwh', 'r'], status: ['status', 't'],
    slotStart: ['slot_start', 'i'], slotEnd: ['slot_end', 'i'], slotAvg: ['slot_avg', 'r'], baselineAvg: ['baseline_avg', 'r'],
    savedG: ['saved_g', 'r'], revisions: ['revisions', 'i'], history: ['history_json', 'j'], createdAt: ['created_at', 'i'],
    updatedAt: ['updated_at', 'i'], dueAt: ['due_at', 'i'], doneAt: ['done_at', 'i'],
  },
  alerts: {
    id: ['id', 't'], workspaceId: ['workspace_id', 't'], type: ['type', 't'], regionId: ['region_id', 'i'], threshold: ['threshold', 'r'],
    windowHours: ['window_hours', 'r'], enabled: ['enabled', 'b'], state: ['state_json', 'j'], lastFiredAt: ['last_fired_at', 'i'],
    fireCount: ['fire_count', 'i'], createdAt: ['created_at', 'i'],
  },
  apiKeys: {
    id: ['id', 't'], workspaceId: ['workspace_id', 't'], name: ['name', 't'], prefix: ['prefix', 't'], keyHash: ['key_hash', 't'],
    createdAt: ['created_at', 'i'], lastUsedAt: ['last_used_at', 'i'], useCount: ['use_count', 'i'], revokedAt: ['revoked_at', 'i'],
  },
  webhooks: {
    id: ['id', 't'], workspaceId: ['workspace_id', 't'], url: ['url', 't'], events: ['events_json', 'j'], regionId: ['region_id', 'i'],
    threshold: ['threshold', 'r'], windowHours: ['window_hours', 'r'], secret: ['secret', 't'], enabled: ['enabled', 'b'],
    state: ['state_json', 'j'], createdAt: ['created_at', 'i'],
  },
  deliveries: {
    id: ['id', 't'], webhookId: ['webhook_id', 't'], workspaceId: ['workspace_id', 't'], event: ['event', 't'], payload: ['payload', 'j'],
    status: ['status', 't'], attempts: ['attempts', 'i'], responseStatus: ['response_status', 'i'], error: ['error', 't'],
    durationMs: ['duration_ms', 'i'], nextAttemptAt: ['next_attempt_at', 'i'], createdAt: ['created_at', 'i'], updatedAt: ['updated_at', 'i'],
  },
};
const SQL_TABLE = { workspaces: 'workspaces', jobs: 'jobs', alerts: 'alerts', apiKeys: 'api_keys', webhooks: 'webhooks', deliveries: 'webhook_deliveries' };

function toRow(table, obj) {
  const cols = TABLES[table];
  const out = {};
  for (const [field, value] of Object.entries(obj)) {
    const def = cols[field];
    if (!def) throw new Error(`Unknown ${table} field: ${field}`);
    const [col, kind] = def;
    out[col] = value === undefined || value === null ? null : kind === 'j' ? JSON.stringify(value) : kind === 'b' ? (value ? 1 : 0) : value;
  }
  return out;
}

function fromRow(table, row) {
  if (!row) return null;
  const out = {};
  for (const [field, [col, kind]] of Object.entries(TABLES[table])) {
    const v = row[col];
    out[field] = v === null || v === undefined ? null : kind === 'j' ? JSON.parse(v) : kind === 'b' ? v === 1 : kind === 'i' || kind === 'r' ? Number(v) : v;
  }
  return out;
}

export function createSqliteStore(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);

  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = db.prepare(sql)));
    return s;
  };

  function insert(table, obj) {
    const row = toRow(table, obj);
    const cols = Object.keys(row);
    stmt(`INSERT INTO ${SQL_TABLE[table]} (${cols.join(', ')}) VALUES (${cols.map((c) => ':' + c).join(', ')})`).run(row);
  }
  function update(table, id, patch) {
    const row = toRow(table, patch);
    const cols = Object.keys(row);
    if (cols.length) stmt(`UPDATE ${SQL_TABLE[table]} SET ${cols.map((c) => `${c} = :${c}`).join(', ')} WHERE id = :__id`).run({ ...row, __id: id });
    return get(table, id);
  }
  const get = (table, id) => fromRow(table, stmt(`SELECT * FROM ${SQL_TABLE[table]} WHERE id = ?`).get(id));
  const all = (table, sql, ...params) => stmt(sql).all(...params).map((r) => fromRow(table, r));
  const remove = (table, id) => stmt(`DELETE FROM ${SQL_TABLE[table]} WHERE id = ?`).run(id).changes > 0;

  const readingFromRow = (r) => ({
    regionId: r.region_id, from: r.period_start, to: r.period_end, forecast: r.forecast, actual: r.actual,
    intensity: r.intensity, index: r.idx, source: r.source,
  });

  return {
    // ---- settings ----
    async getSetting(key) {
      const row = stmt('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? JSON.parse(row.value) : null;
    },
    async setSetting(key, value) {
      stmt('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
    },

    // ---- readings (history) ----
    async upsertReadings(regionId, periods, source) {
      const s = stmt(`INSERT INTO readings (region_id, period_start, period_end, forecast, actual, intensity, idx, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(region_id, period_start) DO UPDATE SET
          forecast = COALESCE(excluded.forecast, forecast), actual = COALESCE(excluded.actual, actual),
          intensity = excluded.intensity, idx = excluded.idx, source = excluded.source, period_end = excluded.period_end`);
      db.exec('BEGIN');
      try {
        for (const p of periods) {
          const value = p.actual ?? p.forecast;
          if (value === null || value === undefined) continue;
          s.run(regionId, p.from, p.to, p.forecast ?? null, p.actual ?? null, value, p.index ?? null, source);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    async getReadings(regionId, from, to) {
      return stmt('SELECT * FROM readings WHERE region_id = ? AND period_start >= ? AND period_start < ? ORDER BY period_start')
        .all(regionId, from, to)
        .map(readingFromRow);
    },
    async countReadings(regionId) {
      const row = regionId === undefined ? stmt('SELECT COUNT(*) AS n FROM readings').get() : stmt('SELECT COUNT(*) AS n FROM readings WHERE region_id = ?').get(regionId);
      return Number(row.n);
    },
    async pruneReadings(before) {
      return Number(stmt('DELETE FROM readings WHERE period_start < ?').run(before).changes);
    },

    // ---- workspaces ----
    async createWorkspace(ws) {
      insert('workspaces', { isDemo: false, ...ws });
      return get('workspaces', ws.id);
    },
    async getWorkspace(id) {
      return get('workspaces', id);
    },
    async getWorkspaceByKeyHash(keyHash) {
      return fromRow('workspaces', stmt('SELECT * FROM workspaces WHERE key_hash = ?').get(keyHash));
    },

    // ---- jobs ----
    async createJob(job) {
      insert('jobs', { revisions: 0, history: [], ...job });
      return get('jobs', job.id);
    },
    async getJob(id) {
      return get('jobs', id);
    },
    async listJobs(workspaceId) {
      return all('jobs', 'SELECT * FROM jobs WHERE workspace_id = ? ORDER BY slot_start DESC', workspaceId);
    },
    async listJobsByStatus(statuses) {
      return all('jobs', `SELECT * FROM jobs WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY slot_start`, ...statuses);
    },
    async updateJob(id, patch) {
      return update('jobs', id, patch);
    },
    async deleteJob(id) {
      return remove('jobs', id);
    },

    // ---- alerts and in-app notifications ----
    async createAlert(alert) {
      insert('alerts', { enabled: true, state: {}, fireCount: 0, ...alert });
      return get('alerts', alert.id);
    },
    async getAlert(id) {
      return get('alerts', id);
    },
    async listAlerts(workspaceId) {
      return all('alerts', 'SELECT * FROM alerts WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId);
    },
    async listEnabledAlerts() {
      return all('alerts', 'SELECT * FROM alerts WHERE enabled = 1');
    },
    async updateAlert(id, patch) {
      return update('alerts', id, patch);
    },
    async deleteAlert(id) {
      return remove('alerts', id);
    },
    async addNotification(n) {
      const r = stmt('INSERT INTO notifications (workspace_id, kind, title, body, url, ts) VALUES (?, ?, ?, ?, ?, ?)').run(n.workspaceId, n.kind, n.title, n.body, n.url ?? null, n.ts);
      return { id: Number(r.lastInsertRowid), ...n, url: n.url ?? null };
    },
    async listNotifications(workspaceId, limit = 20) {
      return stmt('SELECT * FROM notifications WHERE workspace_id = ? ORDER BY ts DESC, id DESC LIMIT ?')
        .all(workspaceId, limit)
        .map((r) => ({ id: r.id, workspaceId: r.workspace_id, kind: r.kind, title: r.title, body: r.body, url: r.url, ts: r.ts }));
    },

    // ---- API keys ----
    async createApiKey(key) {
      insert('apiKeys', { useCount: 0, ...key });
      return get('apiKeys', key.id);
    },
    async getApiKeyByHash(keyHash) {
      return fromRow('apiKeys', stmt('SELECT * FROM api_keys WHERE key_hash = ?').get(keyHash));
    },
    async listApiKeys(workspaceId) {
      return all('apiKeys', 'SELECT * FROM api_keys WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId);
    },
    async updateApiKey(id, patch) {
      return update('apiKeys', id, patch);
    },
    async touchApiKey(id, ts) {
      stmt('UPDATE api_keys SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?').run(ts, id);
    },

    // ---- webhooks and deliveries ----
    async createWebhook(hook) {
      insert('webhooks', { enabled: true, state: {}, ...hook });
      return get('webhooks', hook.id);
    },
    async getWebhook(id) {
      return get('webhooks', id);
    },
    async listWebhooks(workspaceId) {
      return all('webhooks', 'SELECT * FROM webhooks WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId);
    },
    async listEnabledWebhooks() {
      return all('webhooks', 'SELECT * FROM webhooks WHERE enabled = 1');
    },
    async updateWebhook(id, patch) {
      return update('webhooks', id, patch);
    },
    async deleteWebhook(id) {
      return remove('webhooks', id);
    },
    async createDelivery(d) {
      insert('deliveries', { attempts: 0, ...d });
      return get('deliveries', d.id);
    },
    async getDelivery(id) {
      return get('deliveries', id);
    },
    async updateDelivery(id, patch) {
      return update('deliveries', id, patch);
    },
    async listDeliveries(workspaceId, { webhookId, limit = 50 } = {}) {
      if (webhookId) return all('deliveries', 'SELECT * FROM webhook_deliveries WHERE workspace_id = ? AND webhook_id = ? ORDER BY created_at DESC LIMIT ?', workspaceId, webhookId, limit);
      return all('deliveries', 'SELECT * FROM webhook_deliveries WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?', workspaceId, limit);
    },
    async listDueDeliveries(now, limit = 50) {
      return all('deliveries', "SELECT * FROM webhook_deliveries WHERE status = 'retrying' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?", now, limit);
    },

    // ---- web push subscriptions ----
    async savePushSubscription({ workspaceId, endpoint, keys, createdAt }) {
      stmt(`INSERT INTO push_subscriptions (endpoint, workspace_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET workspace_id = excluded.workspace_id, p256dh = excluded.p256dh, auth = excluded.auth`).run(endpoint, workspaceId, keys.p256dh, keys.auth, createdAt);
      return { endpoint, workspaceId, keys: { ...keys }, createdAt };
    },
    async listPushSubscriptions(workspaceId) {
      return stmt('SELECT * FROM push_subscriptions WHERE workspace_id = ? ORDER BY created_at')
        .all(workspaceId)
        .map((r) => ({ endpoint: r.endpoint, workspaceId: r.workspace_id, keys: { p256dh: r.p256dh, auth: r.auth }, createdAt: r.created_at }));
    },
    async deletePushSubscription(endpoint) {
      return stmt('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint).changes > 0;
    },

    async close() {
      db.close();
    },
  };
}
