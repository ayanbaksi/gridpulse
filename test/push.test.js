import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createPushService } from '../server/push.js';
import { fakeWebPush, quiet, startServer } from './helpers.js';
import { ENGINES } from './engines.js';

const sub = (n = 1) => ({ endpoint: `https://push.example.com/send/${n}`, keys: { p256dh: 'BKey' + n, auth: 'auth' + n } });

for (const engine of ENGINES) {
  describe(engine.name, () => {
    test('push: VAPID keys are generated once and kept in the store', async () => {
      const store = await engine.createStore();
      const webPush = fakeWebPush();
      let generated = 0;
      const gen = webPush.generateVAPIDKeys;
      webPush.generateVAPIDKeys = () => (generated++, gen());
      const a = createPushService({ store, webPush, logger: quiet });
      const key = await a.init();
      const b = createPushService({ store, webPush, logger: quiet });
      assert.equal(await b.init(), key);
      assert.equal(generated, 1);
      const fromEnv = createPushService({ store, webPush, publicKey: 'BEnvKey', privateKey: 'env', logger: quiet });
      assert.equal(await fromEnv.init(), 'BEnvKey');
      await store.close();
    });

    test('push: subscribe, test send, and unsubscribe through the API', async () => {
      const s = await startServer({ engine, engine });
      try {
        const key = await s.workspace();
        assert.ok((await s.api('GET', '/api/push/key')).body.publicKey);
        assert.equal((await s.api('POST', '/api/push/subscribe', { key, body: { subscription: { endpoint: 'http://insecure/x', keys: {} } } })).status, 400);
        assert.equal((await s.api('POST', '/api/push/subscribe', { key, body: { subscription: sub(1) } })).status, 201);
        const sent = await s.api('POST', '/api/push/test', { key });
        assert.deepEqual(sent.body, { sent: 1, removed: 0, failed: 0 });
        assert.equal(s.webPush.sent[0].endpoint, sub(1).endpoint);
        assert.equal(s.webPush.sent[0].payload.title, 'GridPulse test');
        await s.api('POST', '/api/push/unsubscribe', { key, body: { endpoint: sub(1).endpoint } });
        assert.deepEqual((await s.api('POST', '/api/push/test', { key })).body, { sent: 0, removed: 0, failed: 0 });
      } finally {
        await s.stop();
      }
    });

    test('push: expired subscriptions (410) are removed, other failures are counted', async () => {
      const store = await engine.createStore();
      await store.createWorkspace({ id: 'ws_1', keyHash: 'h', name: 'Home', createdAt: 1 });
      const webPush = fakeWebPush({ failWith: (s) => (s.endpoint.endsWith('/2') ? 410 : s.endpoint.endsWith('/3') ? 500 : null) });
      const push = createPushService({ store, webPush, logger: quiet });
      await push.init();
      for (const n of [1, 2, 3]) await push.subscribe('ws_1', sub(n), 1);
      assert.deepEqual(await push.sendToWorkspace('ws_1', { title: 'x', tag: 'job job_1!' }), { sent: 1, removed: 1, failed: 1 });
      assert.deepEqual((await store.listPushSubscriptions('ws_1')).map((x) => x.endpoint).sort(), [sub(1).endpoint, sub(3).endpoint]);
      await store.close();
    });

    test('push: a job reaching its slot sends a reminder to the workspace', async () => {
      const s = await startServer({ engine, engine });
      try {
        const key = await s.workspace();
        await s.api('POST', '/api/push/subscribe', { key, body: { subscription: sub(9) } });
        const created = await s.api('POST', '/api/jobs', { key, body: { name: 'Dishwasher', hours: 1, kwh: 1.2, deadline: s.clock.now() + 12 * 3600_000 } });
        assert.equal(created.status, 201);
        s.clock.set(created.body.job.slotStart + 1000);
        await s.engine.run();
        const reminder = s.webPush.sent.find((m) => m.payload.title === 'Start Dishwasher now');
        assert.ok(reminder, 'a push reminder was sent');
        assert.equal(reminder.payload.url, '/jobs');
        const [job] = (await s.api('GET', '/api/jobs', { key })).body.jobs;
        assert.equal(job.status, 'due');
      } finally {
        await s.stop();
      }
    });
  });
}
