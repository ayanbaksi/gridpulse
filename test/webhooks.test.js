import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createWebhookDispatcher, signPayload, validateWebhookUrl, verifySignature } from '../server/webhooks.js';
import { evaluateTrigger } from '../server/triggers.js';
import { fakeWebhookFetch, manualClock, periodsFrom, quiet } from './helpers.js';
import { ENGINES } from './engines.js';

test('signatures are HMAC-SHA256 over "<timestamp>.<body>" and verify', () => {
  const body = '{"type":"ping"}';
  const header = signPayload('whsec_test', body, 1765876200);
  const expected = createHmac('sha256', 'whsec_test').update(`1765876200.${body}`).digest('hex');
  assert.equal(header, `t=1765876200,v1=${expected}`);
  assert.equal(verifySignature('whsec_test', body, header, { nowSec: 1765876200 + 10 }), true);
});

test('verification rejects a wrong secret, a changed body and an old timestamp', () => {
  const body = '{"type":"ping"}';
  const header = signPayload('whsec_test', body, 1765876200);
  assert.equal(verifySignature('whsec_other', body, header, { nowSec: 1765876200 }), false);
  assert.equal(verifySignature('whsec_test', body + ' ', header, { nowSec: 1765876200 }), false);
  assert.equal(verifySignature('whsec_test', body, header, { nowSec: 1765876200 + 301 }), false);
  assert.equal(verifySignature('whsec_test', body, 'garbage', { nowSec: 1765876200 }), false);
});

test('webhook URLs must be http(s) and not point at private hosts', () => {
  assert.equal(validateWebhookUrl('https://hooks.example.com/carbon'), null);
  assert.match(validateWebhookUrl('ftp://example.com'), /http/);
  assert.match(validateWebhookUrl('not a url'), /full URL/);
  for (const u of ['http://localhost:3000/x', 'http://127.0.0.1/x', 'http://10.1.2.3/', 'http://192.168.1.10/', 'http://[::1]/', 'http://169.254.169.254/latest']) {
    assert.ok(validateWebhookUrl(u), `${u} should be refused`);
  }
  assert.equal(validateWebhookUrl('http://localhost:3000/x', { allowPrivate: true }), null);
  assert.match(validateWebhookUrl('https://user:pw@example.com/'), /credentials/);
});

test('intensity_below fires once on the downward crossing, not while it stays below', () => {
  const region = (v) => ({ current: { from: 0, to: 1, forecast: v, actual: null, index: 'low' }, forecast: [] });
  const rule = { type: 'intensity_below', threshold: 100 };
  let r = evaluateTrigger(rule, region(80), {}, 0);
  assert.equal(r.event, null, 'the first look only records the state');
  r = evaluateTrigger(rule, region(120), r.state, 0);
  assert.equal(r.event, null);
  r = evaluateTrigger(rule, region(90), r.state, 0);
  assert.equal(r.event.type, 'intensity_below');
  assert.equal(r.event.data.intensity, 90);
  r = evaluateTrigger(rule, region(70), r.state, 0);
  assert.equal(r.event, null);
});

test('green_window_started fires once, when the day\'s greenest window begins', () => {
  const start = Date.parse('2026-12-16T00:00:00Z');
  const forecast = periodsFrom([200, 200, 200, 50, 50, 200, 200, 200], start);
  const region = (now) => ({ current: forecast.find((p) => p.from <= now && now < p.to), forecast: forecast.filter((p) => p.to > now) });
  const rule = { type: 'green_window_started', windowHours: 1 };
  let r = evaluateTrigger(rule, region(start), {}, start);
  assert.equal(r.event, null);
  assert.equal(r.state.upcoming.from, start + 3 * 1800_000);
  const at = start + 3 * 1800_000;
  r = evaluateTrigger(rule, region(at), r.state, at);
  assert.equal(r.event.type, 'green_window_started');
  assert.equal(r.event.data.window.average, 50);
  r = evaluateTrigger(rule, region(at + 60_000), r.state, at + 60_000);
  assert.equal(r.event, null, 'once per day');
});

for (const engine of ENGINES) {
  describe(engine.name, () => {
    async function setup(engine, statuses) {
      const store = await engine.createStore();
      const clock = manualClock();
      await store.createWorkspace({ id: 'ws_1', keyHash: 'h', name: 'Home', createdAt: 1 });
      const hook = await store.createWebhook({ id: 'whk_1', workspaceId: 'ws_1', url: 'https://hooks.example.com/c', events: ['intensity_below'], regionId: 0, threshold: 100, secret: 'whsec_abc', state: {}, createdAt: 1 });
      const fetch = fakeWebhookFetch(statuses);
      const dispatcher = createWebhookDispatcher({ store, fetch, clock, retryDelaysMs: [1000, 2000], logger: quiet });
      return { store, clock, hook, fetch, dispatcher };
    }

    test('a delivery is POSTed with event, delivery id and a signature the receiver can verify', async () => {
      const { store, clock, hook, fetch, dispatcher } = await setup(engine, [200]);
      const d = await dispatcher.send(hook, 'intensity_below', { intensity: 90 });
      assert.equal(d.status, 'succeeded');
      assert.equal(d.attempts, 1);
      const [call] = fetch.calls;
      assert.equal(call.headers['x-gridpulse-event'], 'intensity_below');
      assert.equal(call.headers['x-gridpulse-delivery'], d.id);
      assert.ok(verifySignature('whsec_abc', call.body, call.headers['x-gridpulse-signature'], { nowSec: Math.floor(clock.now() / 1000) }));
      assert.equal(JSON.parse(call.body).data.intensity, 90);
      await store.close();
    });

    test('failed deliveries retry with back-off, then succeed', async () => {
      const { store, clock, hook, fetch, dispatcher } = await setup(engine, [500, 'throw', 200]);
      const d = await dispatcher.send(hook, 'intensity_below', {});
      assert.equal(d.status, 'retrying');
      assert.equal(d.nextAttemptAt, clock.now() + 1000);
      assert.deepEqual(await dispatcher.processDue(), [], 'nothing is due yet');
      clock.advance(1000);
      const [second] = await dispatcher.processDue();
      assert.equal(second.status, 'retrying');
      assert.match(second.error, /ECONNREFUSED/);
      assert.equal(second.nextAttemptAt, clock.now() + 2000);
      clock.advance(2000);
      const [third] = await dispatcher.processDue();
      assert.equal(third.status, 'succeeded');
      assert.equal(third.attempts, 3);
      assert.equal(fetch.calls.length, 3);
      assert.equal(new Set(fetch.calls.map((c) => c.headers['x-gridpulse-delivery'])).size, 1, 'retries reuse the delivery id');
      await store.close();
    });

    test('deliveries give up after the last retry and stay in the log as failed', async () => {
      const { store, clock, hook, dispatcher } = await setup(engine, [503, 503, 503]);
      await dispatcher.send(hook, 'intensity_below', {});
      clock.advance(1000);
      await dispatcher.processDue();
      clock.advance(2000);
      const [last] = await dispatcher.processDue();
      assert.equal(last.status, 'failed');
      assert.equal(last.attempts, dispatcher.maxAttempts);
      assert.equal(last.nextAttemptAt, null);
      assert.equal(last.error, 'Endpoint answered 503');
      clock.advance(10_000);
      assert.deepEqual(await dispatcher.processDue(), []);
      const [logged] = await store.listDeliveries('ws_1', {});
      assert.equal(logged.status, 'failed');
      await store.close();
    });
  });
}
