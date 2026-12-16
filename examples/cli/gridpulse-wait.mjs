#!/usr/bin/env node
// gridpulse-wait: ask GridPulse for the greenest window, sleep until it starts, then exit 0.
// Chain it before anything heavy:   npx ./examples/cli --hours 1 --within 8 && npm run build:all
//
// Needs GRIDPULSE_KEY (an API key from the Developers page) and GRIDPULSE_URL (your server).
// No dependencies: Node 18+ has fetch built in.
import { parseArgs } from 'node:util';

const { values: opts } = parseArgs({
  options: {
    hours: { type: 'string', default: '1' },
    within: { type: 'string', default: '12' },
    region: { type: 'string', default: 'gb' },
    'max-intensity': { type: 'string' },
    'max-wait': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (opts.help) {
  console.log(`Usage: gridpulse-wait [options]

  --hours <n>          How long the job runs (default 1)
  --within <n>         It must finish within this many hours (default 12)
  --region <slug|id>   GB region, e.g. london, north-scotland, 13 (default gb)
  --max-intensity <g>  Start straight away if the grid is already below this
  --max-wait <hours>   Never wait longer than this
  --dry-run            Print the plan and exit without waiting

Environment: GRIDPULSE_URL (default http://localhost:3000), GRIDPULSE_KEY (required)`);
  process.exit(0);
}

const base = (process.env.GRIDPULSE_URL || 'http://localhost:3000').replace(/\/$/, '');
const key = process.env.GRIDPULSE_KEY;
if (!key) {
  console.error('gridpulse-wait: set GRIDPULSE_KEY to an API key from the Developers page.');
  process.exit(2);
}

async function get(path) {
  const res = await fetch(base + path, { headers: { authorization: `Bearer ${key}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${body.message ?? res.statusText}`);
  return body;
}

const fmt = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
const region = encodeURIComponent(opts.region);

try {
  if (opts['max-intensity']) {
    const now = await get(`/api/v1/now?region=${region}`);
    const g = now.data.period.intensity;
    if (g <= Number(opts['max-intensity'])) {
      console.log(`gridpulse-wait: ${now.data.region.name} is at ${g} gCO2/kWh, under ${opts['max-intensity']}. Go.`);
      process.exit(0);
    }
  }
  const { data, meta } = await get(`/api/v1/best-window?hours=${opts.hours}&within=${opts.within}&region=${region}`);
  let waitMs = data.waitMinutes * 60_000;
  if (opts['max-wait']) waitMs = Math.min(waitMs, Number(opts['max-wait']) * 3600_000);
  const label = meta.simulated ? ' (simulated data)' : '';
  console.log(
    `gridpulse-wait: greenest ${opts.hours} h in ${data.region.name}${label} starts ${fmt(data.window.from)} at ~${data.window.average} g/kWh ` +
      `vs ${data.startNow.average} g/kWh now (${data.savingPercent}% less). Waiting ${Math.round(waitMs / 60_000)} min.`,
  );
  if (opts['dry-run'] || waitMs <= 0) process.exit(0);
  await new Promise((r) => setTimeout(r, waitMs));
  console.log('gridpulse-wait: window open. Go.');
} catch (err) {
  // Never block the real work because the scheduler is unreachable.
  console.error(`gridpulse-wait: ${err.message}. Running now instead.`);
}
