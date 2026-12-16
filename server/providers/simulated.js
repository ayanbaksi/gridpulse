// A deterministic, seeded simulation of Great Britain's grid, for demos, screenshots, tests
// and as the fallback when the real API can't be reached. Every number it produces is
// labelled "Simulated data" in the UI. It is not a forecast of anything real.
//
// The model, per 30-minute period:
//   demand  = a daily shape (night trough, morning ramp, evening peak) + a winter lift
//   wind    = smooth seeded noise over hours and days (calm spells and windy fronts)
//   solar   = a bell curve between sunrise and sunset for the day of the year × cloud cover
//   nuclear, biomass, hydro and imports are roughly flat; gas fills whatever is left
// Intensity is the mix weighted by typical carbon factors. Regions reweight the mix
// (Scotland leans on wind and hydro, South Wales on gas) and renormalise.
import { REGIONS } from '../../shared/regions.js';
import { HALF_HOUR, floorToPeriod, indexFor } from '../../shared/intensity.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** gCO2/kWh per fuel, close to the factors in the Carbon Intensity API methodology. */
export const CARBON_FACTORS = { gas: 394, coal: 937, biomass: 120, imports: 210, other: 300, nuclear: 0, wind: 0, solar: 0, hydro: 0 };

/** How each region leans relative to the national mix (multipliers before renormalising). */
const REGION_WEIGHTS = {
  1: { wind: 3.2, hydro: 6, gas: 0.12, nuclear: 0.6, imports: 0.2, solar: 0.3, biomass: 0.4 },
  2: { wind: 2.4, hydro: 2, gas: 0.3, nuclear: 1.6, imports: 0.3, solar: 0.4 },
  3: { wind: 1.1, gas: 0.85, nuclear: 1.3, solar: 0.7 },
  4: { wind: 1.4, gas: 0.7, nuclear: 1.2, solar: 0.6 },
  5: { wind: 0.9, gas: 1.15, biomass: 2.2, solar: 0.8 },
  6: { wind: 1.3, gas: 1.0, nuclear: 0.5, imports: 1.4 },
  7: { wind: 0.8, gas: 1.55, solar: 1.1, nuclear: 0.3 },
  8: { wind: 0.75, gas: 1.25, solar: 1.0, nuclear: 0.8 },
  9: { wind: 0.85, gas: 1.2, solar: 1.1, biomass: 1.2 },
  10: { wind: 1.35, gas: 0.85, solar: 1.4, nuclear: 1.2 },
  11: { wind: 0.9, gas: 1.0, solar: 1.6, nuclear: 0.9 },
  12: { wind: 0.85, gas: 1.15, solar: 1.4, imports: 1.3 },
  13: { wind: 0.7, gas: 1.3, solar: 0.9, imports: 1.6, nuclear: 0.6 },
  14: { wind: 1.1, gas: 1.0, solar: 1.3, imports: 1.8, nuclear: 1.1 },
};

// ---- deterministic noise ----------------------------------------------------------

