// DEMO=1: a simulated grid on a fast clock, 30 days of backfilled history, a demo workspace
// with planned and finished jobs, alerts, an API key, a webhook with a delivery log, and a
// small bot that keeps adding jobs so the page always has something happening.
import { REGIONS } from '../../shared/regions.js';
import { HALF_HOUR } from '../../shared/intensity.js';
import { findBestWindow, londonDay } from '../scheduler.js';
import { PRESETS, planJob } from '../jobs.js';
import { apiKeyPrefix, hashKey, newId, newWebhookSecret } from '../keys.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
export const DEMO_KEY = 'demo';
export const DEMO_RECEIVER = 'https://receiver.gridpulse.example/hooks/carbon';

/** Webhook transport for the demo: the reserved .example receiver is simulated in-process
 * (and fails now and then, so retries show up in the log); anything else goes out for real. */
export function demoWebhookFetch(realFetch = globalThis.fetch) {
  let n = 0;
  return async (url, init) => {
    if (!String(url).startsWith('https://receiver.gridpulse.example/')) return realFetch(url, init);
    n++;
    await new Promise((r) => setTimeout(r, 40 + (n % 5) * 30));
    const status = n % 4 === 2 ? 503 : 200;
    return new Response(status === 200 ? '{"received":true}' : 'Service Unavailable', { status });
  };
}

export async function backfillHistory({ store, provider, now, days = 30 }) {
  const from = londonDay(now - days * DAY).start;
  for (const { id } of REGIONS) {
    const periods = await provider.history(id, from, now - HALF_HOUR);
    await store.upsertReadings(id, periods, provider.name);
  }
}

/** Finished jobs over the last eight weeks, planned with the real algorithm against simulated history. */
async function seedPastJobs({ store, provider, workspaceId, now }) {
  const plans = [
    { preset: 'ev', name: 'EV charge', createdHour: 18, deadlineHour: 31, every: 3, offset: 0, regionId: 13 },
    { preset: 'washer', name: 'Washing machine', createdHour: 8, deadlineHour: 22, every: 3, offset: 1, regionId: 13 },
    { preset: 'dishwasher', name: 'Dishwasher', createdHour: 20, deadlineHour: 31, every: 2, offset: 0, regionId: 13 },
    { preset: 'ci', name: 'Nightly CI build', createdHour: 17, deadlineHour: 32, every: 2, offset: 1, regionId: 0 },
  ];
  const today = londonDay(now).start;
  for (let d = 55; d >= 1; d--) {
    const dayStart = londonDay(today - d * DAY + 12 * HOUR).start;
    for (const p of plans) {
      if ((d + p.offset) % p.every) continue;
      const created = dayStart + p.createdHour * HOUR;
      const deadline = dayStart + p.deadlineHour * HOUR;
      if (deadline > now - HOUR) continue;
      const periods = await provider.history(p.regionId, created - HALF_HOUR, deadline + HALF_HOUR);
      const { hours, kwh } = PRESETS[p.preset];
      const best = findBestWindow(periods, { hours, before: deadline, now: created, kwh });
      await store.createJob({
        id: newId('job'),
        workspaceId,
        name: p.name,
        preset: p.preset,
        regionId: p.regionId,
        durationMin: hours * 60,
        deadline,
        kwh,
        status: 'done',
        slotStart: best.start,
        slotEnd: best.end,
        slotAvg: best.average,
        baselineAvg: best.baseline.average,
        savedG: best.savedG,
        revisions: (d * 7) % 3,
        createdAt: created,
        updatedAt: best.end,
        dueAt: best.start,
        doneAt: best.end,
      });
    }
  }
}

async function addPlannedJob({ store, snapshot, workspaceId, now, preset, name, regionId, deadline }) {
  const { hours, kwh } = PRESETS[preset];
  try {
    const plan = planJob({ hours, deadline, kwh }, snapshot.regions[regionId].forecast, now);
    return await store.createJob({
      id: newId('job'), workspaceId, name, preset, regionId, durationMin: hours * 60, deadline, kwh, status: 'planned',
      slotStart: plan.slotStart, slotEnd: plan.slotEnd, slotAvg: plan.slotAvg, baselineAvg: plan.baselineAvg, createdAt: now, updatedAt: now,
    });
  } catch {
    return null;
  }
}

async function seedDeliveries({ store, hook, now }) {
  const events = [
    { ago: 26 * HOUR, event: 'green_window_started', status: 'succeeded', attempts: 1, code: 200, ms: 182 },
    { ago: 19 * HOUR, event: 'intensity_below', status: 'succeeded', attempts: 2, code: 200, ms: 240, error: null },
    { ago: 9 * HOUR, event: 'ping', status: 'succeeded', attempts: 1, code: 200, ms: 97 },
    { ago: 3 * HOUR, event: 'intensity_below', status: 'failed', attempts: 5, code: 503, ms: 10_000, error: 'Endpoint answered 503' },
    { ago: 2 * HOUR, event: 'green_window_started', status: 'succeeded', attempts: 1, code: 200, ms: 143 },
  ];
  for (const e of events) {
    const at = now - e.ago;
    const id = newId('dlv');
    const data =
      e.event === 'ping'
        ? { region: { id: 13, slug: 'london', name: 'London' }, message: 'Test delivery from GridPulse.' }
        : e.event === 'intensity_below'
          ? { region: { id: 13, slug: 'london', name: 'London' }, simulated: true, intensity: 92, threshold: 100, index: 'low' }
          : { region: { id: 13, slug: 'london', name: 'London' }, simulated: true, window: { from: at, to: at + 2 * HOUR, hours: 2, average: 71, index: 'low' }, intensity: 74 };
    await store.createDelivery({
      id, webhookId: hook.id, workspaceId: hook.workspaceId, event: e.event,
      payload: { id: id.replace('dlv_', 'evt_'), type: e.event, createdAt: new Date(at).toISOString(), webhookId: hook.id, data },
      status: e.status, attempts: e.attempts, responseStatus: e.code, error: e.error ?? null, durationMs: e.ms, nextAttemptAt: null,
      createdAt: at, updatedAt: at + (e.attempts - 1) * 30_000,
    });
  }
}

