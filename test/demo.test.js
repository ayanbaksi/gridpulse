import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createSimulatedProvider } from '../server/providers/simulated.js';
import { createPoller } from '../server/poller.js';
import { DEMO_KEY, backfillHistory, demoWebhookFetch, seedDemo } from '../server/demo/index.js';
import { hashKey } from '../server/keys.js';
import { manualClock, quiet } from './helpers.js';
import { ENGINES } from './engines.js';

test('demo: the sample receiver answers without touching the network', async () => {
  const fetch = demoWebhookFetch(() => assert.fail('the real fetch must not be called for the demo receiver'));
  const res = await fetch('https://receiver.gridpulse.example/hooks/carbon', { method: 'POST', body: '{}' });
  assert.ok([200, 503].includes(res.status));
});

for (const engine of ENGINES) {
  describe(engine.name, () => {
    test('demo: backfills 30 days of history for every region', async () => {
      const store = await engine.createStore();
      const clock = manualClock();
      await backfillHistory({ store, provider: createSimulatedProvider(), now: clock.now(), days: 30 });
      for (const id of [0, 7, 14]) assert.ok((await store.countReadings(id)) >= 29 * 48);
      await store.close();
    });

    test('demo: seeds a workspace with jobs, alerts, a key, a webhook and its log, once', async () => {
      const store = await engine.createStore();
      const clock = manualClock();
      const provider = createSimulatedProvider();
      const poller = createPoller({ provider, clock, logger: quiet, timers: { setTimeout: () => null, clearTimeout() {} } });
      await poller.tick();
      await seedDemo({ store, provider, clock, poller });
      await seedDemo({ store, provider, clock, poller });
      const ws = await store.getWorkspaceByKeyHash(hashKey(DEMO_KEY));
      assert.equal(ws.isDemo, true);
      const jobs = await store.listJobs(ws.id);
      assert.ok(jobs.filter((j) => j.status === 'planned').length >= 3);
      assert.ok(jobs.filter((j) => j.status === 'done').length >= 10);
      assert.ok(jobs.filter((j) => j.status === 'done').every((j) => j.savedG >= 0));
      assert.equal((await store.listAlerts(ws.id)).length, 3);
      assert.equal((await store.listApiKeys(ws.id)).length, 1);
      assert.equal((await store.listWebhooks(ws.id)).length, 1, 'seeding twice does not duplicate');
      const log = await store.listDeliveries(ws.id, {});
      assert.ok(log.some((d) => d.status === 'failed') && log.some((d) => d.status === 'succeeded'));
      await store.close();
    });
  });
}