/** 32-bit integer hash of the seed and any integers → [0, 1). */
export function hash01(seed, ...parts) {
  let h = 2166136261 ^ seed;
  for (const p of parts) {
    h = Math.imul(h ^ (p | 0), 16777619);
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995);
    h ^= h >>> 15;
  }
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise: hashed knots every `stepMs`, cosine-interpolated. */
function smooth(seed, channel, t, stepMs) {
  const k = Math.floor(t / stepMs);
  const f = (t - k * stepMs) / stepMs;
  const a = hash01(seed, channel, k);
  const b = hash01(seed, channel, k + 1);
  const w = (1 - Math.cos(f * Math.PI)) / 2;
  return a * (1 - w) + b * w;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const bump = (x, centre, width) => Math.exp(-(((x - centre) / width) ** 2));

// ---- the model ------------------------------------------------------------------------

/** UK local hour (approximate: GMT in winter, BST from late March to late October). */
function ukHour(t) {
  const d = new Date(t);
  const month = d.getUTCMonth();
  const bst = month > 2 && month < 10;
  return (d.getUTCHours() + d.getUTCMinutes() / 60 + (bst ? 1 : 0)) % 24;
}
const dayOfYear = (t) => Math.floor((t - Date.UTC(new Date(t).getUTCFullYear(), 0, 1)) / DAY);

/** National generation in GW for the period starting at `t`. */
export function nationalGeneration(seed, t) {
  const hour = ukHour(t);
  const doy = dayOfYear(t);
  const winter = (Math.cos((2 * Math.PI * (doy - 15)) / 365) + 1) / 2; // 1 mid-January, 0 mid-July

  const shape = 0.45 + 0.2 * bump(hour, 8.5, 2.2) + 0.12 * bump(hour, 13, 3) + 0.32 * bump(hour, 18, 1.8) - 0.12 * bump(hour, 4, 2.5);
  const demand = 12 + 24 * shape + 5 * winter + 1.5 * (smooth(seed, 1, t, 12 * HOUR) - 0.5);

  // Wind: slow weather systems (2.5 days) with faster gusts (5 hours) on top.
  const weather = smooth(seed, 2, t, 60 * HOUR);
  const gust = smooth(seed, 3, t, 5 * HOUR);
  const windCf = clamp(0.06 + 0.7 * weather ** 1.4 + 0.18 * (gust - 0.5) + 0.12 * winter, 0.03, 0.88);
  const wind = 26 * windCf;

  // Solar: day length swings about ±4.3 hours around 12 through the year.
  const dayLen = 12 + 4.3 * Math.cos((2 * Math.PI * (doy - 172)) / 365);
  const sunrise = 12.4 - dayLen / 2;
  const sun = hour > sunrise && hour < sunrise + dayLen ? Math.sin((Math.PI * (hour - sunrise)) / dayLen) ** 1.4 : 0;
  const cloud = 0.35 + 0.65 * smooth(seed, 4, t, 9 * HOUR);
  const solar = 17 * (1 - 0.55 * winter) * sun * cloud;

  const nuclear = 4.6 + 0.3 * (hash01(seed, 5, Math.floor(t / (7 * DAY))) - 0.5);
  const biomass = 1.4 + 1.6 * clamp(shape - 0.5, 0, 1);
  const hydro = 0.35 + 0.25 * weather;
  const imports = clamp(3.2 + 3 * (smooth(seed, 6, t, 20 * HOUR) - 0.4) + 1.5 * (1 - windCf), 0.5, 7.5);
  const other = 0.25;

  let usedWind = wind;
  let gas = demand - (wind + solar + nuclear + biomass + hydro + imports + other);
  const gasFloor = 1.2 + 1.5 * winter; // some gas always runs for stability
  if (gas < gasFloor) {
    usedWind = Math.max(0, wind - (gasFloor - gas)); // curtail wind instead of going below the floor
    gas = gasFloor;
  }
  const coal = 0; // GB's last coal plant closed in 2024
  return { wind: usedWind, solar, nuclear, gas, coal, biomass, hydro, imports, other };
}

function toMix(gw, weights = {}) {
  const weighted = Object.entries(gw).map(([fuel, v]) => [fuel, v * (weights[fuel] ?? 1)]);
  const total = weighted.reduce((s, [, v]) => s + v, 0);
  return weighted.map(([fuel, v]) => ({ fuel, perc: Math.round((1000 * v) / total) / 10 }));
}

const intensityOf = (mix) => mix.reduce((s, { fuel, perc }) => s + (perc / 100) * CARBON_FACTORS[fuel], 0);

export function createSimulatedProvider({ seed = 7 } = {}) {
  const truthCache = new Map();

  /** The "true" mix and intensity for one region and period. */
  function truth(regionId, t) {
    const key = `${regionId}:${t}`;
    let hit = truthCache.get(key);
    if (!hit) {
      const mix = toMix(nationalGeneration(seed, t), REGION_WEIGHTS[regionId]);
      const regional = regionId === 0 ? 1 : 0.94 + 0.12 * smooth(seed, 100 + regionId, t, 8 * HOUR);
      hit = { mix, intensity: Math.max(0, Math.round(intensityOf(mix) * regional)) };
      if (truthCache.size > 50_000) truthCache.clear();
      truthCache.set(key, hit);
    }
    return hit;
  }

  /** A forecast issued at `issuedAt` for period `t`: the truth plus an error that grows with lead time.
   * Forecast runs are issued every three hours, so the forecast shifts as time passes. */
  function forecastFor(regionId, t, issuedAt) {
    const run = Math.floor(issuedAt / (3 * HOUR));
    const leadDays = Math.max(0, (t - issuedAt) / DAY);
    const spread = 0.04 + 0.1 * Math.min(leadDays, 2);
    const err = (hash01(seed, 200 + regionId, run, Math.floor(t / (4 * HOUR))) - 0.5) * 2 * spread;
    return Math.max(0, Math.round(truth(regionId, t).intensity * (1 + err)));
  }

  function period(regionId, from, now) {
    const { intensity } = truth(regionId, from);
    const isPast = from + HALF_HOUR <= now;
    const isCurrent = from <= now && now < from + HALF_HOUR;
    const forecast = forecastFor(regionId, from, isPast || isCurrent ? from - DAY : now);
    const actual = isPast || isCurrent ? intensity : null;
    return { from, to: from + HALF_HOUR, forecast, actual, index: indexFor(actual ?? forecast) };
  }

  return {
    name: 'simulated',
    label: 'GridPulse simulator',
    simulated: true,
    seed,
    truth,

    async fetchSnapshot({ now = Date.now() } = {}) {
      const start = floorToPeriod(now);
      const regions = {};
      for (const { id } of REGIONS) {
        const forecast = [];
        for (let i = 0; i < 96; i++) forecast.push(period(id, start + i * HALF_HOUR, now));
        regions[id] = { id, current: forecast[0], forecast, mix: truth(id, start).mix };
      }
      return { source: 'simulated', simulated: true, fetchedAt: now, regions };
    },

    async history(regionId, from, to) {
      const out = [];
      for (let t = floorToPeriod(from); t < to; t += HALF_HOUR) {
        const { intensity } = truth(regionId, t);
        out.push({ from: t, to: t + HALF_HOUR, forecast: forecastFor(regionId, t, t - DAY), actual: intensity, index: indexFor(intensity) });
      }
      return out;
    },
  };
}
