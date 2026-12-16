// Provider for the National Grid ESO Carbon Intensity API (https://carbonintensity.org.uk),
// which covers Great Britain. No key is needed. Everything goes through an injected `fetch`
// so the parsing can be tested against recorded-shape fixtures.
import { REGIONS } from '../../shared/regions.js';
import { floorToPeriod, indexFor } from '../../shared/intensity.js';

export const UK_BASE_URL = 'https://api.carbonintensity.org.uk';
const DNO_IDS = REGIONS.filter((r) => r.id !== 0).map((r) => r.id);

/** The API wants minute-precision ISO times: 2026-12-16T09:30Z */
export const apiTime = (ms) => new Date(ms).toISOString().slice(0, 16) + 'Z';

const toMs = (text) => {
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw new Error(`Bad time from upstream: ${text}`);
  return ms;
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One `{ from, to, intensity: { forecast, actual?, index } }` entry → Period. */
export function parsePeriod(entry) {
  if (!entry || typeof entry !== 'object' || !entry.intensity) throw new Error('Upstream period is missing intensity');
  const forecast = num(entry.intensity.forecast);
  const actual = num(entry.intensity.actual);
  const value = actual ?? forecast;
  return {
    from: toMs(entry.from),
    to: toMs(entry.to),
    forecast,
    actual,
    index: typeof entry.intensity.index === 'string' ? entry.intensity.index : indexFor(value),
  };
}

export const parseMix = (list) =>
  (Array.isArray(list) ? list : [])
    .filter((m) => m && typeof m.fuel === 'string' && Number.isFinite(m.perc))
    .map((m) => ({ fuel: m.fuel, perc: m.perc }));

/** GET /intensity and /intensity/{from}/fw48h and /intensity/{from}/{to}: { data: Period[] } */
export function parseIntensityList(body) {
  if (!body || !Array.isArray(body.data)) throw new Error('Unexpected intensity response');
  return body.data.map(parsePeriod).sort((a, b) => a.from - b.from);
}

/** GET /generation: { data: { from, to, generationmix } } (some deployments wrap it in an array) */
export function parseGeneration(body) {
  const data = Array.isArray(body?.data) ? body.data[0] : body?.data;
  if (!data || !Array.isArray(data.generationmix)) throw new Error('Unexpected generation response');
  return parseMix(data.generationmix);
}

/** GET /regional: { data: [{ from, to, regions: [{ regionid, shortname, intensity, generationmix }] }] }
 * Returns a Map of DNO region id → { current, mix }. Aggregates (England, Scotland, Wales, GB) are dropped. */
export function parseRegional(body) {
  const block = Array.isArray(body?.data) ? body.data[0] : null;
  if (!block || !Array.isArray(block.regions)) throw new Error('Unexpected regional response');
  const out = new Map();
  for (const r of block.regions) {
    if (!DNO_IDS.includes(r.regionid)) continue;
    out.set(r.regionid, { current: parsePeriod({ from: block.from, to: block.to, intensity: r.intensity }), mix: parseMix(r.generationmix) });
  }
  return out;
}

/** GET /regional/intensity/{from}/fw48h/regionid/{id} and /regional/regionid/{id}.
 * The docs show `data` as an object for the first and an array for the second, so accept both. */
export function parseRegionalSeries(body) {
  const block = Array.isArray(body?.data) ? body.data[0] : body?.data;
  if (!block || !Array.isArray(block.data)) throw new Error('Unexpected regional series response');
  return {
    regionId: block.regionid,
    periods: block.data.map(parsePeriod).sort((a, b) => a.from - b.from),
    mix: parseMix(block.data[0]?.generationmix),
  };
}

export function createUkCarbonProvider({
  fetch: fetchImpl = globalThis.fetch,
  baseUrl = UK_BASE_URL,
  regionalForecastTtlMs = 30 * 60 * 1000,
  timeoutMs = 15_000,
} = {}) {
  const regionalCache = new Map(); // id → { at, periods }

  async function get(path) {
    const res = await fetchImpl(baseUrl + path, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`Carbon Intensity API ${path} answered ${res.status}`);
    return res.json();
  }

  // Regional 48h forecasts change every half hour at most, so fetch each at most once per TTL
  // and one at a time, to stay polite to a free public API.
  async function regionalForecast(id, now) {
    const hit = regionalCache.get(id);
    if (hit && now - hit.at < regionalForecastTtlMs && hit.periods.at(-1)?.to > now) return hit.periods;
    try {
      const { periods } = parseRegionalSeries(await get(`/regional/intensity/${apiTime(now)}/fw48h/regionid/${id}`));
      regionalCache.set(id, { at: now, periods });
      return periods;
    } catch (err) {
      if (hit) return hit.periods; // keep serving the last good forecast
      throw err;
    }
  }

  return {
    name: 'uk',
    label: 'National Grid ESO Carbon Intensity API',
    simulated: false,

    async fetchSnapshot({ now = Date.now() } = {}) {
      const [currentList, forecastList, mix, regional] = await Promise.all([
        get('/intensity').then(parseIntensityList),
        get(`/intensity/${apiTime(floorToPeriod(now))}/fw48h`).then(parseIntensityList),
        get('/generation').then(parseGeneration),
        get('/regional').then(parseRegional),
      ]);
      const current = currentList.at(-1);
      const regions = {
        0: { id: 0, current, forecast: withCurrent(current, forecastList), mix },
      };
      for (const id of DNO_IDS) {
        const r = regional.get(id);
        if (!r) continue;
        let forecast = [];
        try {
          forecast = await regionalForecast(id, now);
        } catch {
          forecast = [];
        }
        regions[id] = { id, current: r.current, forecast: withCurrent(r.current, forecast.filter((p) => p.to > now)), mix: r.mix };
      }
      return { source: 'uk', simulated: false, fetchedAt: now, regions };
    },

    /** Past periods for one region. The API serves at most 14 days per request, so ask in chunks. */
    async history(regionId, from, to) {
      const out = [];
      const CHUNK = 13 * 24 * 60 * 60 * 1000;
      for (let start = from; start < to; start += CHUNK) {
        const end = Math.min(to, start + CHUNK);
        const range = `${apiTime(start)}/${apiTime(end)}`;
        if (regionId === 0) out.push(...parseIntensityList(await get(`/intensity/${range}`)));
        else out.push(...parseRegionalSeries(await get(`/regional/intensity/${range}/regionid/${regionId}`)).periods);
      }
      const seen = new Set();
      return out.filter((p) => p.from >= from && p.from < to && !seen.has(p.from) && seen.add(p.from)).sort((a, b) => a.from - b.from);
    },
  };
}

/** Make sure the forecast series starts with the current period, using the freshest reading. */
function withCurrent(current, list) {
  return [current, ...list.filter((p) => p.from > current.from)];
}
