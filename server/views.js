// Shapes the cached snapshot into what the browser and the public API return.
import { REGIONS, getRegion } from '../shared/regions.js';
import { groupMix, indexFor, lowCarbonShare } from '../shared/intensity.js';
import { extremes, greenestWindows, valueOf } from './scheduler.js';

export const regionRef = (id) => {
  const r = getRegion(id);
  return { id: r.id, slug: r.slug, name: r.name };
};

const period = (p) => ({ from: p.from, to: p.to, intensity: valueOf(p), forecast: p.forecast, actual: p.actual, index: p.index ?? indexFor(valueOf(p)) });

export function sourceInfo(snapshot, status = {}) {
  return {
    source: snapshot.source,
    simulated: Boolean(snapshot.simulated),
    fallback: Boolean(snapshot.fallback),
    updatedAt: snapshot.fetchedAt,
    lastError: snapshot.fallback ? status.lastError ?? null : null,
  };
}

/** Everything the dashboard needs for one region. */
export function regionView(snapshot, regionId, { now, status, windowHours = 3 } = {}) {
  const r = snapshot?.regions?.[regionId];
  if (!r) return null;
  const forecast = r.forecast.map(period);
  return {
    region: regionRef(regionId),
    ...sourceInfo(snapshot, status),
    now,
    current: period(r.current),
    forecast,
    windows: greenestWindows(r.forecast, { hours: windowHours, count: 3, now }),
    windowHours,
    extremes: extremes(r.forecast.filter((p) => p.from < now + 24 * 3600_000)),
    mix: [...r.mix].sort((a, b) => b.perc - a.perc),
    mixGroups: groupMix(r.mix),
    lowCarbon: lowCarbonShare(r.mix),
  };
}

/** Current intensity of every region, lowest first. */
export function overview(snapshot, { now, status } = {}) {
  if (!snapshot) return null;
  const regions = REGIONS.filter((r) => snapshot.regions[r.id]).map((r) => {
    const s = snapshot.regions[r.id];
    const next24 = s.forecast.filter((p) => p.from < now + 24 * 3600_000);
    const best = greenestWindows(next24, { hours: 1, count: 1, now })[0] ?? null;
    return {
      ...regionRef(r.id),
      short: r.short,
      tile: r.tile,
      intensity: valueOf(s.current),
      index: s.current.index ?? indexFor(valueOf(s.current)),
      lowCarbon: lowCarbonShare(s.mix),
      bestHour: best,
    };
  });
  return { ...sourceInfo(snapshot, status), now, regions };
}
