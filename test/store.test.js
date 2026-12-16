import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteStore } from '../server/store/sqlite.js';

test('store: readings upsert keeps the forecast when an actual arrives later', async () => {
  const s = createSqliteStore(':memory:');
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
  const s = createSqliteStore(':memory:');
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
  const s = createSqliteStore(':memory:');
  await s.createWorkspace({ id: 'ws_1', keyHash: 'h', name: 'Home', createdAt: 1 });
  await s.createWebhook({ id: 'whk_1', workspaceId: 'ws_1', url: 'https://example.com/h', events: ['intensity_below'], regionId: 0, threshold: 100, secret: 'whsec_x', state: {}, createdAt: 1 });
  const base = { webhookId: 'whk_1', workspaceId: 'ws_1', event: 'ping', payload: {}, createdAt: 1, updatedAt: 1 };
  await s.createDelivery({ ...base, id: 'd1', status: 'retrying', nextAttemptAt: 100 });
  await s.createDelivery({ ...base, id: 'd2', status: 'retrying', nextAttemptAt: 900 });
  await s.createDelivery({ ...base, id: 'd3', status: 'succeeded', nextAttemptAt: null });
  assert.deepEqual((await s.listDueDeliveries(500)).map((d) => d.id), ['d1']);
  await s.close();
});
