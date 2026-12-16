import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { emit, once, startServer, staticProvider } from './helpers.js';
import { ENGINES } from './engines.js';

for (const engine of ENGINES) {
  describe(engine.name, () => {
    let s;
    let value = 200;
    before(async () => (s = await startServer({ engine, provider: staticProvider((t, id) => value + id) })));
    after(() => s.stop());

    test('a new socket gets hello and the overview straight away', async () => {
      const c = s.client();
      const hello = once(c, 'hello');
      const overview = once(c, 'overview');
      const [h, o] = await Promise.all([hello, overview]);
      assert.equal(h.clock.now, s.clock.now());
      assert.equal(o.regions.length, 15);
    });

    test('watching a region returns its view and later pushes changes to that room only', async () => {
      const london = s.client();
      const wales = s.client();
      const first = await emit(london, 'region:watch', 13);
      assert.equal(first.region.id, 13);
      assert.equal(first.current.intensity ?? first.current.forecast, 213);
      await emit(wales, 'region:watch', 7);
      let walesGotLondon = false;
      wales.on('state', (v) => v.region.id === 13 && (walesGotLondon = true));
      const update = once(london, 'state', (v) => v.region.id === 13);
      const overview = once(wales, 'overview', (o) => o.regions.find((r) => r.id === 7).intensity === 107);
      value = 100;
      await s.poller.tick();
      const v = await update;
      assert.equal(v.current.intensity ?? v.current.forecast, 113);
      await overview;
      assert.equal(walesGotLondon, false);
      assert.deepEqual(await emit(london, 'region:watch', 99), { error: 'invalid_region' });
    });

    test('an unchanged poll broadcasts nothing', async () => {
      const c = s.client();
      await once(c, 'overview');
      let count = 0;
      c.on('overview', () => count++);
      await s.poller.tick();
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(count, 0);
    });

    test('workspace rooms: notifications reach only the right workspace', async () => {
      const keyA = await s.workspace();
      const keyB = await s.workspace();
      const a = s.client();
      const b = s.client();
      assert.equal((await emit(a, 'workspace:join', keyA)).ok, true);
      assert.equal((await emit(b, 'workspace:join', keyB)).ok, true);
      assert.deepEqual(await emit(s.client(), 'workspace:join', 'gpw_unknown'), { error: 'unknown_workspace' });
      let bGot = false;
      b.on('notify', () => (bGot = true));
      const got = once(a, 'notify');
      const wsA = (await s.api('GET', '/api/workspace', { key: keyA })).body.id;
      await s.notifier.notify(wsA, { kind: 'test', title: 'Hello A', body: 'only for A', url: '/', push: false });
      assert.equal((await got).title, 'Hello A');
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(bGot, false);
    });

    test('a webhook test delivery tells the workspace its log changed', async () => {
      const key = await s.workspace();
      const c = s.client();
      await emit(c, 'workspace:join', key);
      const hook = await s.api('POST', '/api/webhooks', { key, body: { url: 'https://hooks.example.com/z', events: ['green_window_started'] } });
      const changed = once(c, 'deliveries:changed');
      await s.api('POST', `/api/webhooks/${hook.body.webhook.id}/test`, { key });
      assert.equal((await changed).status, 'succeeded');
    });
  });
}