export async function seedDemo({ store, provider, clock }) {
  const now = clock.now();
  if (await store.getWorkspaceByKeyHash(hashKey(DEMO_KEY))) return null; // already seeded (a persistent DATABASE_FILE)
  await backfillHistory({ store, provider, now });
  const ws = await store.createWorkspace({ id: 'ws_demo', keyHash: hashKey(DEMO_KEY), name: 'Demo workspace', isDemo: true, createdAt: now - 60 * DAY });
  await seedPastJobs({ store, provider, workspaceId: ws.id, now });

  const snapshot = await provider.fetchSnapshot({ now });
  const tomorrow7 = londonDay(now + DAY).start + 7 * HOUR;
  await addPlannedJob({ store, snapshot, workspaceId: ws.id, now, preset: 'ev', name: 'EV charge', regionId: 13, deadline: tomorrow7 });
  await addPlannedJob({ store, snapshot, workspaceId: ws.id, now, preset: 'dishwasher', name: 'Dishwasher', regionId: 13, deadline: now + 10 * HOUR });
  await addPlannedJob({ store, snapshot, workspaceId: ws.id, now, preset: 'ci', name: 'Nightly CI build', regionId: 0, deadline: now + 20 * HOUR });
  await addPlannedJob({ store, snapshot, workspaceId: ws.id, now, preset: 'washer', name: 'Washing machine', regionId: 13, deadline: now + 2.5 * HOUR });

  await store.createAlert({ id: newId('alr'), workspaceId: ws.id, type: 'intensity_below', regionId: 13, threshold: 100, state: {}, fireCount: 6, lastFiredAt: now - 19 * HOUR, createdAt: now - 20 * DAY });
  await store.createAlert({ id: newId('alr'), workspaceId: ws.id, type: 'green_window_started', regionId: 0, windowHours: 2, state: {}, fireCount: 14, lastFiredAt: now - 26 * HOUR, createdAt: now - 18 * DAY });
  await store.createAlert({ id: newId('alr'), workspaceId: ws.id, type: 'intensity_below', regionId: 1, threshold: 30, enabled: false, state: {}, createdAt: now - 4 * DAY });
  const notes = [
    { ago: 2 * HOUR, kind: 'alert', title: 'Greenest 2 h of the day has started', body: 'Great Britain: averaging 71 gCO2/kWh for the next two hours.' },
    { ago: 6 * HOUR, kind: 'job_done', title: 'Nightly CI build done', body: 'Running it in the green slot avoided about 41 g of CO2.' },
    { ago: 19 * HOUR, kind: 'alert', title: 'London is below 100 g', body: 'Carbon intensity is 92 gCO2/kWh (low). A good time to run something flexible.' },
  ];
  for (const n of notes) await store.addNotification({ workspaceId: ws.id, kind: n.kind, title: n.title, body: n.body, url: n.kind === 'alert' ? '/alerts' : '/jobs', ts: now - n.ago });

  // An API key whose secret nobody knows (it exists to show the list); make your own to try the API.
  const unknownKey = `gp_live_demo${newId('x').slice(2)}`;
  await store.createApiKey({ id: newId('key'), workspaceId: ws.id, name: 'Home Assistant', prefix: apiKeyPrefix(unknownKey), keyHash: hashKey(unknownKey), createdAt: now - 12 * DAY, lastUsedAt: now - 40 * 60_000, useCount: 1873 });
  const hook = await store.createWebhook({
    id: newId('whk'), workspaceId: ws.id, url: DEMO_RECEIVER, events: ['green_window_started', 'intensity_below'], regionId: 13, threshold: 100, windowHours: 2,
    secret: newWebhookSecret(), state: {}, createdAt: now - 10 * DAY,
  });
  await seedDeliveries({ store, hook, now });
  return ws;
}

/** Keeps the demo lively: whenever fewer than three jobs are planned, add one. */
export function startDemoBot({ store, poller, clock, emitToWorkspace = () => {}, intervalMs = 5000 }) {
  const rota = [
    { preset: 'washer', name: 'Washing machine', regionId: 13, within: 6 },
    { preset: 'dishwasher', name: 'Dishwasher', regionId: 13, within: 11 },
    { preset: 'ci', name: 'Nightly CI build', regionId: 0, within: 18 },
    { preset: 'ev', name: 'EV charge', regionId: 13, within: 14 },
  ];
  let i = 0;
  const timer = setInterval(async () => {
    try {
      const snapshot = poller.latest();
      if (!snapshot) return;
      const open = (await store.listJobs('ws_demo')).filter((j) => j.status === 'planned');
      if (open.length >= 3) return;
      const now = clock.now();
      const next = rota[i++ % rota.length];
      const job = await addPlannedJob({ store, snapshot, workspaceId: 'ws_demo', now, preset: next.preset, name: next.name, regionId: next.regionId, deadline: now + next.within * HOUR });
      if (job) emitToWorkspace('ws_demo', 'jobs:changed', {});
    } catch {
      /* the demo bot is best effort */
    }
  }, intervalMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

