// Planned jobs: pick a slot when a job is saved, keep moving it to a greener slot as the
// forecast changes, and walk it through planned → due → done.
import { floorToPeriod } from '../shared/intensity.js';
import { findBestWindow, londonDay, valueOf } from './scheduler.js';

/** Presets offered in the best-window finder. Energy is an estimate people can change. */
export const PRESETS = {
  ev: { label: 'EV charge', hours: 4, kwh: 28, note: '7 kW home charger for 4 hours' },
  washer: { label: 'Washing machine', hours: 2, kwh: 1, note: 'A 40 °C cotton cycle' },
  dishwasher: { label: 'Dishwasher', hours: 2.5, kwh: 1.2, note: 'An eco programme' },
  ci: { label: 'CI build', hours: 1, kwh: 0.5, note: 'A 500 W build runner for an hour' },
  custom: { label: 'Custom', hours: 1, kwh: 1, note: 'Your own numbers' },
};

/** A slot only moves when the new one is meaningfully greener, so jobs don't flap. */
export const minImprovement = (avg) => Math.max(2, avg * 0.02);

/** Plan a new job against a region's forecast. Throws ScheduleError when it can't fit. */
export function planJob({ hours, deadline, kwh }, forecast, now) {
  const best = findBestWindow(forecast, { hours, before: deadline, now, kwh });
  return { slotStart: best.start, slotEnd: best.end, slotAvg: best.average, baselineAvg: best.baseline.average, best };
}

/** Average intensity over the periods a slot covers, or null when the forecast doesn't cover it. */
export function slotAverage(forecast, start, end) {
  const covered = forecast.filter((p) => p.from >= floorToPeriod(start) && p.from < end);
  if (!covered.length || covered[0].from > start || covered.at(-1).to < end) return null;
  return Math.round((covered.reduce((s, p) => s + valueOf(p), 0) / covered.length) * 10) / 10;
}

/**
 * Re-optimise one planned job against a fresh forecast. Returns a patch for the store, or
 * null when nothing changed. Only jobs that haven't started are touched.
 */
export function reoptimiseJob(job, forecast, now) {
  if (job.status !== 'planned' || job.slotStart <= now) return null;
  const current = slotAverage(forecast, job.slotStart, job.slotEnd) ?? job.slotAvg;
  let best;
  try {
    best = findBestWindow(forecast, { hours: job.durationMin / 60, before: job.deadline, now, kwh: job.kwh });
  } catch {
    best = null;
  }
  if (best && best.start !== job.slotStart && best.average < current - minImprovement(current)) {
    const history = [...(job.history ?? []), { at: now, from: job.slotStart, to: best.start, before: current, after: best.average }].slice(-10);
    return { slotStart: best.start, slotEnd: best.end, slotAvg: best.average, revisions: job.revisions + 1, history, updatedAt: now };
  }
  if (current !== job.slotAvg) return { slotAvg: current, updatedAt: now };
  return null;
}

/** Status changes driven by the clock: planned → due when the slot starts, due → done when it ends. */
export function advanceJob(job, now) {
  if (job.status === 'planned' && job.slotStart <= now) return { status: 'due', dueAt: now, updatedAt: now };
  if (job.status === 'due' && job.slotEnd <= now) return completeJob(job, now);
  return null;
}

/** Saving = (intensity if it had started when saved − intensity of the slot) × energy. */
export function completeJob(job, now) {
  return { status: 'done', doneAt: now, savedG: Math.round((job.baselineAvg - job.slotAvg) * job.kwh), updatedAt: now };
}

/** Grams saved per week (weeks start on Monday, UK time) for the last `weeks` weeks, oldest first. */
export function weeklySavings(jobs, now, weeks = 8) {
  const today = londonDay(now);
  const dow = (new Date(today.start + 12 * 3600_000).getUTCDay() + 6) % 7; // Monday = 0
  const starts = [londonDay(today.start - dow * 86400_000 + 12 * 3600_000).start];
  // Step back a week at a time from noon, so clock changes never shift a boundary.
  while (starts.length < weeks) starts.unshift(londonDay(starts[0] - 7 * 86400_000 + 12 * 3600_000).start);
  const buckets = starts.map((start, i) => ({ weekStart: start, weekEnd: starts[i + 1] ?? Infinity, savedG: 0, jobs: 0 }));
  for (const job of jobs) {
    if (job.status !== 'done' || job.doneAt == null) continue;
    const b = buckets.find((w) => job.doneAt >= w.weekStart && job.doneAt < w.weekEnd);
    if (!b) continue;
    b.savedG += job.savedG ?? 0;
    b.jobs++;
  }
  return buckets.map(({ weekStart, savedG, jobs: n }) => ({ weekStart, savedG, jobs: n }));
}
