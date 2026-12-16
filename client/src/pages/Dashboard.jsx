import { Link } from 'react-router-dom';
import { FUELS } from '../../../shared/intensity.js';
import { fmtDuration, fmtTime, fmtWhen } from '../../../shared/format.js';
import { useLive, useNow } from '../lib/live.jsx';
import { useDocumentTitle } from '../lib/hooks.js';
import { ChartCard, ErrorNote, IndexBadge, Loading, RegionSelect, SimTag, Stat } from '../components/ui.jsx';
import { ForecastChart, ForecastTable, MixBar, RankedBars } from '../components/charts.jsx';

export default function Dashboard() {
  useDocumentTitle('Now');
  const { state, staleState, stateError, regionId, setRegionId } = useLive();
  const now = useNow(1000);
  const s = state ?? staleState;

  return (
    <div className="page">
      <div className="page__head">
        <div>
          <p className="eyebrow">{s ? s.region.name : 'Great Britain'} · carbon intensity</p>
          <h1 className="title">How clean is the grid right now?</h1>
        </div>
        <RegionSelect value={regionId} onChange={setRegionId} compact />
      </div>
      {!s && !stateError && <Loading label="Fetching the latest reading" />}
      <ErrorNote error={!s ? stateError : null} />
      {s && <DashboardBody s={s} now={now} stale={!state} />}
    </div>
  );
}

function DashboardBody({ s, now, stale }) {
  const best = s.windows.length ? [...s.windows].sort((a, b) => a.average - b.average)[0] : null;
  const cur = s.current.intensity;
  const cleaner = best ? Math.round(((cur - best.average) / cur) * 100) : 0;
  const mixItems = s.mix
    .filter((m) => m.perc > 0)
    .map((m) => ({ key: m.fuel, label: FUELS[m.fuel]?.label ?? m.fuel, value: m.perc, extra: FUELS[m.fuel]?.lowCarbon ? 'low-carbon' : '' }));
  const bands = s.windows.map((w) => ({ from: w.from, to: w.to, label: `${Math.round(w.average)} g`, tone: 'green' }));

  return (
    <div className={`grid-dash ${stale ? 'is-dimmed' : ''}`}>
      <section className="card hero" aria-labelledby="now-h">
        <div className="hero__top">
          <h2 id="now-h" className="card__title">
            Now in {s.region.name}
          </h2>
          <SimTag show={s.simulated} />
        </div>
        <div className="hero__figure">
          <span className="hero__value">{Math.round(cur)}</span>
          <span className="hero__unit">gCO2/kWh</span>
        </div>
        <div className="hero__meta">
          <IndexBadge index={s.current.index} size="lg" />
          <span className="muted">
            {fmtTime(s.current.from)}–{fmtTime(s.current.to)} · {s.current.actual !== null ? 'measured' : 'forecast'}
          </span>
        </div>
        <div className="hero__stats">
          {s.extremes.min && <Stat label="Lowest, next 24 h" value={Math.round(s.extremes.min.intensity)} unit="g" note={fmtWhen(s.extremes.min.from, now)} />}
          {s.extremes.max && <Stat label="Highest, next 24 h" value={Math.round(s.extremes.max.intensity)} unit="g" note={fmtWhen(s.extremes.max.from, now)} />}
          <Stat label="Low-carbon share" value={Math.round(s.lowCarbon)} unit="%" note="wind, solar, nuclear, hydro, biomass" />
        </div>
        <p className="hero__updated muted">Updated {fmtTime(s.updatedAt)} UK time · refreshes on its own</p>
      </section>

      <section className="card advice" aria-labelledby="advice-h">
        <h2 id="advice-h" className="card__title">
          Best time to run something
        </h2>
        {best ? (
          <>
            <p className="advice__when">
              {best.from <= now + 60_000 ? 'Right now' : fmtWhen(best.from, now)}
              <span className="advice__to"> to {fmtTime(best.to)}</span>
            </p>
            <p className="advice__detail">
              The greenest {s.windowHours} hours in the forecast average <strong>{Math.round(best.average)} g</strong>
              {cleaner > 0 ? (
                <>
                  , <strong>{cleaner}% cleaner</strong> than now
                </>
              ) : (
                ', about the same as now'
              )}
              {best.from > now ? `. That is ${fmtDuration(best.from - now)} away.` : '.'}
            </p>
            <h3 className="mini-h">Greenest {s.windowHours}-hour windows ahead</h3>
            <ul className="windows">
              {s.windows.map((w) => (
                <li key={w.from}>
                  <span>
                    {fmtWhen(w.from, now)}–{fmtTime(w.to)}
                  </span>
                  <span>{Math.round(w.average)} g</span>
                </li>
              ))}
            </ul>
            <div className="advice__actions">
              <Link className="btn btn--primary" to="/plan">
                Plan a job
              </Link>
              <Link className="btn btn--ghost" to="/alerts">
                Tell me when it starts
              </Link>
            </div>
          </>
        ) : (
          <p className="muted">No forecast windows yet.</p>
        )}
      </section>

      <ChartCard
        className="span-2"
        title="Next 48 hours"
        subtitle={`Every 30 minutes, UK time. Shaded: the ${s.windowHours}-hour windows with the lowest average.`}
        simulated={s.simulated}
        table={<ForecastTable periods={s.forecast} now={now} />}
        legend={
          <>
            <span className="key">
              <span className="key__line" /> Carbon intensity, gCO2/kWh
            </span>
            <span className="key">
              <span className="key__band" /> Greenest {s.windowHours} h windows (average shown above)
            </span>
            <span className="key">
              <span className="key__ref" /> Now
            </span>
          </>
        }
      >
        <ForecastChart periods={s.forecast} now={now} bands={bands} simulated={s.simulated} ariaLabel={`48-hour carbon intensity forecast for ${s.region.name}`} />
      </ChartCard>

      <ChartCard
        className="span-2"
        title="Generation mix"
        subtitle={`Where ${s.region.name}'s electricity comes from in this half hour.`}
        simulated={s.simulated}
        table={
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Fuel</th>
                <th scope="col" className="num">
                  Share
                </th>
                <th scope="col">Low-carbon</th>
              </tr>
            </thead>
            <tbody>
              {s.mix.map((m) => (
                <tr key={m.fuel}>
                  <td>{FUELS[m.fuel]?.label ?? m.fuel}</td>
                  <td className="num">{m.perc}%</td>
                  <td>{FUELS[m.fuel]?.lowCarbon ? 'yes' : 'no'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        }
      >
        <div className="mix">
          <MixBar groups={s.mixGroups} />
          <RankedBars items={mixItems} max={100} format={(v) => v.toFixed(1)} unit="%" />
        </div>
      </ChartCard>
    </div>
  );
}
