# Data providers

A provider turns some grid operator's feed into one normalised **snapshot**. The poller
(`server/poller.js`) is the only caller, so a provider never has to think about caching,
clients or Socket.IO. Adding a grid means writing one file that implements this shape.

```ts
type Period = {
  from: number;            // ms since epoch, start of a 30-minute settlement period
  to: number;
  forecast: number | null; // gCO2/kWh
  actual: number | null;   // gCO2/kWh, null until measured (always null for regional UK data)
  index: 'very low' | 'low' | 'moderate' | 'high' | 'very high';
};

type RegionSnapshot = {
  id: number;              // 0 = the whole grid, 1-14 = GB DNO regions (see shared/regions.js)
  current: Period;         // the period containing `now`
  forecast: Period[];      // from the current period, up to 48 hours ahead
  mix: { fuel: string; perc: number }[]; // generation mix for the current period
};

type Snapshot = {
  source: string;          // 'uk' | 'simulated' | ...
  simulated: boolean;      // true for anything that is not measured or forecast by the grid operator
  fetchedAt: number;
  regions: Record<number, RegionSnapshot>;
};

interface Provider {
  name: string;
  label: string;           // shown in the UI and the README attribution
  simulated: boolean;
  fetchSnapshot({ now }: { now: number }): Promise<Snapshot>;
  // Optional: past periods for one region, used to backfill history on first start.
  history?(regionId: number, from: number, to: number): Promise<Period[]>;
}
```

- `ukCarbon.js` reads the National Grid ESO Carbon Intensity API (Great Britain). It takes an
  injectable `fetch`, so tests run against hand-written fixtures in `test/fixtures/`.
- `simulated.js` produces deterministic, seeded curves for demos, screenshots and as the
  fallback when the upstream API is unreachable. Its data is always labelled as simulated.
