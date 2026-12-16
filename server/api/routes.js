// The app's own HTTP API (/api/*), used by the browser. Public reads need nothing; anything
// a person saves (jobs, alerts, API keys, webhooks, push subscriptions) belongs to a
// workspace whose key the browser keeps in localStorage. There are no accounts.
import express from 'express';
import { REGIONS } from '../../shared/regions.js';
import { HALF_HOUR } from '../../shared/intensity.js';
import { PRESETS, completeJob, planJob, weeklySavings } from '../jobs.js';
import { ScheduleError, findBestWindow } from '../scheduler.js';
import { evaluateTrigger, TRIGGER_TYPES } from '../triggers.js';
import { WEBHOOK_EVENTS, validateWebhookUrl } from '../webhooks.js';
import { readingsToCsv, summariseHistory, dayRange } from '../history.js';
import { overview, regionRef, regionView } from '../views.js';
import { apiKeyPrefix, hashKey, newApiKey, newId, newWebhookSecret, newWorkspaceKey } from '../keys.js';
import { HttpError, bad, parseDeadline, parseNumber, parseRegion, parseText, parseTime } from './validate.js';

const CAPS = { jobs: 200, alerts: 50, keys: 10, webhooks: 10 };

export function scheduleErrorToHttp(err) {
  if (!(err instanceof ScheduleError)) return err;
  return new HttpError(err.code === 'deadline_too_soon' ? 422 : err.code === 'no_forecast' ? 503 : 400, err.code, err.message);
}

export const serializeJob = (j) => ({ ...j, region: regionRef(j.regionId), workspaceId: undefined, history: j.history ?? [] });
export const serializeHook = (h) => ({ ...h, workspaceId: undefined, secret: undefined, secretHint: `whsec_…${h.secret.slice(-4)}`, region: regionRef(h.regionId), state: undefined });
const serializeKey = (k) => ({ ...k, keyHash: undefined, workspaceId: undefined });
const serializeAlert = (a) => ({ ...a, workspaceId: undefined, region: regionRef(a.regionId), upcoming: a.state?.upcoming ?? null, state: undefined });

