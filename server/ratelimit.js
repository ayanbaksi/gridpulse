// A small sliding-window limiter keyed by anything (an API key id, an IP).

export function createLimiter({ windowMs, max, now: clockNow = () => Date.now() }) {
  const hits = new Map();
  let lastSweep = clockNow();
  return {
    windowMs,
    max,
    /** Records a hit. Returns { allowed, limit, remaining, resetMs }. */
    take(key, now = clockNow()) {
      if (now - lastSweep > windowMs * 4) {
        for (const [k, list] of hits) if (!list.length || now - list[list.length - 1] > windowMs) hits.delete(k);
        lastSweep = now;
      }
      const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      const resetMs = list.length ? Math.max(0, list[0] + windowMs - now) : windowMs;
      if (list.length >= max) {
        hits.set(key, list);
        return { allowed: false, limit: max, remaining: 0, resetMs };
      }
      list.push(now);
      hits.set(key, list);
      return { allowed: true, limit: max, remaining: max - list.length, resetMs: Math.max(0, list[0] + windowMs - now) };
    },
    reset() {
      hits.clear();
    },
  };
}
