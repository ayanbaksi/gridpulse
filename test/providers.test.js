import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apiTime, createUkCarbonProvider, parseGeneration, parseIntensityList, parseRegional, parseRegionalSeries } from '../server/providers/ukCarbon.js';
import { createSimulatedProvider, hash01 } from '../server/providers/simulated.js';
import { HALF_HOUR } from '../shared/intensity.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url)));
const NOW = Date.parse('2026-12-16T09:10:00Z');

/** A fetch that answers from fixtures by URL path, and records what was asked. */
function fixtureFetch(overrides = {}) {
  const asked = [];
  const fn = async (url) => {
    const path = new URL(url).pathname;
    asked.push(path);
    if (overrides[path] !== undefined) {
      const o = overrides[path];
      return typeof o === 'number' ? new Response('nope', { status: o }) : Response.json(o);
    }
    if (path === '/intensity') return Response.json(fixture('intensity'));
    if (path.startsWith('/intensity/') && path.endsWith('/fw48h')) return Response.json(fixture('intensity-fw48h'));
    if (path === '/generation') return Response.json(fixture('generation'));
    if (path === '/regional') return Response.json(fixture('regional'));
    const m = path.match(/^\/regional\/intensity\/[^/]+\/fw48h\/regionid\/(\d+)$/);
    if (m) {
      const body = fixture('regional-fw48h-13');
      body.data.regionid = Number(m[1]);
      return Response.json(body);
    }
    return new Response('not found', { status: 404 });
  };
  fn.asked = asked;
  return fn;
}

test('uk: apiTime uses the minute-precision format the API documents', () => {
  assert.equal(apiTime(Date.parse('2026-12-16T09:30:00Z')), '2026-12-16T09:30Z');
});

test('uk: parses national intensity, keeping actual and the API index', () => {
  const [p] = parseIntensityList(fixture('intensity'));
  assert.deepEqual(p, { from: Date.parse('2026-12-16T09:00Z'), to: Date.parse('2026-12-16T09:30Z'), forecast: 186, actual: 179, index: 'moderate' });
});

test('uk: parses the 48h forecast in order with null actuals for the future', () => {
  const list = parseIntensityList(fixture('intensity-fw48h'));
  assert.equal(list.length, 8);
  assert.ok(list.every((p, i) => i === 0 || p.from === list[i - 1].to));
  assert.equal(list[1].actual, null);
  assert.equal(list[4].forecast, 96);
});

test('uk: parses the generation mix', () => {
  const mix = parseGeneration(fixture('generation'));
  assert.equal(mix.length, 9);
  assert.deepEqual(mix.find((m) => m.fuel === 'wind'), { fuel: 'wind', perc: 23 });
  assert.ok(Math.abs(mix.reduce((s, m) => s + m.perc, 0) - 100) < 0.5);
});

