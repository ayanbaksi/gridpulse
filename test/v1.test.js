import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startServer } from './helpers.js';
import { ENGINES } from './engines.js';

for (const engine of ENGINES) {
  describe(engine.name, () => {
    let s;
    let wsKey;
    before(async () => {
      s = await startServer({ engine, limits: { api: { windowMs: 60_000, max: 5 } } });
      wsKey = await s.workspace();
    });
    after(() => s.stop());

    const newKey = async (name = 'CI') => (await s.api('POST', '/api/keys', { key: wsKey, body: { name } })).body;

    test('API keys are returned once and only their hash is stored', async () => {
      const { key, secret } = await newKey();
      assert.match(secret, /^gp_live_/);
      assert.equal(key.prefix, secret.slice(0, 12));
      const stored = await s.store.getApiKeyByHash(createHash('sha256').update(secret).digest('hex'));
      assert.equal(stored.id, key.id);
      const listed = await s.api('GET', '/api/keys', { key: wsKey });
      assert.ok(!JSON.stringify(listed.body).includes(secret));
    });

    test('v1 needs a valid key, by bearer or X-API-Key, and refuses revoked keys', async () => {
      assert.equal((await s.api('GET', '/api/v1/now')).status, 401);
      assert.equal((await s.api('GET', '/api/v1/now', { apiKey: 'gp_live_wrong' })).status, 401);
      const { key, secret } = await newKey();
      assert.equal((await s.api('GET', '/api/v1/now', { headers: { 'x-api-key': secret } })).status, 200);
      await s.api('DELETE', `/api/keys/${key.id}`, { key: wsKey });
      const revoked = await s.api('GET', '/api/v1/now', { apiKey: secret });
      assert.equal(revoked.status, 401);
      assert.equal(revoked.body.error, 'invalid_key');
    });

    test('v1 /now, /forecast and /best-window answer with data and honest meta', async () => {
      const { secret } = await newKey();
      const now = await s.api('GET', '/api/v1/now?region=london', { apiKey: secret });
      assert.equal(now.body.data.region.slug, 'london');
      assert.equal(typeof now.body.data.period.intensity, 'number');
      assert.equal(now.body.meta.simulated, true);
      assert.match(now.body.meta.attribution, /Simulated/);
      const forecast = await s.api('GET', '/api/v1/forecast', { apiKey: secret });
      assert.equal(forecast.body.data.periods.length, 96);
      assert.equal(forecast.body.data.greenestWindows.length, 3);
      const best = await s.api('GET', '/api/v1/best-window?hours=3&within=12&kwh=28&region=north-scotland', { apiKey: secret });
      assert.equal(best.status, 200);
      assert.ok(best.body.data.window.average <= best.body.data.startNow.average);
      assert.ok(best.body.data.waitMinutes >= 0);
      const key = (await s.store.listApiKeys((await s.api('GET', '/api/workspace', { key: wsKey })).body.id)).find((k) => k.useCount > 0);
      assert.ok(key.lastUsedAt, 'use is recorded on the key');
    });

    test('v1 rate limits per key with headers and a Retry-After', async () => {
      const { secret } = await newKey('busy');
      const statuses = [];
      let last;
      for (let i = 0; i < 6; i++) {
        last = await s.api('GET', '/api/v1/regions', { apiKey: secret });
        statuses.push(last.status);
      }
      assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
      assert.equal(last.headers.get('x-ratelimit-limit'), '5');
      assert.equal(last.headers.get('x-ratelimit-remaining'), '0');
      assert.ok(Number(last.headers.get('retry-after')) >= 1);
      const { secret: other } = await newKey('quiet');
      assert.equal((await s.api('GET', '/api/v1/regions', { apiKey: other })).status, 200, 'limits are per key');
    });

    test('OpenAPI 3 document is public and describes every v1 path', async () => {
      const doc = await s.api('GET', '/api/v1/openapi.json');
      assert.equal(doc.status, 200);
      assert.match(doc.body.openapi, /^3\./);
      for (const p of ['/api/v1/now', '/api/v1/forecast', '/api/v1/best-window', '/api/v1/regions']) assert.ok(doc.body.paths[p], p);
      assert.ok(doc.body.components.securitySchemes);
    });
  });
}
