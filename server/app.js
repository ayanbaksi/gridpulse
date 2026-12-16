// Wires the pieces together: one poller → cached snapshot → HTTP API, Socket.IO pushes,
// the job/alert/webhook engine and Web Push. Everything is injectable for tests.
import express from 'express';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { REGIONS } from '../shared/regions.js';
import { createPoller } from './poller.js';
import { createEngine } from './engine.js';
import { createPushService } from './push.js';
import { createWebhookDispatcher } from './webhooks.js';
import { createLimiter } from './ratelimit.js';
import { overview, regionView } from './views.js';
import { realClock } from './clock.js';
import { hashKey } from './keys.js';
import { createRoutes } from './api/routes.js';
import { createV1 } from './api/v1.js';
import { HttpError } from './api/validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(here, '../client/dist');

export function createApp({
  store,
  provider,
  fallback = null,
  clock = realClock,
  config = {},
  webPush,
  webhookFetch = globalThis.fetch,
  webhookRetryDelaysMs,
  limits = {},
  logger = console,
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
}) {
  config = {
    demo: false,
    demoWorkspaceKey: 'demo',
    dataSource: provider.name,
    pollIntervalMs: 5 * 60_000,
    engineIntervalMs: 30_000,
    webhookAllowPrivate: false,
    trustProxy: false,
    ...config,
  };
  const limiters = {
    api: createLimiter({ windowMs: 60_000, max: 60, now: () => Date.now(), ...limits.api }),
    create: createLimiter({ windowMs: 3600_000, max: 20, ...limits.create }),
    writes: createLimiter({ windowMs: 60_000, max: 60, ...limits.writes }),
  };

  const app = express();
  if (config.trustProxy) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  const httpServer = createServer(app);
  const io = new Server(httpServer, { cors: { origin: false }, pingInterval: 20_000 });

  const emitToWorkspace = (workspaceId, event, payload) => io.to(`ws:${workspaceId}`).emit(event, payload);
  const push = createPushService({ store, webPush, publicKey: config.vapidPublicKey, privateKey: config.vapidPrivateKey, subject: config.vapidSubject, logger });
  const notifier = {
    async notify(workspaceId, { push: sendPush = true, ...n }) {
      const saved = await store.addNotification({ workspaceId, kind: n.kind, title: n.title, body: n.body, url: n.url, ts: clock.now() });
      emitToWorkspace(workspaceId, 'notify', { ...saved, tag: n.tag });
      if (sendPush) await push.sendToWorkspace(workspaceId, { title: n.title, body: n.body, url: n.url, tag: n.tag }).catch((err) => logger.warn?.('[push]', err.message));
      return saved;
    },
  };
  const dispatcher = createWebhookDispatcher({
    store,
    fetch: webhookFetch,
    clock,
    logger,
    ...(webhookRetryDelaysMs ? { retryDelaysMs: webhookRetryDelaysMs } : {}),
    onDelivery: (d) => emitToWorkspace(d.workspaceId, 'deliveries:changed', { id: d.id, status: d.status }),
  });

  let poller;
  const engine = createEngine({ store, getSnapshot: () => poller.latest(), clock, notifier, dispatcher, emitToWorkspace, logger });

  function broadcast(snapshot) {
    const now = clock.now();
    const status = poller.status();
    io.emit('overview', overview(snapshot, { now, status }));
    for (const r of REGIONS) {
      const room = `region:${r.id}`;
      if (io.sockets.adapter.rooms.get(room)?.size) io.to(room).emit('state', regionView(snapshot, r.id, { now, status }));
    }
  }

  poller = createPoller({
    provider,
    fallback,
    store,
    clock,
    intervalMs: config.pollIntervalMs,
    logger,
    timers,
    onSnapshot: (snapshot) => broadcast(snapshot),
    onTick: () => engine.run(),
  });

  // ---------------------------------------------------------------- HTTP
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', (req, res, next) => {
    res.set('cache-control', 'no-store');
    next();
  });
  app.use('/api/v1', createV1({ store, clock, poller, limiter: limiters.api }));
  const ctx = { store, clock, poller, push, dispatcher, engine, config, limiters, emitToWorkspace };
  app.use('/api', createRoutes(ctx));

  if (existsSync(DIST)) {
    app.use(express.static(DIST, { index: false, maxAge: '1h', setHeaders: (res, file) => file.endsWith('sw.js') && res.set('cache-control', 'no-cache') }));
    app.get('/{*splat}', (req, res) => res.sendFile(path.join(DIST, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, message: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json', message: 'The request body is not valid JSON.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large', message: 'The request body is too large.' });
    logger.error?.(err);
    res.status(500).json({ error: 'server_error', message: 'Something went wrong on the server.' });
  });

  // ---------------------------------------------------------------- Socket.IO
  io.on('connection', (socket) => {
    const now = clock.now();
    const snap = poller.latest();
    socket.emit('hello', { clock: { now, speed: clock.speed ?? 1 }, status: poller.status() });
    if (snap) socket.emit('overview', overview(snap, { now, status: poller.status() }));

    socket.on('region:watch', (value, ack) => {
      const id = Number(value);
      if (!REGIONS.some((r) => r.id === id)) return typeof ack === 'function' && ack({ error: 'invalid_region' });
      for (const room of socket.rooms) if (room.startsWith('region:')) socket.leave(room);
      socket.join(`region:${id}`);
      const s = poller.latest();
      if (typeof ack === 'function') ack(s ? regionView(s, id, { now: clock.now(), status: poller.status() }) : { error: 'warming_up' });
    });

    socket.on('workspace:join', async (key, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (typeof key !== 'string' || key.length > 100) return reply({ error: 'invalid_key' });
      const ws = await store.getWorkspaceByKeyHash(hashKey(key));
      if (!ws) return reply({ error: 'unknown_workspace' });
      for (const room of socket.rooms) if (room.startsWith('ws:')) socket.leave(room);
      socket.join(`ws:${ws.id}`);
      reply({ ok: true, id: ws.id });
    });
  });

  // ---------------------------------------------------------------- lifecycle
  let engineTimer = null;
  return {
    app,
    httpServer,
    io,
    poller,
    engine,
    push,
    dispatcher,
    notifier,
    config,
    broadcast,
    async start({ poll = true } = {}) {
      await push.init();
      if (poll) await poller.start();
      engineTimer = timers.setInterval(() => engine.run().catch(() => {}), config.engineIntervalMs);
      engineTimer?.unref?.();
    },
    async close() {
      poller.stop();
      if (engineTimer) timers.clearInterval(engineTimer);
      io.close();
      await new Promise((resolve) => (httpServer.listening ? httpServer.close(() => resolve()) : resolve()));
    },
  };
}