export function createRoutes(ctx) {
  const { store, clock, poller, push, dispatcher, engine, config, limiters } = ctx;
  const r = express.Router();

  const snapshot = () => {
    const s = poller.latest();
    if (!s) throw new HttpError(503, 'warming_up', 'GridPulse is fetching its first reading. Try again in a few seconds.');
    return s;
  };
  const limit = (limiter, key) => (req, res, next) => {
    const result = limiter.take(`${key}:${req.ip}`);
    if (!result.allowed) {
      res.set('Retry-After', String(Math.ceil(result.resetMs / 1000)));
      throw new HttpError(429, 'rate_limited', 'Too many requests. Wait a moment and try again.');
    }
    next();
  };

  async function workspace(req, res, next) {
    const key = req.get('x-workspace-key');
    if (!key) throw new HttpError(401, 'no_workspace', 'This needs a workspace key (the app creates one for you).');
    const ws = await store.getWorkspaceByKeyHash(hashKey(key));
    if (!ws) throw new HttpError(401, 'unknown_workspace', 'That workspace key is not known on this server.');
    req.workspace = ws;
    next();
  }
  const owned = async (getter, id, req) => {
    const item = await getter(id);
    if (!item || item.workspaceId !== req.workspace.id) throw new HttpError(404, 'not_found', 'Not found');
    return item;
  };

  // ---------------------------------------------------------------- public reads
  r.get('/health', (req, res) => {
    const s = poller.status();
    res.json({ ok: true, source: s.source, simulated: s.simulated, fallback: s.fallback, updatedAt: s.updatedAt, failures: s.failures });
  });

  r.get('/config', (req, res) => {
    res.json({
      demo: config.demo,
      clock: { now: clock.now(), speed: clock.speed ?? 1 },
      dataSource: config.dataSource,
      vapidPublicKey: push.publicKey,
      demoWorkspaceKey: config.demo ? config.demoWorkspaceKey : null,
      pollIntervalMs: config.pollIntervalMs,
      presets: PRESETS,
      regions: REGIONS,
      status: poller.status(),
    });
  });

  r.get('/state', (req, res) => {
    const id = parseRegion(req.query.region);
    res.json(regionView(snapshot(), id, { now: clock.now(), status: poller.status() }));
  });

  r.get('/overview', (req, res) => {
    res.json(overview(snapshot(), { now: clock.now(), status: poller.status() }));
  });

  r.get('/best-window', (req, res) => {
    const snap = snapshot();
    const now = clock.now();
    const regionId = parseRegion(req.query.region);
    const hours = parseNumber(req.query.hours, { name: 'hours', min: 0.5, max: 24, required: true });
    const kwh = parseNumber(req.query.kwh, { name: 'kwh', min: 0, max: 500, fallback: 0 });
    const before = parseDeadline(req.query, now);
    try {
      const best = findBestWindow(snap.regions[regionId].forecast, { hours, before, now, kwh });
      res.json({ region: regionRef(regionId), simulated: Boolean(snap.simulated), source: snap.source, now, before, ...best });
    } catch (err) {
      throw scheduleErrorToHttp(err);
    }
  });

  r.get('/history', async (req, res) => {
    const regionId = parseRegion(req.query.region);
    const days = parseNumber(req.query.days, { name: 'days', min: 1, max: 30, fallback: 30 });
    const now = clock.now();
    const range = dayRange(now, days);
    const readings = await store.getReadings(regionId, range[0].start, range.at(-1).end);
    res.json({ region: regionRef(regionId), now, ...summariseHistory(readings, { now, days }) });
  });

  r.get('/history.csv', async (req, res) => {
    const regionId = parseRegion(req.query.region);
    const days = parseNumber(req.query.days, { name: 'days', min: 1, max: 30, fallback: 30 });
    const now = clock.now();
    const readings = await store.getReadings(regionId, dayRange(now, days)[0].start, now + HALF_HOUR);
    const slug = REGIONS[regionId].slug;
    res.set('content-type', 'text/csv; charset=utf-8');
    res.set('content-disposition', `attachment; filename="gridpulse-${slug}-${days}d.csv"`);
    res.send(readingsToCsv(readings, regionId));
  });

  // ---------------------------------------------------------------- workspaces
  r.post('/workspaces', limit(limiters.create, 'ws'), async (req, res) => {
    const key = newWorkspaceKey();
    const name = parseText(req.body?.name, { name: 'name', max: 60, required: false }) || 'My workspace';
    const ws = await store.createWorkspace({ id: newId('ws'), keyHash: hashKey(key), name, createdAt: clock.now() });
    res.status(201).json({ id: ws.id, name: ws.name, key, createdAt: ws.createdAt });
  });

  r.get('/workspace', workspace, (req, res) => {
    const { id, name, isDemo, createdAt } = req.workspace;
    res.json({ id, name, isDemo, createdAt });
  });

  // ---------------------------------------------------------------- jobs
  r.get('/jobs', workspace, async (req, res) => {
    const jobs = await store.listJobs(req.workspace.id);
    res.json({ jobs: jobs.map(serializeJob), savings: savingsSummary(jobs, clock.now()) });
  });

  r.post('/jobs', workspace, limit(limiters.writes, 'jobs'), async (req, res) => {
    const body = req.body ?? {};
    const now = clock.now();
    const presetKey = body.preset && PRESETS[body.preset] ? body.preset : 'custom';
    const name = parseText(body.name, { name: 'name', max: 60, required: false }) || PRESETS[presetKey].label;
    const hours = parseNumber(body.hours, { name: 'hours', min: 0.5, max: 24, required: true });
    const kwh = parseNumber(body.kwh, { name: 'kwh', min: 0, max: 500, fallback: PRESETS[presetKey].kwh });
    const deadline = parseTime(body.deadline, 'deadline') ?? now + 24 * 3600_000;
    const regionId = parseRegion(body.region);
    if ((await store.listJobs(req.workspace.id)).filter((j) => j.status === 'planned' || j.status === 'due').length >= CAPS.jobs) throw bad('too_many_jobs', 'This workspace has too many open jobs.');
    let plan;
    try {
      plan = planJob({ hours, deadline, kwh }, snapshot().regions[regionId].forecast, now);
    } catch (err) {
      throw scheduleErrorToHttp(err);
    }
    const job = await store.createJob({
      id: newId('job'),
      workspaceId: req.workspace.id,
      name,
      preset: presetKey,
      regionId,
      durationMin: Math.round(hours * 60),
      deadline,
      kwh,
      status: 'planned',
      slotStart: plan.slotStart,
      slotEnd: plan.slotEnd,
      slotAvg: plan.slotAvg,
      baselineAvg: plan.baselineAvg,
      createdAt: now,
      updatedAt: now,
    });
    engine.run().catch(() => {}); // a slot that starts now becomes due straight away
    ctx.emitToWorkspace(req.workspace.id, 'jobs:changed', {});
    res.status(201).json({ job: serializeJob(job), best: plan.best });
  });

  r.patch('/jobs/:id', workspace, async (req, res) => {
    const job = await owned(store.getJob, req.params.id, req);
    const now = clock.now();
    const action = req.body?.action;
    let patch;
    if (action === 'done') {
      if (job.status !== 'planned' && job.status !== 'due') throw bad('invalid_action', 'Only planned or due jobs can be marked done.');
      patch = completeJob(job, now);
    } else if (action === 'cancel') {
      if (job.status === 'done') throw bad('invalid_action', 'A finished job cannot be cancelled.');
      patch = { status: 'cancelled', updatedAt: now };
    } else throw bad('invalid_action', 'action must be "done" or "cancel"');
    const updated = await store.updateJob(job.id, patch);
    ctx.emitToWorkspace(req.workspace.id, 'jobs:changed', {});
    res.json({ job: serializeJob(updated) });
  });

  r.delete('/jobs/:id', workspace, async (req, res) => {
    const job = await owned(store.getJob, req.params.id, req);
    await store.deleteJob(job.id);
    ctx.emitToWorkspace(req.workspace.id, 'jobs:changed', {});
    res.status(204).end();
  });

  r.get('/savings', workspace, async (req, res) => {
    res.json(savingsSummary(await store.listJobs(req.workspace.id), clock.now()));
  });

  // ---------------------------------------------------------------- alerts
  r.get('/alerts', workspace, async (req, res) => {
    const [alerts, notifications] = await Promise.all([store.listAlerts(req.workspace.id), store.listNotifications(req.workspace.id, 25)]);
    res.json({ alerts: alerts.map(serializeAlert), notifications });
  });

  r.post('/alerts', workspace, limit(limiters.writes, 'alerts'), async (req, res) => {
    const body = req.body ?? {};
    if (!TRIGGER_TYPES.includes(body.type)) throw bad('invalid_type', `type must be one of ${TRIGGER_TYPES.join(', ')}`);
    const regionId = parseRegion(body.region);
    const threshold = body.type === 'intensity_below' ? parseNumber(body.threshold, { name: 'threshold', min: 1, max: 1000, required: true }) : null;
    const windowHours = body.type === 'green_window_started' ? parseNumber(body.windowHours, { name: 'windowHours', min: 0.5, max: 6, fallback: 2 }) : null;
    if ((await store.listAlerts(req.workspace.id)).length >= CAPS.alerts) throw bad('too_many_alerts', 'This workspace has the most alerts it can hold.');
    const now = clock.now();
    const rule = { type: body.type, threshold, windowHours };
    const region = poller.latest()?.regions?.[regionId];
    // Record where things stand now, so the alert fires on the next crossing rather than straight away.
    const state = region ? evaluateTrigger(rule, region, {}, now).state : {};
    if (body.type === 'green_window_started') delete state.firedDay;
    const alert = await store.createAlert({ id: newId('alr'), workspaceId: req.workspace.id, ...rule, regionId, state, createdAt: now });
    res.status(201).json({ alert: serializeAlert(alert) });
  });

  r.patch('/alerts/:id', workspace, async (req, res) => {
    const alert = await owned(store.getAlert, req.params.id, req);
    if (typeof req.body?.enabled !== 'boolean') throw bad('invalid_enabled', 'enabled must be true or false');
    res.json({ alert: serializeAlert(await store.updateAlert(alert.id, { enabled: req.body.enabled })) });
  });

  r.delete('/alerts/:id', workspace, async (req, res) => {
    const alert = await owned(store.getAlert, req.params.id, req);
    await store.deleteAlert(alert.id);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- API keys
  r.get('/keys', workspace, async (req, res) => {
    res.json({ keys: (await store.listApiKeys(req.workspace.id)).map(serializeKey) });
  });

  r.post('/keys', workspace, limit(limiters.writes, 'keys'), async (req, res) => {
    const name = parseText(req.body?.name, { name: 'name', max: 60, required: false }) || 'API key';
    const active = (await store.listApiKeys(req.workspace.id)).filter((k) => !k.revokedAt);
    if (active.length >= CAPS.keys) throw bad('too_many_keys', `A workspace can hold ${CAPS.keys} active keys. Revoke one first.`);
    const key = newApiKey();
    const saved = await store.createApiKey({ id: newId('key'), workspaceId: req.workspace.id, name, prefix: apiKeyPrefix(key), keyHash: hashKey(key), createdAt: clock.now() });
    res.status(201).json({ key: serializeKey(saved), secret: key });
  });

  r.delete('/keys/:id', workspace, async (req, res) => {
    const found = (await store.listApiKeys(req.workspace.id)).find((k) => k.id === req.params.id);
    if (!found) throw new HttpError(404, 'not_found', 'Not found');
    await store.updateApiKey(found.id, { revokedAt: found.revokedAt ?? clock.now() });
    res.status(204).end();
  });

  // ---------------------------------------------------------------- webhooks
  r.get('/webhooks', workspace, async (req, res) => {
    const [hooks, deliveries] = await Promise.all([store.listWebhooks(req.workspace.id), store.listDeliveries(req.workspace.id, { webhookId: req.query.webhook, limit: 50 })]);
    res.json({ webhooks: hooks.map(serializeHook), deliveries, maxAttempts: dispatcher.maxAttempts });
  });

  r.post('/webhooks', workspace, limit(limiters.writes, 'hooks'), async (req, res) => {
    const body = req.body ?? {};
    const urlError = validateWebhookUrl(body.url, { allowPrivate: config.webhookAllowPrivate });
    if (urlError) throw bad('invalid_url', urlError);
    const events = Array.isArray(body.events) ? [...new Set(body.events)] : [];
    if (!events.length || events.some((e) => !WEBHOOK_EVENTS.includes(e))) throw bad('invalid_events', `events must list one or more of ${WEBHOOK_EVENTS.join(', ')}`);
    const regionId = parseRegion(body.region);
    const threshold = events.includes('intensity_below') ? parseNumber(body.threshold, { name: 'threshold', min: 1, max: 1000, required: true }) : null;
    const windowHours = events.includes('green_window_started') ? parseNumber(body.windowHours, { name: 'windowHours', min: 0.5, max: 6, fallback: 2 }) : null;
    if ((await store.listWebhooks(req.workspace.id)).length >= CAPS.webhooks) throw bad('too_many_webhooks', `A workspace can hold ${CAPS.webhooks} webhooks.`);
    const now = clock.now();
    const region = poller.latest()?.regions?.[regionId];
    const state = {};
    for (const type of events) {
      if (!region) break;
      state[type] = evaluateTrigger({ type, threshold, windowHours }, region, {}, now).state;
      delete state[type].firedDay;
    }
    const secret = newWebhookSecret();
    const hook = await store.createWebhook({ id: newId('whk'), workspaceId: req.workspace.id, url: String(body.url), events, regionId, threshold, windowHours, secret, state, createdAt: now });
    res.status(201).json({ webhook: serializeHook(hook), secret });
  });

  r.post('/webhooks/:id/test', workspace, limit(limiters.writes, 'hooktest'), async (req, res) => {
    const hook = await owned(store.getWebhook, req.params.id, req);
    const delivery = await dispatcher.send(hook, 'ping', { region: regionRef(hook.regionId), message: 'Test delivery from GridPulse. Verify the signature with your secret.' });
    ctx.emitToWorkspace(req.workspace.id, 'deliveries:changed', {});
    res.json({ delivery });
  });

  r.delete('/webhooks/:id', workspace, async (req, res) => {
    const hook = await owned(store.getWebhook, req.params.id, req);
    await store.deleteWebhook(hook.id);
    res.status(204).end();
  });

  // ---------------------------------------------------------------- web push
  r.get('/push/key', (req, res) => res.json({ publicKey: push.publicKey }));

  r.post('/push/subscribe', workspace, async (req, res) => {
    const sub = req.body?.subscription;
    if (!push.validSubscription(sub)) throw bad('invalid_subscription', 'That is not a valid push subscription.');
    await push.subscribe(req.workspace.id, sub, clock.now());
    res.status(201).json({ ok: true });
  });

  r.post('/push/unsubscribe', workspace, async (req, res) => {
    const endpoint = req.body?.endpoint;
    const subs = await store.listPushSubscriptions(req.workspace.id);
    if (subs.some((s) => s.endpoint === endpoint)) await push.unsubscribe(endpoint);
    res.json({ ok: true });
  });

  r.post('/push/test', workspace, limit(limiters.writes, 'pushtest'), async (req, res) => {
    const result = await push.sendToWorkspace(req.workspace.id, { title: 'GridPulse test', body: 'Push reminders are working on this device.', url: '/jobs', tag: 'test' });
    res.json(result);
  });

  r.use((req, res) => res.status(404).json({ error: 'not_found', message: 'No such API route' }));
  return r;
}

export function savingsSummary(jobs, now) {
  const done = jobs.filter((j) => j.status === 'done');
  return {
    totalG: done.reduce((s, j) => s + (j.savedG ?? 0), 0),
    jobsDone: done.length,
    kwhShifted: Math.round(done.reduce((s, j) => s + j.kwh, 0) * 10) / 10,
    weekly: weeklySavings(jobs, now, 8),
  };
}
