// Runs after every poll and on a short timer: re-optimises planned jobs, moves them through
// planned → due → done, fires alerts, triggers webhooks and retries failed deliveries.
import { getRegion } from '../shared/regions.js';
import { fmtGrams, fmtTime } from '../shared/format.js';
import { advanceJob, reoptimiseJob } from './jobs.js';
import { evaluateTrigger } from './triggers.js';
import { regionRef } from './views.js';

const ALERT_TEXT = {
  intensity_below: (a, e) => ({
    title: `${getRegion(a.regionId).name} is below ${a.threshold} g`,
    body: `Carbon intensity is ${e.data.intensity} gCO2/kWh (${e.data.index}). A good time to run something flexible.`,
  }),
  green_window_started: (a, e) => ({
    title: `Greenest ${e.data.window.hours} h of the day has started`,
    body: `${getRegion(a.regionId).name}: averaging ${e.data.window.average} gCO2/kWh until ${fmtTime(e.data.window.to)}.`,
  }),
};

// Key-order-insensitive JSON equality: a JSONB column hands objects back with its own key order.
const canonical = (v) =>
  JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
const sameJson = (a, b) => canonical(a) === canonical(b);

export function createEngine({ store, getSnapshot, clock, notifier, dispatcher, emitToWorkspace = () => {}, logger = console }) {
  let running = null;

  async function runJobs(snapshot, now) {
    const jobs = await store.listJobsByStatus(['planned', 'due']);
    const changed = new Set();
    for (let job of jobs) {
      const region = snapshot.regions[job.regionId];
      if (region) {
        const patch = reoptimiseJob(job, region.forecast, now);
        if (patch) {
          const moved = patch.slotStart !== undefined;
          job = await store.updateJob(job.id, patch);
          changed.add(job.workspaceId);
          if (moved) {
            await notifier.notify(job.workspaceId, {
              kind: 'job_moved',
              title: `${job.name} moved to ${fmtTime(job.slotStart)}`,
              body: `The forecast changed, so GridPulse found a greener slot: ${Math.round(job.slotAvg)} gCO2/kWh on average.`,
              url: '/jobs',
              tag: `job-${job.id}`,
              push: false,
            });
          }
        }
      }
      const step = advanceJob(job, now);
      if (!step) continue;
      job = await store.updateJob(job.id, step);
      changed.add(job.workspaceId);
      if (step.status === 'due') {
        await notifier.notify(job.workspaceId, {
          kind: 'job_due',
          title: `Start ${job.name} now`,
          body: `Its greenest slot runs until ${fmtTime(job.slotEnd)} at about ${Math.round(job.slotAvg)} gCO2/kWh.`,
          url: '/jobs',
          tag: `job-${job.id}`,
        });
      } else if (step.status === 'done' && job.savedG > 0) {
        await notifier.notify(job.workspaceId, {
          kind: 'job_done',
          title: `${job.name} done`,
          body: `Running it in the green slot avoided about ${fmtGrams(job.savedG)} of CO2.`,
          url: '/jobs',
          tag: `job-${job.id}`,
          push: false,
        });
      }
    }
    for (const ws of changed) emitToWorkspace(ws, 'jobs:changed', {});
  }

  async function runAlerts(snapshot, now) {
    for (const alert of await store.listEnabledAlerts()) {
      const region = snapshot.regions[alert.regionId];
      if (!region) continue;
      const { state, event } = evaluateTrigger(alert, region, alert.state ?? {}, now);
      const patch = {};
      if (!sameJson(state, alert.state)) patch.state = state;
      if (event) {
        patch.lastFiredAt = now;
        patch.fireCount = alert.fireCount + 1;
        const text = ALERT_TEXT[alert.type](alert, event);
        await notifier.notify(alert.workspaceId, { kind: 'alert', ...text, url: '/alerts', tag: `alert-${alert.id}` });
      }
      if (Object.keys(patch).length) await store.updateAlert(alert.id, patch);
      if (event) emitToWorkspace(alert.workspaceId, 'alerts:changed', {});
    }
  }

  async function runWebhooks(snapshot, now) {
    for (const hook of await store.listEnabledWebhooks()) {
      const region = snapshot.regions[hook.regionId];
      if (!region) continue;
      const states = { ...(hook.state ?? {}) };
      const fired = [];
      for (const type of hook.events) {
        const rule = { type, threshold: hook.threshold, windowHours: hook.windowHours };
        if (type === 'intensity_below' && !Number.isFinite(hook.threshold)) continue;
        const { state, event } = evaluateTrigger(rule, region, states[type] ?? {}, now);
        states[type] = state;
        if (event) fired.push(event);
      }
      if (!sameJson(states, hook.state)) await store.updateWebhook(hook.id, { state: states });
      for (const event of fired) {
        await dispatcher.send(hook, event.type, { region: regionRef(hook.regionId), simulated: Boolean(snapshot.simulated), ...event.data });
      }
    }
  }

  async function run() {
    const snapshot = getSnapshot();
    if (!snapshot) return;
    const now = clock.now();
    const steps = [runJobs, runAlerts, runWebhooks];
    for (const step of steps) {
      try {
        await step(snapshot, now);
      } catch (err) {
        logger.error?.(`[engine] ${step.name} failed`, err);
      }
    }
    try {
      await dispatcher.processDue();
    } catch (err) {
      logger.error?.('[engine] webhook retries failed', err);
    }
  }

  // A call made while a pass is running gets one follow-up pass (shared by every such call), so
  // it always sees state from after it was made. With an async database the pass in flight may
  // have read the clock and the jobs before the caller's change.
  let again = null;
  function schedule() {
    if (running) {
      const next = () => {
        again = null;
        return schedule();
      };
      again ??= running.then(next, next);
      return again;
    }
    running = run().finally(() => (running = null));
    return running;
  }

  return {
    /** One pass. Calls during a pass share a single follow-up pass. */
    run: schedule,
  };
}
