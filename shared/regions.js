// The 14 DNO (distribution network operator) regions of Great Britain plus the national
// view. Ids 1-14 match the Carbon Intensity API's `regionid`; 0 is our id for the whole of
// Great Britain (the API uses its national endpoints for it, and regionid 18 in /regional).
// `tile` places each region on a small cartogram grid (column, row), roughly where it sits.

export const REGIONS = [
  { id: 0, slug: 'gb', name: 'Great Britain', short: 'GB', dno: 'National', tile: null },
  { id: 1, slug: 'north-scotland', name: 'North Scotland', short: 'N Scot', dno: 'SSEN', tile: [2, 0] },
  { id: 2, slug: 'south-scotland', name: 'South Scotland', short: 'S Scot', dno: 'SP Energy Networks', tile: [2, 1] },
  { id: 3, slug: 'north-west-england', name: 'North West England', short: 'NW Eng', dno: 'Electricity North West', tile: [2, 2] },
  { id: 4, slug: 'north-east-england', name: 'North East England', short: 'NE Eng', dno: 'Northern Powergrid', tile: [3, 2] },
  { id: 5, slug: 'yorkshire', name: 'Yorkshire', short: 'Yorks', dno: 'Northern Powergrid', tile: [3, 3] },
  { id: 6, slug: 'north-wales-merseyside', name: 'North Wales & Merseyside', short: 'N Wales', dno: 'SP Energy Networks', tile: [1, 3] },
  { id: 7, slug: 'south-wales', name: 'South Wales', short: 'S Wales', dno: 'National Grid Electricity Distribution', tile: [1, 4] },
  { id: 8, slug: 'west-midlands', name: 'West Midlands', short: 'W Mids', dno: 'National Grid Electricity Distribution', tile: [2, 3] },
  { id: 9, slug: 'east-midlands', name: 'East Midlands', short: 'E Mids', dno: 'National Grid Electricity Distribution', tile: [2, 4] },
  { id: 10, slug: 'east-england', name: 'East England', short: 'E Eng', dno: 'UK Power Networks', tile: [3, 4] },
  { id: 11, slug: 'south-west-england', name: 'South West England', short: 'SW Eng', dno: 'National Grid Electricity Distribution', tile: [0, 5] },
  { id: 12, slug: 'south-england', name: 'South England', short: 'S Eng', dno: 'SSEN', tile: [1, 5] },
  { id: 13, slug: 'london', name: 'London', short: 'London', dno: 'UK Power Networks', tile: [2, 5] },
  { id: 14, slug: 'south-east-england', name: 'South East England', short: 'SE Eng', dno: 'UK Power Networks', tile: [3, 5] },
];

export const REGION_IDS = REGIONS.map((r) => r.id);
const byId = new Map(REGIONS.map((r) => [r.id, r]));
const bySlug = new Map(REGIONS.map((r) => [r.slug, r]));

export const getRegion = (id) => byId.get(Number(id)) ?? null;

/** Accepts an id (0-14, as number or string), a slug ("london") or a name; null when unknown. */
export function resolveRegion(value) {
  if (value === undefined || value === null || value === '') return byId.get(0);
  const text = String(value).trim().toLowerCase();
  if (/^\d+$/.test(text)) return byId.get(Number(text)) ?? null;
  if (text === 'national' || text === 'great-britain') return byId.get(0);
  return bySlug.get(text) ?? REGIONS.find((r) => r.name.toLowerCase() === text) ?? null;
}
