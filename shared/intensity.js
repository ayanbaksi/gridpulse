// Carbon intensity helpers shared by the server and the browser.

/** Index bands in gCO2/kWh. The UK API returns its own index, which we keep when present;
 * these bands (close to the ones National Grid ESO publishes for recent years) label
 * simulated data and anything we compute ourselves, such as averages. */
export const INDEX_BANDS = [
  { index: 'very low', max: 40 },
  { index: 'low', max: 120 },
  { index: 'moderate', max: 200 },
  { index: 'high', max: 290 },
  { index: 'very high', max: Infinity },
];
export const INDEXES = INDEX_BANDS.map((b) => b.index);

export function indexFor(gPerKwh) {
  if (!Number.isFinite(gPerKwh)) return null;
  return INDEX_BANDS.find((b) => gPerKwh < b.max).index;
}

/** Fuels as the UK API names them, with our display label and the group used for the
 * six-part mix bar. Carbon factors (gCO2/kWh) are only used by the simulator. */
export const FUELS = {
  wind: { label: 'Wind', group: 'wind', lowCarbon: true },
  solar: { label: 'Solar', group: 'solar', lowCarbon: true },
  nuclear: { label: 'Nuclear', group: 'nuclear', lowCarbon: true },
  gas: { label: 'Gas', group: 'gas', lowCarbon: false },
  imports: { label: 'Imports', group: 'imports', lowCarbon: false },
  biomass: { label: 'Biomass', group: 'other', lowCarbon: true },
  hydro: { label: 'Hydro', group: 'other', lowCarbon: true },
  coal: { label: 'Coal', group: 'other', lowCarbon: false },
  other: { label: 'Other', group: 'other', lowCarbon: false },
};
export const MIX_GROUPS = ['wind', 'solar', 'nuclear', 'gas', 'imports', 'other'];
export const MIX_GROUP_LABELS = { wind: 'Wind', solar: 'Solar', nuclear: 'Nuclear', gas: 'Gas', imports: 'Imports', other: 'Other' };

/** Group a mix ([{ fuel, perc }]) into the six display groups, keeping the fixed order. */
export function groupMix(mix = []) {
  const totals = Object.fromEntries(MIX_GROUPS.map((g) => [g, 0]));
  for (const { fuel, perc } of mix) totals[FUELS[fuel]?.group ?? 'other'] += perc;
  return MIX_GROUPS.map((g) => ({ group: g, label: MIX_GROUP_LABELS[g], perc: Math.round(totals[g] * 10) / 10 }));
}

/** Share of the mix that is low-carbon (wind, solar, nuclear, hydro, biomass). */
export function lowCarbonShare(mix = []) {
  return Math.round(mix.reduce((s, m) => s + (FUELS[m.fuel]?.lowCarbon ? m.perc : 0), 0) * 10) / 10;
}

export const HALF_HOUR = 30 * 60 * 1000;
export const floorToPeriod = (ms) => Math.floor(ms / HALF_HOUR) * HALF_HOUR;
