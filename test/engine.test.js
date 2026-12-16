import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, staticProvider } from './helpers.js';
import { HALF_HOUR } from '../shared/intensity.js';
import { ENGINES } from './engines.js';

for (const engine of ENGINES) {
  describe(engine.name, () => {
    test('engine: an alert fires once when the region crosses below its threshold', async () => {
      let value = 200;
      const s = await startServer({ engine, provider: staticProvider(() => value) });
      try {
        const key = await s.workspace();
        await s.api('POST', '/api/alerts', { key, body: { type: 'intensity_below', threshold: 100, region: 0 } });
        value = 80;
        await s.poller.tick();
        value = 70;
        await s.poller.tick();
        const { alerts, notifications } = (await s.api('GET', '/api/alerts', { key })).body;
        assert.equal(alerts[0].fireCount, 1);
        assert.equal(notifications.length, 1);
        assert.match(notifications[0].title, /below 100 g/);
        assert.equal(s.webPush.sent.length, 0, 'no browser subscribed, so nothing was pushed');
      } finally {
        await s.stop();
      }
    });

    test('engine: webhooks fire on intensity_below with a signed delivery that includes the region', async () => {
      let value = 200;
      const s = await startServer({ engine, provider: staticProvider(() => value), config: { webhookAllowPrivate: false } });
      try {
        const key = await s.workspace();
        await s.api('POST', '/api/webhooks', { key, body: { url: 'https://hooks.example.com/w', events: ['intensity_below'], threshold: 150, region: 'london' } });
        value = 120;
        await s.poller.tick();
        const call = s.webhookFetch.calls.find((c) => c.headers['x-gridpulse-event'] === 'intensity_below');
        assert.ok(call);
        const body = JSON.parse(call.body);
        assert.equal(body.data.region.slug, 'london');
        assert.equal(body.data.simulated, true);
        assert.equal(body.data.threshold, 150);
      } finally {
        await s.stop();
      }
    });

    test('engine: a forecast change re-optimises a saved job and tells the workspace', async () => {
      let cheapAt = 6; // the cheap half hour, counted from the poll's period
      const provider = staticProvider((from, id, now) => (Math.floor((from - Math.floor(now / HALF_HOUR) * HALF_HOUR) / HALF_HOUR) === cheapAt ? 50 : 250));
      const s = await startServer({ engine, provider });
      try {
        const key = await s.workspace();
        const created = await s.api('POST', '/api/jobs', { key, body: { name: 'Batch', hours: 0.5, kwh: 2, deadline: s.clock.now() + 12 * 3600_000 } });
        const first = created.body.job.slotStart;
        cheapAt = 12;
        await s.poller.tick();
        const [job] = (await s.api('GET', '/api/jobs', { key })).body.jobs;
        assert.equal(job.slotStart, first + 6 * HALF_HOUR);
        assert.equal(job.revisions, 1);
        const { notifications } = (await s.api('GET', '/api/alerts', { key })).body;
        assert.match(notifications[0].title, /Batch moved to/);
      } finally {
        await s.stop();
      }
    });
  });
}
