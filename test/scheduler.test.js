import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findBestWindow, greenestWindows, londonDay, londonHour, slotsFor } from '../server/scheduler.js';
import { HALF_HOUR } from '../shared/intensity.js';
import { periodsFrom } from './helpers.js';

const START = Date.parse('2026-12-16T00:00:00Z');

test('picks the lowest-average contiguous window and reports the saving against starting now', () => {
  const periods = periodsFrom([300, 280, 260, 120, 100, 110, 240, 250]);
  const best = findBestWindow(periods, { hours: 1.5, before: START + 8 * HALF_HOUR, now: START, kwh: 10 });
  assert.equal(best.start, START + 3 * HALF_HOUR);
  assert.equal(best.end, START + 6 * HALF_HOUR);
  assert.equal(best.average, 110);
  assert.equal(best.baseline.average, 280);
  assert.equal(best.savingPerKwh, 170);
  assert.equal(best.savedG, 1700);
  assert.equal(best.slots, 3);
});

test('the window must finish by the deadline', () => {
  const periods = periodsFrom([200, 200, 200, 200, 10, 10]);
  const best = findBestWindow(periods, { hours: 1, before: START + 4 * HALF_HOUR, now: START });
  assert.ok(best.end <= START + 4 * HALF_HOUR);
  assert.equal(best.average, 200);
});

test('a deadline too soon for the job is an error, not a bad answer', () => {
  const periods = periodsFrom([100, 100, 100, 100]);
  assert.throws(() => findBestWindow(periods, { hours: 2, before: START + HALF_HOUR, now: START }), (e) => e.code === 'deadline_too_soon');
  assert.throws(() => findBestWindow(periods, { hours: 1, before: START - 1, now: START }), (e) => e.code === 'deadline_in_past');
  assert.throws(() => findBestWindow(periods, { hours: 0, before: START + 9e6, now: START }), (e) => e.code === 'invalid_hours');
  assert.throws(() => findBestWindow([], { hours: 1, before: START + 9e6, now: START }), (e) => e.code === 'no_forecast');
});

test('ties go to the earliest window', () => {
  const periods = periodsFrom([90, 50, 50, 90, 50, 50, 90]);
  const best = findBestWindow(periods, { hours: 1, before: START + 7 * HALF_HOUR, now: START });
  assert.equal(best.start, START + HALF_HOUR);
});

test('a job started mid-period starts now, and its end is now + duration', () => {
  const now = START + 10 * 60_000;
  const periods = periodsFrom([40, 300, 300, 300]);
  const best = findBestWindow(periods, { hours: 0.5, before: START + 4 * HALF_HOUR, now });
  assert.equal(best.start, now);
  assert.equal(best.end, now + HALF_HOUR);
  assert.equal(best.waitMs, 0);
  assert.equal(best.savedG, 0);
});

test('durations round up to whole half hours', () => {
  assert.equal(slotsFor(0.5), 1);
  assert.equal(slotsFor(1), 2);
  assert.equal(slotsFor(2.2), 5);
  assert.equal(slotsFor(4), 8);
});

test('gaps in the forecast are never bridged', () => {
  const periods = periodsFrom([200, 200, 10, 10]);
  periods[3] = { ...periods[3], from: periods[3].from + HALF_HOUR, to: periods[3].to + HALF_HOUR }; // a hole before the last period
  const best = findBestWindow(periods, { hours: 1, before: START + 10 * HALF_HOUR, now: START });
  assert.notEqual(best.start, START + 2 * HALF_HOUR);
});

test('a deadline beyond the forecast searches the forecast and says so', () => {
  const periods = periodsFrom([200, 100, 200]);
  const best = findBestWindow(periods, { hours: 0.5, before: START + 100 * HALF_HOUR, now: START });
  assert.equal(best.horizonLimited, true);
  assert.equal(best.average, 100);
});

test('greenest windows are non-overlapping, lowest first, returned in time order', () => {
  const periods = periodsFrom([100, 20, 20, 100, 100, 30, 30, 100, 25, 25]);
  const w = greenestWindows(periods, { hours: 1, count: 2 });
  assert.equal(w.length, 2);
  assert.ok(w[0].from < w[1].from);
  assert.deepEqual(w.map((x) => x.average), [20, 25]);
});

test('UK days follow Europe/London, including British Summer Time', () => {
  const winter = londonDay(Date.parse('2026-12-16T23:30:00Z'));
  assert.equal(winter.key, '2026-12-16');
  assert.equal(winter.start, Date.parse('2026-12-16T00:00:00Z'));
  const summer = londonDay(Date.parse('2026-07-01T23:30:00Z'));
  assert.equal(summer.key, '2026-07-02', '23:30 UTC is 00:30 BST the next day');
  assert.equal(summer.start, Date.parse('2026-07-01T23:00:00Z'));
  assert.equal(londonHour(Date.parse('2026-07-01T12:00:00Z')), 13);
  const clocksChange = londonDay(Date.parse('2026-03-29T12:00:00Z'));
  assert.equal(clocksChange.end - clocksChange.start, 23 * 3600_000);
});
