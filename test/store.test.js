import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINES } from './engines.js';
import { createSqliteStore } from '../server/store/sqlite.js';
import { poolConfig } from '../server/store/postgres.js';
import { storageEngine } from '../server/store/index.js';
import { readConfig } from '../server/config.js';

test('storage: DATABASE_URL picks PostgreSQL, otherwise SQLite at DATABASE_FILE', () => {
  assert.equal(storageEngine(readConfig({})), 'sqlite');
  assert.equal(readConfig({}).databaseFile, 'data/gridpulse.db');
  const pgConfig = readConfig({ DATABASE_URL: 'postgres://u:p@db.example.com:5432/gp' });
  assert.equal(storageEngine(pgConfig), 'postgres');
  assert.equal(pgConfig.databaseUrl, 'postgres://u:p@db.example.com:5432/gp');
});

test('storage: SSL only when the URL or PGSSLMODE asks, without certificate checks', () => {
  const plain = poolConfig('postgres://u:p@localhost:5432/gp', {});
  assert.equal(plain.ssl, false);
  const required = poolConfig('postgres://u:p@ep-x.neon.tech/gp?sslmode=require&application_name=gridpulse', {});
  assert.deepEqual(required.ssl, { rejectUnauthorized: false });
  assert.doesNotMatch(required.connectionString, /sslmode/, 'pg must not re-read sslmode and override the ssl option');
  assert.match(required.connectionString, /application_name=gridpulse/);
  assert.deepEqual(poolConfig('postgres://u:p@h/gp?ssl=true', {}).ssl, { rejectUnauthorized: false });
  assert.deepEqual(poolConfig('postgres://u:p@h/gp', { PGSSLMODE: 'require' }).ssl, { rejectUnauthorized: false });
  assert.equal(poolConfig('postgres://u:p@h/gp?sslmode=disable', { PGSSLMODE: 'require' }).ssl, false, 'the URL wins over the environment');
  assert.equal(poolConfig('postgres://u:p@h/gp', { PG_POOL_MAX: '3' }).max, 3);
  assert.equal(poolConfig('postgres://u:p@h/gp', {}).max, 10);
});

test('storage: both stores expose the same methods', async () => {
  const sqlite = createSqliteStore(':memory:');
  const methods = (o) => Object.keys(o).filter((k) => typeof o[k] === 'function').sort();
  for (const engine of ENGINES.slice(1)) {
    const other = await engine.createStore();
    assert.deepEqual(methods(other), methods(sqlite));
    await other.close();
  }
  assert.ok(methods(sqlite).includes('claimDueDeliveries'));
  await sqlite.close();
});

