// The server's idea of "now". Normally the wall clock; in demo mode it can run faster so
// the "now" marker, job slots and alerts visibly move.
export const realClock = { now: () => Date.now(), speed: 1 };

export function createDemoClock({ speed = 1, start = Date.now(), realNow = () => Date.now() } = {}) {
  const realStart = realNow();
  return { speed, now: () => Math.round(start + (realNow() - realStart) * speed) };
}