test('uk: regional keeps the 14 DNO regions and drops England, Scotland, Wales and GB', () => {
  const map = parseRegional(fixture('regional'));
  assert.deepEqual([...map.keys()].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  assert.equal(map.get(1).current.forecast, 12);
  assert.equal(map.get(1).current.actual, null);
  assert.equal(map.get(7).current.index, 'high');
});

test('uk: regional series accepts both documented shapes (object and array data)', () => {
  const a = parseRegionalSeries(fixture('regional-fw48h-13'));
  assert.equal(a.regionId, 13);
  assert.equal(a.periods.length, 3);
  assert.equal(a.periods[2].forecast, 142);
  const b = parseRegionalSeries(fixture('regional-regionid-3'));
  assert.equal(b.regionId, 3);
  assert.equal(b.mix.find((m) => m.fuel === 'wind').perc, 61.5);
});

test('uk: malformed bodies throw instead of producing bad data', () => {
  assert.throws(() => parseIntensityList({ data: 'nope' }));
  assert.throws(() => parseGeneration({}));
  assert.throws(() => parseRegional({ data: [] }));
  assert.throws(() => parseIntensityList({ data: [{ from: 'garbage', to: 'x', intensity: { forecast: 1 } }] }));
});

test('uk: fetchSnapshot assembles national and regional data through the injected fetch', async () => {
  const fetch = fixtureFetch();
  const provider = createUkCarbonProvider({ fetch, baseUrl: 'https://example.test' });
  const snap = await provider.fetchSnapshot({ now: NOW });
  assert.equal(snap.source, 'uk');
  assert.equal(snap.simulated, false);
  assert.equal(Object.keys(snap.regions).length, 15);
  assert.equal(snap.regions[0].current.actual, 179);
  assert.equal(snap.regions[0].forecast[0].actual, 179, 'forecast starts with the freshest current reading');
  assert.equal(snap.regions[0].forecast.length, 8);
  assert.equal(snap.regions[13].current.forecast, 205);
  assert.equal(snap.regions[13].forecast.length, 3);
  assert.ok(fetch.asked.includes('/intensity/2026-12-16T09:00Z/fw48h'));
});

test('uk: regional forecasts are cached for their TTL so polls stay polite', async () => {
  const fetch = fixtureFetch();
  const provider = createUkCarbonProvider({ fetch, baseUrl: 'https://example.test', regionalForecastTtlMs: 30 * 60_000 });
  await provider.fetchSnapshot({ now: NOW });
  const first = fetch.asked.filter((p) => p.includes('/regionid/')).length;
  await provider.fetchSnapshot({ now: NOW + 5 * 60_000 });
  const second = fetch.asked.filter((p) => p.includes('/regionid/')).length;
  assert.equal(first, 14);
  assert.equal(second, 14, 'no new regional forecast requests within the TTL');
});

test('uk: an upstream error status rejects the snapshot', async () => {
  const provider = createUkCarbonProvider({ fetch: fixtureFetch({ '/generation': 500 }), baseUrl: 'https://example.test' });
  await assert.rejects(provider.fetchSnapshot({ now: NOW }), /answered 500/);
});

test('simulated: the same seed gives the same numbers; another seed differs', async () => {
  const a = await createSimulatedProvider({ seed: 7 }).fetchSnapshot({ now: NOW });
  const b = await createSimulatedProvider({ seed: 7 }).fetchSnapshot({ now: NOW });
  const c = await createSimulatedProvider({ seed: 8 }).fetchSnapshot({ now: NOW });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.regions[0].forecast.map((p) => p.forecast), c.regions[0].forecast.map((p) => p.forecast));
  assert.equal(hash01(1, 2, 3), hash01(1, 2, 3));
});

test('simulated: a full, labelled snapshot with plausible values and mixes that sum to 100', async () => {
  const snap = await createSimulatedProvider().fetchSnapshot({ now: NOW });
  assert.equal(snap.simulated, true);
  for (let id = 0; id <= 14; id++) {
    const r = snap.regions[id];
    assert.equal(r.forecast.length, 96);
    assert.ok(r.forecast.every((p) => p.forecast >= 0 && p.forecast < 600));
    assert.ok(Math.abs(r.mix.reduce((s, m) => s + m.perc, 0) - 100) < 1);
  }
  assert.ok(snap.regions[0].current.actual !== null);
  assert.equal(snap.regions[0].forecast[1].actual, null);
});

test('simulated: no solar at night, solar around midday, Scotland cleaner than South Wales', async () => {
  const p = createSimulatedProvider();
  const solar = (t) => p.truth(0, t).mix.find((m) => m.fuel === 'solar').perc;
  assert.equal(solar(Date.parse('2026-06-16T00:00:00Z')), 0);
  assert.ok(solar(Date.parse('2026-06-16T12:00:00Z')) > 3);
  const hist = (id) => p.history(id, Date.parse('2026-12-01T00:00:00Z'), Date.parse('2026-12-08T00:00:00Z'));
  const avg = (xs) => xs.reduce((s, x) => s + x.actual, 0) / xs.length;
  assert.ok(avg(await hist(1)) < avg(await hist(7)) / 3);
});

test('simulated: history backfill covers every half hour of the range', async () => {
  const from = Date.parse('2026-11-16T00:00:00Z');
  const to = from + 30 * 86400_000;
  const h = await createSimulatedProvider().history(13, from, to);
  assert.equal(h.length, 30 * 48);
  assert.ok(h.every((x, i) => i === 0 || x.from - h[i - 1].from === HALF_HOUR));
  assert.ok(h.every((x) => x.actual !== null));
});

test('simulated: forecasts are re-issued every three hours, so they shift as time passes', async () => {
  const p = createSimulatedProvider();
  const target = Date.parse('2026-12-17T12:00:00Z');
  const at = async (now) => (await p.fetchSnapshot({ now })).regions[0].forecast.find((x) => x.from === target).forecast;
  const values = new Set([await at(NOW), await at(NOW + 3 * 3600_000), await at(NOW + 6 * 3600_000), await at(NOW + 9 * 3600_000)]);
  assert.ok(values.size > 1);
});
