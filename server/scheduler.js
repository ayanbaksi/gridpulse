// The scheduling maths: the best contiguous window before a deadline, the greenest windows
// in a forecast, and the start of the UK day. Pure functions, no I/O.
import { HALF_HOUR, indexFor } from '../shared/intensity.js';

export const MAX_HOURS = 24;
const EPS = 1e-9;

export const valueOf = (p) => p.actual ?? p.forecast;
const round1 = (v) => Math.round(v * 10) / 10;

export class ScheduleError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Number of 30-minute periods a job of `hours` occupies (rounded up to the next half hour). */
export const slotsFor = (hours) => Math.max(1, Math.ceil(hours * 2 - EPS));

/**
 * Find the contiguous window of `hours` with the lowest average intensity that starts no
 * earlier than `now` and ends no later than `before`.
 *
 * Windows are aligned to the grid's 30-minute periods. The period that contains `now`
 * counts as "start now" and starts at `now` itself. Ties go to the earliest window, so a
 * job never waits longer than it has to for the same carbon.
 *
 * Returns the window, the "start now" baseline, and the saving for `kwh` of energy:
 * (baseline average − window average) × kWh, in grams of CO2.
 */
export function findBestWindow(periods, { hours, before, now, kwh = 0 }) {
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) throw new ScheduleError('invalid_hours', `Duration must be between 0.5 and ${MAX_HOURS} hours`);
  if (!Number.isFinite(before) || before <= now) throw new ScheduleError('deadline_in_past', 'The deadline has to be in the future');
  const series = periods.filter((p) => p.to > now && Number.isFinite(valueOf(p))).sort((a, b) => a.from - b.from);
  if (!series.length) throw new ScheduleError('no_forecast', 'There is no forecast to plan against yet');

  const durationMs = Math.round(hours * 60) * 60_000;
  const k = slotsFor(hours);
  const horizonEnd = series.at(-1).to;
  const startOf = (i) => Math.max(series[i].from, now);
  if (now + durationMs > before) throw new ScheduleError('deadline_too_soon', `A ${hours} h job can't finish before that deadline even if it starts now`);

  let best = null;
  let baseline = null;
  let sum = 0;
  let runStart = 0; // first index of the current gap-free run
  for (let j = 0; j < series.length; j++) {
    if (j > 0 && series[j].from !== series[j - 1].to) {
      runStart = j;
      sum = 0;
    }
    sum += valueOf(series[j]);
    const i = j - k + 1;
    if (i < runStart) continue;
    if (i > runStart) sum -= valueOf(series[i - 1]);
    const start = startOf(i);
    const end = start + durationMs;
    if (end > before) break; // later windows end even later
    const average = sum / k;
    const candidate = { i, start, end, average };
    if (i === 0) baseline = candidate;
    if (!best || average < best.average - EPS) best = candidate;
  }
  if (!best) {
    const covered = horizonEnd - now;
    throw new ScheduleError('deadline_too_soon', covered < durationMs ? 'The forecast does not reach far enough ahead for a job that long' : 'No window of that length fits before the deadline');
  }
  // When the forecast has a gap at the start the "start now" baseline may not exist; fall back to the earliest window.
  baseline ??= best;

  const window = series.slice(best.i, best.i + k);
  const savingPerKwh = baseline.average - best.average;
  return {
    start: best.start,
    end: best.end,
    hours,
    slots: k,
    average: round1(best.average),
    index: indexFor(best.average),
    waitMs: best.start - now,
    baseline: { start: baseline.start, end: baseline.end, average: round1(baseline.average), index: indexFor(baseline.average) },
    savingPerKwh: round1(savingPerKwh),
    savingPct: baseline.average > 0 ? Math.round((1000 * savingPerKwh) / baseline.average) / 10 : 0,
    kwh,
    savedG: Math.round(savingPerKwh * kwh),
    horizonLimited: before > horizonEnd,
    periods: window.map((p) => ({ from: p.from, to: p.to, intensity: valueOf(p) })),
  };
}

/** The `count` lowest-average non-overlapping windows of `hours` in a forecast, earliest first. */
export function greenestWindows(periods, { hours = 3, count = 3, now = -Infinity } = {}) {
  const series = periods.filter((p) => p.to > now && Number.isFinite(valueOf(p)));
  const k = slotsFor(hours);
  const windows = [];
  for (let i = 0; i + k <= series.length; i++) {
    const slice = series.slice(i, i + k);
    if (slice.some((p, j) => j > 0 && p.from !== slice[j - 1].to)) continue;
    windows.push({ i, from: Math.max(slice[0].from, now), to: slice.at(-1).to, average: slice.reduce((s, p) => s + valueOf(p), 0) / k });
  }
  windows.sort((a, b) => a.average - b.average || a.from - b.from);
  const picked = [];
  for (const w of windows) {
    if (picked.length >= count) break;
    if (picked.some((p) => w.i < p.i + k && p.i < w.i + k)) continue;
    picked.push(w);
  }
  return picked.sort((a, b) => a.from - b.from).map(({ from, to, average }) => ({ from, to, average: round1(average), index: indexFor(average) }));
}

/** Lowest and highest periods of a forecast. */
export function extremes(periods) {
  let min = null;
  let max = null;
  for (const p of periods) {
    const v = valueOf(p);
    if (!Number.isFinite(v)) continue;
    if (!min || v < valueOf(min)) min = p;
    if (!max || v > valueOf(max)) max = p;
  }
  return { min: min && { from: min.from, to: min.to, intensity: valueOf(min) }, max: max && { from: max.from, to: max.to, intensity: valueOf(max) } };
}

// ---- days in UK time ----------------------------------------------------------------

const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Offset of Europe/London from UTC at `ms`, in ms (0 in winter, 1 hour in summer). */
export function londonOffset(ms) {
  const p = Object.fromEntries(parts.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return asUtc - Math.floor(ms / 60_000) * 60_000;
}

/** { key: 'YYYY-MM-DD', start, end } of the UK calendar day containing `ms`. */
export function londonDay(ms) {
  const local = ms + londonOffset(ms);
  const d = new Date(local);
  const midnightLocal = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const start = midnightLocal - londonOffset(midnightLocal);
  const nextLocal = midnightLocal + 24 * 3600_000;
  return { key: new Date(midnightLocal).toISOString().slice(0, 10), start, end: nextLocal - londonOffset(nextLocal) };
}

/** Hour of the day (0-23) in UK time. */
export const londonHour = (ms) => new Date(ms + londonOffset(ms)).getUTCHours();

export { HALF_HOUR };
