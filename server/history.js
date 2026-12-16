// Turns stored 30-minute readings into the history page: daily averages, an hour × day
// heatmap, the hour-of-day profile, and CSV.
import { getRegion } from '../shared/regions.js';
import { londonDay, londonHour } from './scheduler.js';

const DAY = 86400_000;
const avg = (xs) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null);

/** UK days covering the last `days` days up to and including today. */
export function dayRange(now, days) {
  const today = londonDay(now);
  const list = [today];
  while (list.length < days) list.unshift(londonDay(list[0].start - DAY / 2));
  return list;
}

export function summariseHistory(readings, { now, days }) {
  const range = dayRange(now, days);
  const byDay = new Map(range.map((d) => [d.key, { ...d, values: [], hours: Array.from({ length: 24 }, () => []) }]));
  const byHour = Array.from({ length: 24 }, () => []);
  let simulated = 0;
  for (const r of readings) {
    const d = byDay.get(londonDay(r.from).key);
    if (!d) continue;
    const h = londonHour(r.from);
    d.values.push(r.intensity);
    d.hours[h].push(r.intensity);
    byHour[h].push(r.intensity);
    if (r.source === 'simulated') simulated++;
  }
  const daily = [...byDay.values()].map((d) => ({
    day: d.key,
    start: d.start,
    average: avg(d.values),
    min: d.values.length ? Math.min(...d.values) : null,
    max: d.values.length ? Math.max(...d.values) : null,
    count: d.values.length,
  }));
  const heatmap = [...byDay.values()].map((d) => ({ day: d.key, start: d.start, hours: d.hours.map(avg) }));
  const hourly = byHour.map((xs, hour) => ({ hour, average: avg(xs) }));
  const ranked = hourly.filter((h) => h.average !== null).sort((a, b) => a.average - b.average);
  const withData = daily.filter((d) => d.average !== null);
  const byAvg = [...withData].sort((a, b) => a.average - b.average);
  return {
    days,
    count: readings.length,
    simulatedShare: readings.length ? Math.round((100 * simulated) / readings.length) / 100 : 0,
    average: avg(withData.flatMap((d) => [d.average])),
    cleanestDay: byAvg[0] ?? null,
    dirtiestDay: byAvg.at(-1) ?? null,
    bestHours: ranked.slice(0, 3),
    worstHours: ranked.slice(-3).reverse(),
    daily,
    heatmap,
    hourly,
  };
}

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

export function readingsToCsv(readings, regionId) {
  const region = getRegion(regionId);
  const header = ['period_start_utc', 'period_end_utc', 'region_id', 'region', 'intensity_gco2_per_kwh', 'forecast', 'actual', 'index', 'source'];
  const lines = [header.join(',')];
  for (const r of readings) {
    lines.push(
      [new Date(r.from).toISOString(), new Date(r.to).toISOString(), regionId, region.name, r.intensity, r.forecast, r.actual, r.index, r.source].map(csvCell).join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
