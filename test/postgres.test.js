// PostgreSQL-only tests: concurrency between parallel callers and separate pools (standing in
// for separate server processes), migrations, and parity with SQLite. They run only when
// PG_TEST_URL is set; every test uses its own throwaway gridpulse_test_* database.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, PG_TEST_URL } from './engines.js';
import { createPostgresStore, MIGRATIONS } from '../server/store/postgres.js';
import { createSqliteStore } from '../server/store/sqlite.js';
import { createWebhookDispatcher } from '../server/webhooks.js';
import { createSimulatedProvider } from '../server/providers/simulated.js';
import { backfillHistory } from '../server/demo/index.js';
import { dayRange, readingsToCsv, summariseHistory } from '../server/history.js';
import { fakeWebhookFetch, manualClock, quiet } from './helpers.js';

const N = 20;

/** A database with `count` independent pools on it (each like its own server process). */
async function withStores(count, fn) {
  const db = await createTestDatabase();
  const stores = [];
  try {
    for (let i = 0; i < count; i++) stores.push(await createPostgresStore(db.url, { max: 5, logger: quiet }));
    await fn(stores, db);
  } finally {
    for (const s of stores) await s.close();
    await db.drop();
  }
}

async function seedWebhook(store) {
  await store.createWorkspace({ id: 'ws_1', keyHash: 'h', name: 'Home', createdAt: 1 });
  return store.createWebhook({ id: 'whk_1', workspaceId: 'ws_1', url: 'https://hooks.example.com/c', events: ['intensity_below'], regionId: 0, threshold: 100, secret: 'whsec_abc', state: {}, createdAt: 1 });
}

