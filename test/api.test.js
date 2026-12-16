import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startServer } from './helpers.js';
import { ENGINES } from './engines.js';

for (const engine of ENGINES) {
  describe(engine.name, () => {
    let s;
    before(async () => (s = await startServer({ engine, engine })));
    after(() => s.stop());

    test('health and config report the data source honestly', async () => {
      const health = await s.api('GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.body.ok, true);
      assert.equal(health.body.simulated, true);
      const config = await s.api('GET', '/api/config');
      assert.equal(config.body.regions.length, 15);
      assert.ok(config.body.presets.ev);
      assert.equal(config.body.demoWorkspaceKey, null);
    });

    test('state and overview: per-region view with windows; every region in the overview', async () => {
      const state = await s.api('GET', '/api/state?region=london');
      assert.equal(state.body.region.id, 13);
      assert.equal(state.body.simulated, true);
      assert.equal(state.body.forecast.length, 96);
      assert.ok(state.body.windows.length >= 1);
      assert.ok(state.body.mix.length > 0);
      const overview = await s.api('GET', '/api/overview');
      assert.equal(overview.body.regions.length, 15);
      assert.equal((await s.api('GET', '/api/state?region=atlantis')).status, 400);
    });

    test('best-window endpoint: answers, validates, and reports a too-soon deadline as 422', async () => {
      const ok = await s.api('GET', '/api/best-window?hours=2&within=24&region=13&kwh=10');
      assert.equal(ok.status, 200);
      assert.ok(ok.body.average <= ok.body.baseline.average);
      assert.ok(Math.abs(ok.body.savedG - (ok.body.baseline.average - ok.body.average) * 10) <= 1);
      assert.equal((await s.api('GET', '/api/best-window?within=24')).status, 400);
      const tooSoon = await s.api('GET', `/api/best-window?hours=4&before=${s.clock.now() + 3600_000}`);
      assert.equal(tooSoon.status, 422);
      assert.equal(tooSoon.body.error, 'deadline_too_soon');
    });

    test('workspaces: keys are only shown once and stored hashed', async () => {
      const created = await s.api('POST', '/api/workspaces', { body: { name: 'Flat 2' } });
      assert.equal(created.status, 201);
      assert.match(created.body.key, /^gpw_/);
      const stored = await s.store.getWorkspace(created.body.id);
      assert.equal(stored.keyHash, createHash('sha256').update(created.body.key).digest('hex'));
      assert.ok(!JSON.stringify(stored).includes(created.body.key));
      assert.equal((await s.api('GET', '/api/workspace', { key: created.body.key })).body.name, 'Flat 2');
      assert.equal((await s.api('GET', '/api/jobs')).status, 401);
      assert.equal((await s.api('GET', '/api/jobs', { key: 'gpw_nope' })).status, 401);
    });

    test('jobs: create, list with savings, mark done, and isolation between workspaces', async () => {
      const key = await s.workspace();
      const other = await s.workspace();
      const created = await s.api('POST', '/api/jobs', { key, body: { preset: 'washer', hours: 2, deadline: s.clock.now() + 20 * 3600_000, region: 'london' } });
      assert.equal(created.status, 201);
      const job = created.body.job;
      assert.equal(job.name, 'Washing machine');
      assert.equal(job.kwh, 1);
      assert.ok(job.slotEnd <= s.clock.now() + 20 * 3600_000);
      assert.equal((await s.api('PATCH', `/api/jobs/${job.id}`, { key: other, body: { action: 'done' } })).status, 404);
      const done = await s.api('PATCH', `/api/jobs/${job.id}`, { key, body: { action: 'done' } });
      assert.equal(done.body.job.status, 'done');
      const list = await s.api('GET', '/api/jobs', { key });
      assert.equal(list.body.savings.jobsDone, 1);
      assert.equal(list.body.savings.weekly.length, 8);
      assert.equal((await s.api('GET', '/api/jobs', { key: other })).body.jobs.length, 0);
      assert.equal((await s.api('POST', '/api/jobs', { key, body: { hours: 30 } })).status, 400);
    });

    test('alerts: create, toggle and delete; invalid types are refused', async () => {
      const key = await s.workspace();
      const a = await s.api('POST', '/api/alerts', { key, body: { type: 'intensity_below', threshold: 90, region: 1 } });
      assert.equal(a.status, 201);
      assert.equal(a.body.alert.threshold, 90);
      assert.equal((await s.api('PATCH', `/api/alerts/${a.body.alert.id}`, { key, body: { enabled: false } })).body.alert.enabled, false);
      assert.equal((await s.api('POST', '/api/alerts', { key, body: { type: 'whenever' } })).status, 400);
      assert.equal((await s.api('POST', '/api/alerts', { key, body: { type: 'intensity_below' } })).status, 400);
      assert.equal((await s.api('DELETE', `/api/alerts/${a.body.alert.id}`, { key })).status, 204);
      assert.equal((await s.api('GET', '/api/alerts', { key })).body.alerts.length, 0);
    });

    test('webhooks: secret shown once, private URLs refused, test delivery logged', async () => {
      const key = await s.workspace();
      assert.equal((await s.api('POST', '/api/webhooks', { key, body: { url: 'http://127.0.0.1:9/x', events: ['intensity_below'], threshold: 100 } })).status, 400);
      assert.equal((await s.api('POST', '/api/webhooks', { key, body: { url: 'https://hooks.example.com/a', events: ['bogus'] } })).status, 400);
      const hook = await s.api('POST', '/api/webhooks', { key, body: { url: 'https://hooks.example.com/a', events: ['intensity_below', 'green_window_started'], threshold: 120 } });
      assert.equal(hook.status, 201);
      assert.match(hook.body.secret, /^whsec_/);
      const listed = await s.api('GET', '/api/webhooks', { key });
      assert.ok(!JSON.stringify(listed.body).includes(hook.body.secret), 'the secret is never listed again');
      const ping = await s.api('POST', `/api/webhooks/${hook.body.webhook.id}/test`, { key });
      assert.equal(ping.body.delivery.status, 'succeeded');
      assert.equal(ping.body.delivery.event, 'ping');
      const log = await s.api('GET', '/api/webhooks', { key });
      assert.equal(log.body.deliveries.length, 1);
    });

    test('CSV export downloads stored readings with a file name', async () => {
      const res = await fetch(`${s.base}/api/history.csv?region=london&days=1`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /text\/csv/);
      assert.match(res.headers.get('content-disposition'), /gridpulse-london-1d\.csv/);
      const lines = (await res.text()).trim().split('\r\n');
      assert.equal(lines[0].split(',')[0], 'period_start_utc');
      assert.ok(lines.length >= 2);
      assert.match(lines[1], /,13,London,/);
    });

    test('history endpoint summarises what the store holds', async () => {
      const res = await s.api('GET', '/api/history?region=0&days=7');
      assert.equal(res.body.daily.length, 7);
      assert.ok(res.body.count >= 1);
    });

    test('unknown API routes and bad JSON get JSON errors', async () => {
      assert.equal((await s.api('GET', '/api/nope')).status, 404);
      const bad = await s.api('POST', '/api/workspaces', { body: '{"name":' });
      assert.equal(bad.status, 400);
      assert.equal(bad.body.error, 'invalid_json');
    });
  });
}