for (const engine of ENGINES) {
  describe(engine.name, () => {
    test('store: readings upsert keeps the forecast when an actual arrives later', async () => {
      const s = await engine.createStore();
      const p = { from: 1000, to: 2000, forecast: 120, actual: null, index: 'low' };
      await s.upsertReadings(0, [p], 'uk');
      await s.upsertReadings(0, [{ ...p, forecast: null, actual: 118 }], 'uk');
      const [r] = await s.getReadings(0, 0, 5000);
      assert.equal(r.forecast, 120);
      assert.equal(r.actual, 118);
      assert.equal(r.intensity, 118, 'intensity prefers the actual');
      assert.equal(await s.countReadings(0), 1);
      await s.pruneReadings(1500);
      assert.equal(await s.countReadings(0), 0);
      await s.close();
    });

    test('store: returns plain objects with JSON and boolean fields decoded', async () => {
      const s = await engine.createStore();
      await s.createWorkspace({ id: 'ws_1', keyHash: 'h', name: 'Home', createdAt: 1 });
      const hook = await s.createWebhook({ id: 'whk_1', workspaceId: 'ws_1', url: 'https://example.com/h', events: ['intensity_below'], regionId: 0, threshold: 100, windowHours: null, secret: 'whsec_x', state: { a: 1 }, createdAt: 1 });
      assert.deepEqual(hook.events, ['intensity_below']);
      assert.equal(hook.enabled, true);
      assert.deepEqual(hook.state, { a: 1 });
      assert.equal(Object.getPrototypeOf(hook), Object.prototype);
      const updated = await s.updateWebhook('whk_1', { enabled: false });
      assert.equal(updated.enabled, false);
      await assert.rejects(s.updateWebhook('whk_1', { nope: 1 }), /nope/);
      await s.close();
    });

    test('store: due deliveries are those retrying whose time has come', async () => {
      const s = await engine.createStore();
      await s.createWorkspace({ id: 'ws_1', keyHash: 'h', name: 'Home', createdAt: 1 });
      await s.createWebhook({ id: 'whk_1', workspaceId: 'ws_1', url: 'https://example.com/h', events: ['intensity_below'], regionId: 0, threshold: 100, secret: 'whsec_x', state: {}, createdAt: 1 });
      const base = { webhookId: 'whk_1', workspaceId: 'ws_1', event: 'ping', payload: {}, createdAt: 1, updatedAt: 1 };
      await s.createDelivery({ ...base, id: 'd1', status: 'retrying', nextAttemptAt: 100 });
      await s.createDelivery({ ...base, id: 'd2', status: 'retrying', nextAttemptAt: 900 });
      await s.createDelivery({ ...base, id: 'd3', status: 'succeeded', nextAttemptAt: null });
      assert.deepEqual((await s.listDueDeliveries(500)).map((d) => d.id), ['d1']);
      await s.close();
    });

    test('store: claiming due deliveries leases them, so a second claim gets nothing until the lease ends', async () => {
      const s = await engine.createStore();
      await s.createWorkspace({ id: 'ws_1', keyHash: 'h', name: 'Home', createdAt: 1 });
      await s.createWebhook({ id: 'whk_1', workspaceId: 'ws_1', url: 'https://example.com/h', events: ['intensity_below'], regionId: 0, secret: 'whsec_x', state: {}, createdAt: 1 });
      const base = { webhookId: 'whk_1', workspaceId: 'ws_1', event: 'ping', payload: { b: 1, a: [2] }, createdAt: 1, updatedAt: 1, status: 'retrying' };
      await s.createDelivery({ ...base, id: 'd2', nextAttemptAt: 300 });
      await s.createDelivery({ ...base, id: 'd1', nextAttemptAt: 100 });
      await s.createDelivery({ ...base, id: 'd3', nextAttemptAt: 900 });
      const claimed = await s.claimDueDeliveries(500, { leaseMs: 1000 });
      assert.deepEqual(claimed.map((d) => d.id), ['d1', 'd2'], 'oldest due first');
      assert.equal(claimed[0].nextAttemptAt, 1500);
      assert.equal(JSON.stringify(claimed[0].payload), '{"b":1,"a":[2]}', 'the payload comes back byte for byte');
      assert.deepEqual(await s.claimDueDeliveries(500, { leaseMs: 1000 }), []);
      assert.deepEqual((await s.claimDueDeliveries(1500, { leaseMs: 1000 })).map((d) => d.id), ['d3', 'd1', 'd2'], 'an expired lease makes them due again');
      await s.close();
    });

    test('store: types come back as the app expects (numbers, booleans, decoded JSON)', async () => {
      const s = await engine.createStore();
      const t = Date.parse('2026-12-16T09:10:00Z');
      const ws = await s.createWorkspace({ id: 'ws_1', keyHash: 'a'.repeat(64), name: 'Home', isDemo: true, createdAt: t });
      assert.deepEqual(ws, { id: 'ws_1', keyHash: 'a'.repeat(64), name: 'Home', isDemo: true, createdAt: t });
      const job = await s.createJob({
        id: 'job_1', workspaceId: 'ws_1', name: 'EV', preset: 'ev', regionId: 13, durationMin: 240, deadline: t + 9e6, kwh: 7.5, status: 'planned',
        slotStart: t + 3600_000, slotEnd: t + 5 * 3600_000, slotAvg: 81.4, baselineAvg: 140.2, createdAt: t, updatedAt: t,
      });
      assert.equal(typeof job.deadline, 'number');
      assert.equal(job.slotAvg, 81.4);
      assert.deepEqual(job.history, []);
      assert.equal(job.savedG, null);
      const moved = await s.updateJob('job_1', { history: [{ at: t, from: 1, to: 2, before: 90.5, after: 80 }], revisions: 1 });
      assert.deepEqual(moved.history, [{ at: t, from: 1, to: 2, before: 90.5, after: 80 }]);
      assert.deepEqual((await s.listJobsByStatus(['planned', 'due'])).map((j) => j.id), ['job_1']);
      const n1 = await s.addNotification({ workspaceId: 'ws_1', kind: 'alert', title: 'a', body: 'b', ts: t });
      const n2 = await s.addNotification({ workspaceId: 'ws_1', kind: 'alert', title: 'c', body: 'd', url: '/x', ts: t });
      assert.equal(typeof n1.id, 'number');
      assert.equal(n1.url, null);
      assert.deepEqual((await s.listNotifications('ws_1')).map((n) => n.id), [n2.id, n1.id], 'newest first, ties by id');
      await s.setSetting('vapid', { publicKey: 'p', privateKey: 'q' });
      assert.deepEqual(await s.getSetting('vapid'), { publicKey: 'p', privateKey: 'q' });
      assert.equal(await s.getSetting('missing'), null);
      assert.deepEqual(await s.setSettingIfAbsent('vapid', { publicKey: 'other' }), { publicKey: 'p', privateKey: 'q' }, 'first writer wins');
      assert.equal(await s.setSettingIfAbsent('fresh', 'x'), 'x');
      await s.close();
    });

    test('store: API keys are found by hash and counted on every use', async () => {
      const s = await engine.createStore();
      await s.createWorkspace({ id: 'ws_1', keyHash: 'h', name: 'Home', createdAt: 1 });
      const hash = 'f'.repeat(64);
      await s.createApiKey({ id: 'key_1', workspaceId: 'ws_1', name: 'CI', prefix: 'gp_live_abcd', keyHash: hash, createdAt: 5 });
      await assert.rejects(s.createApiKey({ id: 'key_2', workspaceId: 'ws_1', name: 'dup', prefix: 'gp_live_abcd', keyHash: hash, createdAt: 6 }), 'a hash is unique');
      await s.touchApiKey('key_1', 10);
      await s.touchApiKey('key_1', 20);
      const key = await s.getApiKeyByHash(hash);
      assert.equal(key.useCount, 2);
      assert.equal(key.lastUsedAt, 20);
      assert.equal(key.revokedAt, null);
      assert.equal(await s.getApiKeyByHash('0'.repeat(64)), null);
      await s.close();
    });

    test('store: one upsert call may carry the same period twice, and open ranges work', async () => {
      const s = await engine.createStore();
      await s.upsertReadings(3, [
        { from: 0, to: 1800_000, forecast: 100, actual: null, index: 'low' },
        { from: 1800_000, to: 3600_000, forecast: null, actual: null },
        { from: 0, to: 1800_000, forecast: null, actual: 90, index: 'low' },
      ], 'uk');
      assert.deepEqual(await s.getReadings(3, 0, Infinity), [{ regionId: 3, from: 0, to: 1800_000, forecast: 100, actual: 90, intensity: 90, index: 'low', source: 'uk' }]);
      assert.equal(await s.countReadings(), 1);
      assert.equal(await s.pruneReadings(Infinity), 1);
      await s.close();
    });
  });
}
