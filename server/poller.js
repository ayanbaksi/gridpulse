// One poller for the whole server. Browsers never trigger an upstream request: they read
// the cached snapshot over HTTP or get it pushed over Socket.IO. On upstream errors the
// poller backs off exponentially and, if a fallback provider is configured, serves its
// (clearly labelled) simulated data until the upstream recovers.
import { createHash } from 'node:crypto';

/** A fingerprint of everything a client would see, so unchanged polls are not re-broadcast. */
export function fingerprint(snapshot) {
  const h = createHash('sha1');
  h.update(snapshot.source);
  for (const r of Object.values(snapshot.regions)) {
    h.update(`|${r.id}:${r.current.from}:${r.current.forecast}:${r.current.actual}`);
    for (const p of r.forecast) h.update(`,${p.from}:${p.forecast}:${p.actual}`);
    for (const m of r.mix) h.update(`;${m.fuel}:${m.perc}`);
  }
  return h.digest('hex');
}

export function createPoller({
  provider,
  fallback = null,
  store = null,
  clock = { now: () => Date.now() },
  intervalMs = 5 * 60_000,
  maxBackoffMs = 60 * 60_000,
  onSnapshot = () => {},
  onTick = () => {},
  logger = console,
  timers = { setTimeout, clearTimeout },
}) {
  const state = {
    snapshot: null,
    fingerprint: null,
    failures: 0,
    nextUpstreamAt: 0,
    lastSuccessAt: null,
    lastAttemptAt: null,
    lastError: null,
    usingFallback: false,
    polls: 0,
  };
  let timer = null;
  let running = false;
  let inFlight = null;

  const backoffMs = () => Math.min(maxBackoffMs, intervalMs * 2 ** Math.max(0, state.failures - 1));

  async function storeHistory(snapshot) {
    if (!store) return;
    for (const r of Object.values(snapshot.regions)) await store.upsertReadings(r.id, [r.current], snapshot.source);
  }

  async function poll() {
    const now = clock.now();
    state.polls++;
    let snapshot = null;
    if (now >= state.nextUpstreamAt) {
      state.lastAttemptAt = now;
      try {
        snapshot = await provider.fetchSnapshot({ now });
        state.failures = 0;
        state.nextUpstreamAt = 0;
        state.lastSuccessAt = now;
        state.lastError = null;
        state.usingFallback = false;
      } catch (err) {
        state.failures++;
        state.lastError = err.message;
        state.nextUpstreamAt = now + backoffMs();
        logger.warn?.(`[poller] ${provider.name} failed (${state.failures} in a row), next try in ${Math.round(backoffMs() / 1000)} s: ${err.message}`);
      }
    }
    if (!snapshot && fallback && (state.usingFallback || state.failures > 0 || !state.snapshot)) {
      snapshot = { ...(await fallback.fetchSnapshot({ now })), fallback: true };
      state.usingFallback = true;
    }
    if (!snapshot) {
      onTick(state.snapshot, { changed: false });
      return { changed: false };
    }
    const fp = fingerprint(snapshot);
    const changed = fp !== state.fingerprint;
    state.snapshot = snapshot;
    state.fingerprint = fp;
    await storeHistory(snapshot);
    if (changed) await onSnapshot(snapshot);
    await onTick(snapshot, { changed });
    return { changed };
  }

  function schedule() {
    if (!running) return;
    // While backing off, keep ticking at the normal interval (the fallback and job timers need
    // fresh data) but only call the upstream once its back-off has passed.
    timer = timers.setTimeout(async () => {
      await tick();
      schedule();
    }, intervalMs);
    timer?.unref?.();
  }

  /** Run one poll now. Concurrent calls share the poll in flight. */
  async function tick() {
    if (inFlight) return inFlight;
    inFlight = poll()
      .catch((err) => {
        logger.error?.('[poller] tick failed', err);
        return { changed: false, error: err };
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  return {
    async start() {
      if (running) return;
      running = true;
      await tick();
      schedule();
    },
    stop() {
      running = false;
      if (timer) timers.clearTimeout(timer);
      timer = null;
    },
    tick,
    latest: () => state.snapshot,
    status() {
      const snap = state.snapshot;
      return {
        provider: provider.name,
        source: snap?.source ?? null,
        simulated: Boolean(snap?.simulated),
        fallback: state.usingFallback,
        failures: state.failures,
        lastError: state.lastError,
        lastSuccessAt: state.lastSuccessAt,
        lastAttemptAt: state.lastAttemptAt,
        nextUpstreamAt: state.nextUpstreamAt || null,
        updatedAt: snap?.fetchedAt ?? null,
        polls: state.polls,
        intervalMs,
      };
    },
    backoffMs,
  };
}