describe('postgres', { skip: !PG_TEST_URL && 'PG_TEST_URL is not set' }, () => {
  test(`concurrency: ${N} parallel claims across two processes take each due delivery exactly once`, async () => {
    await withStores(2, async ([a, b]) => {
      await seedWebhook(a);
      for (let i = 0; i < N; i++) {
        await a.createDelivery({ id: `d${String(i).padStart(2, '0')}`, webhookId: 'whk_1', workspaceId: 'ws_1', event: 'ping', payload: {}, status: 'retrying', nextAttemptAt: 100 + i, createdAt: 1, updatedAt: 1 });
      }
      const results = await Promise.all(Array.from({ length: N }, (_, i) => (i % 2 ? a : b).claimDueDeliveries(1000, { leaseMs: 60_000, limit: 3 })));
      const ids = results.flat().map((d) => d.id);
      assert.equal(ids.length, N, 'every due delivery was claimed');
      assert.equal(new Set(ids).size, N, 'and none twice');
    });
  });

  test(`concurrency: two dispatchers retrying ${N} due deliveries send each one once`, async () => {
    await withStores(2, async ([a, b]) => {
      const hook = await seedWebhook(a);
      for (let i = 0; i < N; i++) {
        await a.createDelivery({ id: `dlv_${i}`, webhookId: 'whk_1', workspaceId: 'ws_1', event: 'intensity_below', payload: { id: `evt_${i}` }, status: 'retrying', attempts: 1, nextAttemptAt: 500, createdAt: 1, updatedAt: 1 });
      }
      const clock = manualClock(1000);
      const fetch = fakeWebhookFetch();
      const slowFetch = async (url, init) => (await new Promise((r) => setTimeout(r, 5)), fetch(url, init));
      const dispatchers = [a, b].map((store) => createWebhookDispatcher({ store, fetch: slowFetch, clock, retryDelaysMs: [1000, 2000], logger: quiet }));
      await Promise.all(Array.from({ length: 6 }, (_, i) => dispatchers[i % 2].processDue()));
      const sent = fetch.calls.map((c) => c.headers['x-gridpulse-delivery']);
      assert.equal(sent.length, N);
      assert.equal(new Set(sent).size, N, 'no delivery went out twice');
      const log = await b.listDeliveries(hook.workspaceId, { limit: 100 });
      assert.ok(log.every((d) => d.status === 'succeeded' && d.attempts === 2));
    });
  });

  test(`concurrency: ${N} parallel API-key uses, notifications and VAPID inits don't collide`, async () => {
    await withStores(2, async ([a, b]) => {
      await seedWebhook(a);
      await a.createApiKey({ id: 'key_1', workspaceId: 'ws_1', name: 'CI', prefix: 'gp_live_abcd', keyHash: 'f'.repeat(64), createdAt: 1 });
      await Promise.all(Array.from({ length: N }, (_, i) => (i % 2 ? a : b).touchApiKey('key_1', 100 + i)));
      assert.equal((await a.getApiKeyByHash('f'.repeat(64))).useCount, N);

      const notes = await Promise.all(Array.from({ length: N }, (_, i) => (i % 2 ? a : b).addNotification({ workspaceId: 'ws_1', kind: 'alert', title: `n${i}`, body: '', ts: 5 })));
      assert.equal(new Set(notes.map((n) => n.id)).size, N, 'every notification got its own id');

      const keys = await Promise.all(Array.from({ length: N }, (_, i) => (i % 2 ? a : b).setSettingIfAbsent('vapid', { publicKey: `pk${i}` })));
      assert.equal(new Set(keys.map((k) => k.publicKey)).size, 1, 'one set of VAPID keys wins everywhere');
      assert.deepEqual(await b.getSetting('vapid'), keys[0]);
    });
  });

  test(`concurrency: ${N} overlapping history upserts from two processes merge cleanly`, async () => {
    await withStores(2, async ([a, b]) => {
      const HALF = 1800_000;
      const periods = (k) => Array.from({ length: 96 }, (_, i) => ({ from: i * HALF, to: (i + 1) * HALF, forecast: 100 + i, actual: k % 2 ? 90 + i : null, index: 'low' }));
      await Promise.all(Array.from({ length: N }, (_, k) => (k % 2 ? a : b).upsertReadings(13, k % 3 ? periods(k) : periods(k).reverse(), 'uk')));
      assert.equal(await a.countReadings(13), 96);
      const rows = await b.getReadings(13, 0, Infinity);
      assert.ok(rows.every((r, i) => r.forecast === 100 + i && r.actual === 90 + i && [r.actual, r.forecast].includes(r.intensity)), 'nulls never wiped a stored forecast or actual');
    });
  });

  test('migrations: a second start applies nothing and keeps the data; parallel first starts agree', async () => {
    await withStores(0, async (_, db) => {
      const first = await createPostgresStore(db.url, { logger: quiet });
      await first.setSetting('kept', 42);
      await first.close();
      const second = await createPostgresStore(db.url, { logger: quiet });
      assert.equal(await second.getSetting('kept'), 42);
      await second.close();

      const pg = (await import('pg')).default;
      const client = new pg.Client({ connectionString: db.url });
      await client.connect();
      try {
        const { rows } = await client.query('SELECT version, name FROM schema_migrations ORDER BY version');
        assert.deepEqual(rows, MIGRATIONS.map(({ version, name }) => ({ version, name })));
      } finally {
        await client.end();
      }
    });
    await withStores(0, async (_, db) => {
      const stores = await Promise.all(Array.from({ length: 5 }, () => createPostgresStore(db.url, { max: 2, logger: quiet })));
      assert.equal(await stores[0].countReadings(), 0);
      for (const s of stores) await s.close();
    });
  });

  test('parity: 30 days of backfilled history give the same readings, heatmap and CSV as SQLite', async () => {
    const now = Date.parse('2026-12-16T09:10:00Z');
    const provider = createSimulatedProvider();
    await withStores(1, async ([pgStore]) => {
      const sqlite = createSqliteStore(':memory:');
      try {
        await backfillHistory({ store: sqlite, provider, now, days: 30 });
        await backfillHistory({ store: pgStore, provider, now, days: 30 });
        for (const regionId of [0, 13]) {
          const days = dayRange(now, 30);
          const [x, y] = await Promise.all([sqlite, pgStore].map((s) => s.getReadings(regionId, days[0].start, days.at(-1).end)));
          assert.ok(x.length >= 29 * 48);
          assert.deepEqual(y, x);
          assert.deepEqual(summariseHistory(y, { now, days: 30 }), summariseHistory(x, { now, days: 30 }));
          assert.equal(readingsToCsv(y, regionId), readingsToCsv(x, regionId));
        }
        assert.equal(await pgStore.countReadings(), await sqlite.countReadings());
      } finally {
        await sqlite.close();
      }
    });
  });
});
