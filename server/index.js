import { createSqliteStore } from './store/sqlite.js';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { createUkCarbonProvider } from './providers/ukCarbon.js';
import { createSimulatedProvider } from './providers/simulated.js';
import { createDemoClock, realClock } from './clock.js';
import { DEMO_KEY, backfillHistory, demoWebhookFetch, seedDemo, startDemoBot } from './demo/index.js';

const config = readConfig();
const store = createSqliteStore(config.databaseFile);
const clock = config.demo ? createDemoClock({ speed: config.demoSpeed }) : realClock;
const simulated = createSimulatedProvider({ seed: config.simSeed });
const provider = config.dataSource === 'uk' ? createUkCarbonProvider({ baseUrl: config.ukApiUrl }) : simulated;
// With the real API as the source, the simulator only steps in (labelled) when the API fails.
const fallback = provider === simulated ? null : simulated;

const created = createApp({
  store,
  provider,
  fallback,
  clock,
  config: { ...config, demoWorkspaceKey: DEMO_KEY },
  limits: { api: { windowMs: 60_000, max: config.apiRateLimit } },
  webhookFetch: config.demo ? demoWebhookFetch() : globalThis.fetch,
});

if (config.demo) {
  const ws = await seedDemo({ store, provider: simulated, clock });
  console.log(ws ? 'Demo seeded: 30 days of simulated history, jobs, alerts and a webhook log.' : 'Demo data already present.');
}
await created.start();
const bot = config.demo ? startDemoBot({ store, poller: created.poller, clock, emitToWorkspace: (id, e, p) => created.io.to(`ws:${id}`).emit(e, p) }) : null;

// History: keep 30 days; on a fresh database with the real API, backfill the last 30 days
// (in 13-day chunks, one region at a time, so the free API isn't hammered).
const DAY = 86400_000;
const prune = setInterval(() => store.pruneReadings(clock.now() - (config.historyDays + 2) * DAY).catch(() => {}), 6 * 3600_000);
prune.unref();
if (!config.demo && provider.history && (await store.countReadings(0)) < 48) {
  backfillHistory({ store, provider, now: clock.now(), days: config.historyDays })
    .then(() => console.log('History backfilled from the Carbon Intensity API.'))
    .catch((err) => console.warn(`History backfill skipped: ${err.message}`));
}

created.httpServer.listen(config.port, () => {
  const s = created.poller.status();
  console.log(`GridPulse listening on http://localhost:${config.port} (data: ${s.source ?? 'none yet'}${s.fallback ? ', simulated fallback' : ''}${config.demo ? `, demo x${config.demoSpeed}` : ''})`);
});

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  bot?.stop();
  clearInterval(prune);
  await created.close();
  await store.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
