import { useState } from 'react';
import { fmtDay, fmtShortDay } from '../../../shared/format.js';
import { api } from '../lib/api.js';
import { useLive } from '../lib/live.jsx';
import { useDocumentTitle, useLoader, useTheme } from '../lib/hooks.js';
import { ChartCard, ErrorNote, Loading, RegionSelect, Segmented, Stat } from '../components/ui.jsx';
import { ColumnChart, Heatmap, RampLegend } from '../components/charts.jsx';

const hourLabel = (h) => `${String(h).padStart(2, '0')}:00`;

export default function History() {
  useDocumentTitle('History');
  const { regionId, setRegionId } = useLive();
  const [theme] = useTheme();
  const [days, setDays] = useState(30);
  const { data, error, loading, reload } = useLoader(() => api('GET', `/api/history?region=${regionId}&days=${days}`), [regionId, days]);
  const simulated = data ? data.simulatedShare > 0 : false;

  return (
    <div className="page">
      <div className="page__head">
        <div>
          <p className="eyebrow">History · {data?.region.name ?? '…'}</p>
          <h1 className="title">The last {days} days</h1>
          <p className="lede">Every half hour GridPulse has seen, as daily averages and as an hour-by-day heatmap. The pattern tells you which hours are usually clean.</p>
        </div>
        <div className="row">
          <RegionSelect value={regionId} onChange={setRegionId} compact />
          <Segmented label="Days" value={days} onChange={setDays} options={[7, 14, 30].map((d) => ({ value: d, label: `${d} d` }))} />
          <a className="btn btn--ghost" href={`/api/history.csv?region=${regionId}&days=${days}`} download>
            Download CSV
          </a>
        </div>
      </div>
      {loading && !data && <Loading label="Loading history" />}
      <ErrorNote error={error} onRetry={reload} />
      {data && data.count === 0 && <div className="card"><p className="muted">No history stored for this region yet. GridPulse records a reading every poll, so this fills up over the coming days.</p></div>}
      {data && data.count > 0 && (
        <div className={`grid-history ${loading ? 'is-dimmed' : ''}`}>
          <div className="kpis span-3">
            <Stat label={`${days}-day average`} value={Math.round(data.average)} unit="g/kWh" />
            <Stat label="Cleanest day" value={Math.round(data.cleanestDay.average)} unit="g" note={fmtDay(data.cleanestDay.start + 12 * 3600_000)} />
            <Stat label="Dirtiest day" value={Math.round(data.dirtiestDay.average)} unit="g" note={fmtDay(data.dirtiestDay.start + 12 * 3600_000)} />
            <Stat label="Usually cleanest" value={hourLabel(data.bestHours[0].hour)} note={`${Math.round(data.bestHours[0].average)} g on average`} tone="good" />
            <Stat label="Usually dirtiest" value={hourLabel(data.worstHours[0].hour)} note={`${Math.round(data.worstHours[0].average)} g on average`} />
          </div>
          <ChartCard
            className="span-3"
            title="Daily average"
            subtitle="gCO2/kWh, UK days. The dashed line is the period's average."
            simulated={simulated}
            table={
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    <th scope="col" className="num">Average</th>
                    <th scope="col" className="num">Lowest</th>
                    <th scope="col" className="num">Highest</th>
                  </tr>
                </thead>
                <tbody>
                  {data.daily.map((d) => (
                    <tr key={d.day}>
                      <td>{fmtDay(d.start + 12 * 3600_000)}</td>
                      <td className="num">{d.average === null ? '–' : Math.round(d.average)}</td>
                      <td className="num">{d.min ?? '–'}</td>
                      <td className="num">{d.max ?? '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            }
          >
            <ColumnChart
              data={data.daily.map((d) => ({ key: d.day, label: fmtShortDay(d.start + 12 * 3600_000), value: d.average, detail: `${fmtDay(d.start + 12 * 3600_000)} · range ${d.min ?? '–'}–${d.max ?? '–'} g` }))}
              format={(v) => Math.round(v)}
              unit="gCO2/kWh"
              labelEvery={days > 14 ? 5 : days > 7 ? 2 : 1}
              refLine={{ value: data.average, label: `Average ${Math.round(data.average)} g` }}
              simulated={simulated}
              ariaLabel="Daily average carbon intensity. Arrow keys move between days."
            />
          </ChartCard>
          <ChartCard
            className="span-2"
            title="Hour by day"
            subtitle="Each cell is one hour's average. Look for the columns that stay pale."
            simulated={simulated}
            legend={<RampLegend theme={theme} />}
            table={
              <table className="table table--dense">
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    {Array.from({ length: 24 }, (_, h) => (
                      <th key={h} scope="col" className="num">
                        {String(h).padStart(2, '0')}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.heatmap.map((r) => (
                    <tr key={r.day}>
                      <td>{fmtShortDay(r.start + 12 * 3600_000)}</td>
                      {r.hours.map((v, h) => (
                        <td key={h} className="num">
                          {v === null ? '' : Math.round(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            }
          >
            <Heatmap rows={data.heatmap} theme={theme} simulated={simulated} />
          </ChartCard>
          <section className="card hours" aria-labelledby="hours-h">
            <h2 id="hours-h" className="card__title">
              Best and worst hours
            </h2>
            <p className="card__sub">Average by hour of day over {days} days.</p>
            <h3 className="mini-h">Cleanest</h3>
            <ol className="hourlist">
              {data.bestHours.map((h) => (
                <li key={h.hour}>
                  <span>{hourLabel(h.hour)}–{hourLabel((h.hour + 1) % 24)}</span>
                  <strong>{Math.round(h.average)} g</strong>
                </li>
              ))}
            </ol>
            <h3 className="mini-h">Dirtiest</h3>
            <ol className="hourlist">
              {data.worstHours.map((h) => (
                <li key={h.hour}>
                  <span>{hourLabel(h.hour)}–{hourLabel((h.hour + 1) % 24)}</span>
                  <strong>{Math.round(h.average)} g</strong>
                </li>
              ))}
            </ol>
            {simulated && <p className="hint">{Math.round(data.simulatedShare * 100)}% of these readings are simulated.</p>}
          </section>
        </div>
      )}
    </div>
  );
}
