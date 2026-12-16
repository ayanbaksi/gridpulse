import { io as connect } from 'socket.io-client';
import { ENGINES } from './engines.js';
import { createApp } from '../server/app.js';
import { createSimulatedProvider } from '../server/providers/simulated.js';
import { HALF_HOUR } from '../shared/intensity.js';

export const T0 = Date.parse('2026-12-16T09:10:00Z');
export const quiet = { warn() {}, error() {}, log() {} };

/** A clock tests can move by hand. */
export function manualClock(start = T0) {
  let t = start;
  return { now: () => t, speed: 1, set: (v) => (t = v), advance: (ms) => (t += ms) };
}

/** A fake web-push module that records what it was asked to send. */
export function fakeWebPush({ failWith = null } = {}) {
  const sent = [];
  return {
    sent,
    failWith,
    generateVAPIDKeys: () => ({ publicKey: 'BFakePublicKey_' + 'x'.repeat(60), privateKey: 'fake-private' }),
    setVapidDetails() {},
    async sendNotification(sub, body) {
      const fail = typeof this.failWith === 'function' ? this.failWith(sub) : this.failWith;
      if (fail) {
        const err = new Error('push failed');
        err.statusCode = fail;
        throw err;
      }
      sent.push({ endpoint: sub.endpoint, payload: JSON.parse(body) });
    },
  };
}

/** Records webhook POSTs and answers with the statuses given, in order (then 200). */
export function fakeWebhookFetch(statuses = []) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const status = statuses.length ? statuses.shift() : 200;
    if (status === 'throw') throw new Error('connect ECONNREFUSED');
    return new Response('ok', { status });
  };
  fn.calls = calls;
  return fn;
}

/** A provider whose snapshot is built from a flat or custom intensity function. */
export function staticProvider(valueAt = () => 200, { name = 'static', simulated = true } = {}) {
  let fail = false;
  const calls = { n: 0 };
  return {
    name,
    label: 'static test provider',
    simulated,
    calls,
    setFail: (v) => (fail = v),
    async fetchSnapshot({ now }) {
      calls.n++;
      if (fail) throw new Error('upstream down');
      const start = Math.floor(now / HALF_HOUR) * HALF_HOUR;
      const regions = {};
      for (let id = 0; id <= 14; id++) {
        const forecast = [];
        for (let i = 0; i < 96; i++) {
          const from = start + i * HALF_HOUR;
          const v = valueAt(from, id, now);
          forecast.push({ from, to: from + HALF_HOUR, forecast: v, actual: i === 0 ? v : null, index: 'moderate' });
        }
        regions[id] = { id, current: forecast[0], forecast, mix: [{ fuel: 'gas', perc: 60 }, { fuel: 'wind', perc: 40 }] };
      }
      return { source: name, simulated, fetchedAt: now, regions };
    },
  };
}

const generous = { windowMs: 60_000, max: 10_000 };

/** A real server on a random port with a fresh store (in-memory SQLite by default) and a hand-driven clock. */
export async function startServer({ engine = ENGINES[0], provider = createSimulatedProvider({ seed: 7 }), fallback = null, clock = manualClock(), limits = {}, webPush = fakeWebPush(), webhookFetch = fakeWebhookFetch(), webhookRetryDelaysMs, config = {} } = {}) {
  const store = await engine.createStore();
  const created = createApp({
    store,
    provider,
    fallback,
    clock,
    webPush,
    webhookFetch,
    webhookRetryDelaysMs,
    logger: quiet,
    config: { pollIntervalMs: 3600_000, engineIntervalMs: 3600_000, ...config },
    limits: { api: generous, create: generous, writes: generous, ...limits },
  });
  await created.start();
  await new Promise((resolve) => created.httpServer.listen(0, resolve));
  const base = `http://localhost:${created.httpServer.address().port}`;
  const api = async (method, path, { body, key, apiKey, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(key ? { 'x-workspace-key': key } : {}),
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, body: parsed, headers: res.headers };
  };
  const sockets = [];
  const client = () => {
    const s = connect(base, { transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(s);
    return s;
  };
  const workspace = async () => (await api('POST', '/api/workspaces', { body: { name: 'Test' } })).body.key;
  const stop = async () => {
    for (const s of sockets) s.close();
    await created.close();
    await store.close();
  };
  return { ...created, store, base, api, client, workspace, clock, webPush, webhookFetch, stop };
}

export const emit = (socket, event, payload) => new Promise((resolve) => socket.emit(event, payload, resolve));

export const once = (socket, event, filter = () => true, timeoutMs = 3000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timed out waiting for ${event}`));
    }, timeoutMs);
    const handler = (payload) => {
      if (!filter(payload)) return;
      clearTimeout(t);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Periods from a list of values, starting at `start`. */
export function periodsFrom(values, start = Date.parse('2026-12-16T00:00:00Z')) {
  return values.map((v, i) => ({ from: start + i * HALF_HOUR, to: start + (i + 1) * HALF_HOUR, forecast: v, actual: null, index: 'moderate' }));
}
