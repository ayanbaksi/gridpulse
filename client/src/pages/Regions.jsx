import { useNavigate } from 'react-router-dom';
import { fmtTime, fmtWhen } from '../../../shared/format.js';
import { useLive, useNow } from '../lib/live.jsx';
import { useDocumentTitle, useTheme } from '../lib/hooks.js';
import { Cartogram, RampLegend, RankedBars } from '../components/charts.jsx';
import { ChartCard, IndexBadge, Loading } from '../components/ui.jsx';

export default function Regions() {
  useDocumentTitle('Regions');
  const { overview, regionId, setRegionId } = useLive();
  const [theme] = useTheme();
  const now = useNow(30_000);
  const navigate = useNavigate();
  if (!overview) return <div className="page"><Loading label="Loading regions" /></div>;

  const dno = overview.regions.filter((r) => r.id !== 0);
  const gb = overview.regions.find((r) => r.id === 0);
  const ranked = [...dno].sort((a, b) => a.intensity - b.intensity);
  const cleanest = ranked[0];
  const dirtiest = ranked.at(-1);
  const pick = (id) => {
    setRegionId(id);
    navigate('/');
  };
  const table = (
    <table className="table">
      <thead>
        <tr>
          <th scope="col">Region</th>
          <th scope="col" className="num">gCO2/kWh</th>
          <th scope="col">Index</th>
          <th scope="col" className="num">Low-carbon</th>
          <th scope="col">Greenest hour, next 24 h</th>
        </tr>
      </thead>
      <tbody>
        {[gb, ...ranked].filter(Boolean).map((r) => (
          <tr key={r.id}>
            <td>{r.name}</td>
            <td className="num">{r.intensity}</td>
            <td>{r.index}</td>
            <td className="num">{Math.round(r.lowCarbon)}%</td>
            <td>{r.bestHour ? `${fmtWhen(r.bestHour.from, now)} (${Math.round(r.bestHour.average)} g)` : '–'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="page">
      <div className="page__head">
        <div>
          <p className="eyebrow">14 regions of Great Britain · {fmtTime(overview.updatedAt)}</p>
          <h1 className="title">Same grid, very different air</h1>
          <p className="lede">
            Right now {cleanest.name} runs at <strong>{cleanest.intensity} g</strong> and {dirtiest.name} at <strong>{dirtiest.intensity} g</strong>: {dirtiest.intensity > 0 ? `${Math.round(dirtiest.intensity / Math.max(1, cleanest.intensity))}×` : ''} the carbon for the same kilowatt-hour. Pick a region to follow it on every page.
          </p>
        </div>
      </div>
      <div className="grid-regions">
        <ChartCard
          title="Map of the regions"
          subtitle="Tiles sit roughly where each region is. Darker in light mode, brighter in dark mode, means more carbon."
          simulated={overview.simulated}
          table={table}
          legend={<RampLegend theme={theme} />}
        >
          <Cartogram regions={dno} theme={theme} selected={regionId} onSelect={pick} simulated={overview.simulated} />
        </ChartCard>
        <ChartCard title="Ranked, cleanest first" subtitle={`gCO2/kWh now. Your region is highlighted; Great Britain overall: ${gb?.intensity ?? '–'} g.`} simulated={overview.simulated} table={table}>
          <RankedBars
            items={ranked.map((r) => ({ key: r.id, label: r.name, value: r.intensity, extra: <IndexBadge index={r.index} size="sm" /> }))}
            unit=" g"
            emphasis={regionId === 0 ? null : regionId}
            onSelect={pick}
          />
        </ChartCard>
      </div>
    </div>
  );
}
