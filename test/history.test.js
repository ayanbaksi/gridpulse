import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { dayRange, readingsToCsv, summariseHistory } from '../server/history.js';
import { createSimulatedProvider } from '../server/providers/simulated.js';
import { backfillHistory } from '../server/demo/index.js';
import { ENGINES } from './engines.js';

const NOW = Date.parse('2026-12-16T09:10:00Z');

test('day ranges are whole UK days ending today', () => {
  const days = dayRange(NOW, 7);
  assert.equal(days.length, 7);
  assert.equal(days.at(-1).key, '2026-12-16');
  assert.equal(days[0].key, '2026-12-10');
});

test('CSV export has a header, one row per reading, CRLF line ends and quoted names', () => {
  const readings = [
    { from: Date.parse('2026-12-16T09:00:00Z'), to: Date.parse('2026-12-16T09:30:00Z'), intensity: 179, forecast: 186, actual: 179, index: 'moderate', source: 'uk' },
    { from: Date.parse('2026-12-16T09:30:00Z'), to: Date.parse('2026-12-16T10:00:00Z'), intensity: 170, forecast: 170, actual: null, index: 'moderate', source: 'uk' },
  ];
  const csv = readingsToCsv(readings, 13);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'period_start_utc,period_end_utc,region_id,region,intensity_gco2_per_kwh,forecast,actual,index,source');
  assert.equal(lines[1], '2026-12-16T09:00:00.000Z,2026-12-16T09:30:00.000Z,13,London,179,186,179,moderate,uk');
  assert.equal(lines[2], '2026-12-16T09:30:00.000Z,2026-12-16T10:00:00.000Z,13,London,170,170,,moderate,uk');
  assert.equal(lines.at(-1), '');
  const tricky = readingsToCsv([{ ...readings[0], index: 'say "hi", ok' }], 13);
  assert.match(tricky, /"say ""hi"", ok"/);
});

for (const engine of ENGINES) {
  describe(engine.name, () => {
    test('history summary: daily averages, best and worst hours, heatmap shape', async () => {
      const store = await engine.createStore();
      await backfillHistory({ store, provider: createSimulatedProvider(), now: NOW, days: 30 });
      const days = dayRange(NOW, 30);
      const readings = await store.getReadings(0, days[0].start, days.at(-1).end);
      const s = summariseHistory(readings, { now: NOW, days: 30 });
      assert.equal(s.daily.length, 30);
      assert.equal(s.heatmap.length, 30);
      assert.ok(s.heatmap.every((d) => d.hours.length === 24));
      assert.equal(s.simulatedShare, 1);
      assert.ok(s.cleanestDay.average <= s.dirtiestDay.average);
      assert.ok(s.bestHours[0].average <= s.worstHours[0].average);
      assert.ok(s.daily.slice(0, -1).every((d) => d.count === 48), 'complete days have 48 half hours');
      await store.close();
    });
  });
}
