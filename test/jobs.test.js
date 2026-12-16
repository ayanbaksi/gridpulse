import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceJob, completeJob, planJob, reoptimiseJob, weeklySavings } from '../server/jobs.js';
import { HALF_HOUR } from '../shared/intensity.js';
import { periodsFrom } from './helpers.js';

const START = Date.parse('2026-12-16T00:00:00Z');
const H = 3600_000;

function jobFrom(plan, extra = {}) {
  return { id: 'job_1', status: 'planned', durationMin: 60, kwh: 10, deadline: START + 12 * H, revisions: 0, history: [], ...plan, ...extra };
}

test('a planned job takes the best slot and remembers the start-now baseline', () => {
  const forecast = periodsFrom([300, 300, 200, 80, 80, 200, 300, 300]);
  const plan = planJob({ hours: 1, deadline: START + 4 * H, kwh: 10 }, forecast, START);
  assert.equal(plan.slotStart, START + 3 * HALF_HOUR);
  assert.equal(plan.slotAvg, 80);
  assert.equal(plan.baselineAvg, 300);
});

test('re-optimisation moves a job when the forecast finds a clearly greener slot', () => {
  const first = periodsFrom([300, 300, 200, 80, 80, 200, 300, 300, 300, 300]);
  const job = jobFrom(planJob({ hours: 1, deadline: START + 5 * H, kwh: 10 }, first, START));
  const later = periodsFrom([300, 300, 200, 150, 150, 200, 300, 40, 40, 300]);
  const patch = reoptimiseJob(job, later, START + 10 * 60_000);
  assert.equal(patch.slotStart, START + 7 * HALF_HOUR);
  assert.equal(patch.slotAvg, 40);
  assert.equal(patch.revisions, 1);
  assert.deepEqual(patch.history.at(-1), { at: START + 10 * 60_000, from: START + 3 * HALF_HOUR, to: START + 7 * HALF_HOUR, before: 150, after: 40 });
});

test('re-optimisation ignores tiny improvements so jobs do not flap', () => {
  const forecast = periodsFrom([300, 300, 100, 100, 300, 99, 99, 300]);
  const job = jobFrom({ slotStart: START + 2 * HALF_HOUR, slotEnd: START + 4 * HALF_HOUR, slotAvg: 100, baselineAvg: 300 });
  assert.equal(reoptimiseJob(job, forecast, START), null);
});

test('re-optimisation updates the expected intensity of a slot that stays put', () => {
  const forecast = periodsFrom([300, 300, 90, 90, 300, 300]);
  const job = jobFrom({ slotStart: START + 2 * HALF_HOUR, slotEnd: START + 4 * HALF_HOUR, slotAvg: 100, baselineAvg: 300 });
  assert.deepEqual(reoptimiseJob(job, forecast, START), { slotAvg: 90, updatedAt: START });
});

test('started, due and finished jobs are never moved', () => {
  const forecast = periodsFrom([300, 10, 10, 300]);
  const base = { slotStart: START, slotEnd: START + H, slotAvg: 300, baselineAvg: 300 };
  assert.equal(reoptimiseJob(jobFrom(base), forecast, START + 1), null);
  assert.equal(reoptimiseJob(jobFrom(base, { status: 'due' }), forecast, START - 1), null);
  assert.equal(reoptimiseJob(jobFrom(base, { status: 'done' }), forecast, START - 1), null);
});

test('jobs walk planned → due → done and record the CO2 saved', () => {
  const job = jobFrom({ slotStart: START + H, slotEnd: START + 2 * H, slotAvg: 80, baselineAvg: 230 });
  assert.equal(advanceJob(job, START + H - 1), null);
  const due = advanceJob(job, START + H);
  assert.equal(due.status, 'due');
  const running = { ...job, ...due };
  assert.equal(advanceJob(running, START + 2 * H - 1), null);
  const done = advanceJob(running, START + 2 * H);
  assert.equal(done.status, 'done');
  assert.equal(done.savedG, 1500);
  assert.equal(completeJob(job, START).savedG, 1500);
});

test('weekly savings bucket done jobs by UK week starting Monday', () => {
  const now = Date.parse('2026-12-16T12:00:00Z'); // a Wednesday
  const jobs = [
    { status: 'done', doneAt: Date.parse('2026-12-14T00:30:00Z'), savedG: 100 }, // Monday this week
    { status: 'done', doneAt: Date.parse('2026-12-13T23:30:00Z'), savedG: 40 }, // Sunday last week
    { status: 'done', doneAt: Date.parse('2026-12-07T09:00:00Z'), savedG: 5 },
    { status: 'cancelled', doneAt: Date.parse('2026-12-15T09:00:00Z'), savedG: 999 },
  ];
  const weeks = weeklySavings(jobs, now, 3);
  assert.equal(weeks.length, 3);
  assert.equal(weeks[2].weekStart, Date.parse('2026-12-14T00:00:00Z'));
  assert.deepEqual(weeks.map((w) => w.savedG), [0, 45, 100]);
  assert.deepEqual(weeks.map((w) => w.jobs), [0, 2, 1]);
});
