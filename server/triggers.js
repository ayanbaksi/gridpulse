// Rules shared by in-app alerts and webhooks: "intensity dropped below X" and "today's
// greenest window has started". Each evaluation takes the rule's saved state and returns
// the new state, plus an event when the rule fires. Both rules are edge-triggered, so a
// region sitting below a threshold for six hours fires once, not seventy-two times.
import { greenestWindows, londonDay, valueOf } from './scheduler.js';

export const TRIGGER_TYPES = ['intensity_below', 'green_window_started'];

/**
 * @param rule   { type, threshold?, windowHours? }
 * @param region a RegionSnapshot ({ current, forecast })
 * @param state  what the previous evaluation returned ({} the first time)
 * @returns { state, event: null | { type, data } }
 */
export function evaluateTrigger(rule, region, state = {}, now) {
  if (!region?.current) return { state, event: null };
  const intensity = valueOf(region.current);

  if (rule.type === 'intensity_below') {
    const below = intensity < rule.threshold;
    const armed = state.below === false; // only a crossing fires; the first look just records where we are
    const next = { below, lastIntensity: intensity };
    if (below && armed) {
      return {
        state: next,
        event: { type: 'intensity_below', data: { intensity, threshold: rule.threshold, index: region.current.index, period: { from: region.current.from, to: region.current.to } } },
      };
    }
    return { state: next, event: null };
  }

  if (rule.type === 'green_window_started') {
    const hours = rule.windowHours ?? 2;
    const day = londonDay(now);
    const today = region.forecast.filter((p) => p.from < day.end);
    const best = greenestWindows(today, { hours, count: 1, now })[0] ?? null;
    const next = { ...state, day: day.key, upcoming: best && best.from > now ? best : null };
    if (state.firedDay === day.key || !best || best.from > now) return { state: next, event: null };
    return {
      state: { ...next, firedDay: day.key, upcoming: null },
      event: { type: 'green_window_started', data: { window: { from: now, to: best.to, hours, average: best.average, index: best.index }, intensity } },
    };
  }

  throw new Error(`Unknown trigger type ${rule.type}`);
}
