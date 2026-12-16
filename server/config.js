// Reads the environment once. See the README for what each variable does.
const flag = (v) => v === '1' || v === 'true';
const int = (v, fallback) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);

export function readConfig(env = process.env) {
  const demo = flag(env.DEMO);
  const demoSpeed = Math.max(1, int(env.DEMO_SPEED, 60));
  const dataSource = demo ? 'simulated' : env.DATA_SOURCE === 'simulated' ? 'simulated' : 'uk';
  const basePoll = int(env.POLL_INTERVAL_MS, 5 * 60_000);
  return {
    port: int(env.PORT, 3000),
    databaseFile: env.DATABASE_FILE || 'data/gridpulse.db',
    // Set → PostgreSQL (see server/store/index.js); unset → SQLite at databaseFile.
    databaseUrl: env.DATABASE_URL || undefined,
    demo,
    demoSpeed,
    dataSource,
    ukApiUrl: env.UK_API_URL || undefined,
    simSeed: int(env.SIM_SEED, 7),
    // In the demo the clock runs DEMO_SPEED times faster, so poll that much more often (never under 2 s).
    pollIntervalMs: demo ? Math.max(2000, Math.round(basePoll / demoSpeed)) : Math.max(30_000, basePoll),
    engineIntervalMs: demo ? Math.max(1000, Math.round(30_000 / demoSpeed)) : 30_000,
    apiRateLimit: Math.max(1, int(env.API_RATE_LIMIT, 60)),
    vapidPublicKey: env.VAPID_PUBLIC_KEY || undefined,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY || undefined,
    vapidSubject: env.VAPID_SUBJECT || 'mailto:gridpulse@example.com',
    webhookAllowPrivate: flag(env.WEBHOOK_ALLOW_PRIVATE),
    trustProxy: flag(env.TRUST_PROXY),
    historyDays: 30,
  };
}
