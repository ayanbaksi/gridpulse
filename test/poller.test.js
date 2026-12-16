import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createPoller, fingerprint } from '../server/poller.js';
import { manualClock, quiet, staticProvider } from './helpers.js';
import { ENGINES } from './engines.js';

const noTimers = { setTimeout: () => null, clearTimeout: () => {} };

test('unchanged polls are not re-broadcast; changed ones are', async () => {
  let value = 200;
  const provider = staticProvider(() => value);
  const clock = manualClock();
  const seen = [];
  const poller = createPoller({ provider, clock, logger: quiet, timers: noTimers, onSnapshot: (s) => seen.push(s) });
  assert.deepEqual(await poller.tick(), { changed: true });
  assert.deepEqual(await poller.tick(), { changed: false });
  value = 150;
  assert.deepEqual(await poller.tick(), { changed: true });
  assert.equal(seen.length, 2);
  assert.equal(provider.calls.n, 3);
});

test('fingerprints ignore fetch time but not values', async () => {
  const p = staticProvider(() => 100);
  const a = await p.fetchSnapshot({ now: 1_000_000_000_000 });
  const b = { ...a, fetchedAt: a.fetchedAt + 5 };
  assert.equal(fingerprint(a), fingerprint(b));
  b.regions = { ...a.regions, 0: { ...a.regions[0], current: { ...a.regions[0].current, forecast: 101 } } };
  assert.notEqual(fingerprint(a), fingerprint(b));
});

test('upstream failures back off exponentially and never hammer the API', async () => {
  const provider = staticProvider();
  provider.setFail(true);
  const clock = manualClock();
  const poller = createPoller({ provider, clock, intervalMs: 60_000, maxBackoffMs: 300_000, logger: quiet, timers: noTimers });
  await poller.tick(); // fail #1 → wait 60 s
  assert.equal(poller.status().failures, 1);
  clock.advance(30_000);
  await poller.tick();
  assert.equal(provider.calls.n, 1, 'no upstream call during the back-off');
  clock.advance(30_000);
  await poller.tick(); // fail #2 → wait 120 s
  assert.equal(provider.calls.n, 2);
  assert.equal(poller.backoffMs(), 120_000);
  clock.advance(120_000);
  await poller.tick(); // fail #3 → 240 s
  clock.advance(240_000);
  await poller.tick(); // fail #4 → capped at 300 s
  assert.equal(poller.backoffMs(), 300_000);
  provider.setFail(false);
  clock.advance(300_000);
  await poller.tick();
  assert.equal(poller.status().failures, 0);
  assert.equal(poller.status().lastError, null);
});

test('when upstream fails, the fallback serves clearly labelled simulated data until it recovers', async () => {
  const provider = staticProvider(() => 250, { name: 'uk', simulated: false });
  const fallback = staticProvider(() => 99, { name: 'simulated', simulated: true });
  provider.setFail(true);
  const clock = manualClock();
  const poller = createPoller({ provider, fallback, clock, intervalMs: 60_000, logger: quiet, timers: noTimers });
  await poller.tick();
  assert.equal(poller.latest().fallback, true);
  assert.equal(poller.latest().simulated, true);
  assert.equal(poller.status().fallback, true);
  provider.setFail(false);
  clock.advance(60_000);
  await poller.tick();
  assert.equal(poller.latest().source, 'uk');
  assert.equal(poller.latest().fallback, undefined);
  assert.equal(poller.status().fallback, false);
});

test('concurrent ticks share one upstream request', async () => {
  const provider = staticProvider();
  const poller = createPoller({ provider, clock: manualClock(), logger: quiet, timers: noTimers });
  await Promise.all([poller.tick(), poller.tick(), poller.tick()]);
  assert.equal(provider.calls.n, 1);
});

for (const engine of ENGINES) {
  describe(engine.name, () => {
    test('each poll stores the current reading for every region', async () => {
      const store = await engine.createStore();
      const clock = manualClock();
      const poller = createPoller({ provider: staticProvider((t, id) => 100 + id), store, clock, logger: quiet, timers: noTimers });
      await poller.tick();
      assert.equal(await store.countReadings(0), 1);
      const [r] = await store.getReadings(14, 0, Infinity);
      assert.equal(r.intensity, 114);
      await store.close();
    });
  });
}
