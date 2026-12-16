import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtDuration, fmtGrams, fmtTime, fmtWhen } from '../../../shared/format.js';
import { api, wsApi } from '../lib/api.js';
import { useLive, useNow } from '../lib/live.jsx';
import { useDocumentTitle } from '../lib/hooks.js';
import { useToast } from '../lib/toasts.jsx';
import { ChartCard, ErrorNote, IndexBadge, RegionSelect, SimTag, Stat } from '../components/ui.jsx';
import { ForecastChart, ForecastTable } from '../components/charts.jsx';

const FALLBACK_PRESETS = {
  ev: { label: 'EV charge', hours: 4, kwh: 28, note: '7 kW home charger for 4 hours' },
  washer: { label: 'Washing machine', hours: 2, kwh: 1, note: 'A 40 °C cotton cycle' },
  dishwasher: { label: 'Dishwasher', hours: 2.5, kwh: 1.2, note: 'An eco programme' },
  ci: { label: 'CI build', hours: 1, kwh: 0.5, note: 'A 500 W build runner for an hour' },
  custom: { label: 'Custom', hours: 1, kwh: 1, note: 'Your own numbers' },
};
const ICONS = { ev: '⚡', washer: '◎', dishwasher: '▤', ci: '⟳', custom: '＋' };

/** A <input type="datetime-local"> value in the browser's own time zone. */
const toLocalInput = (ms) => {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function nextMorning(now) {
  // 07:00 UK time tomorrow
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' });
  const tomorrow = fmt.format(now + 86400_000);
  for (const offset of [0, 1]) {
    const guess = Date.parse(`${tomorrow}T07:00:00Z`) - offset * 3600_000;
    if (new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(guess) === '07') return guess;
  }
  return now + 18 * 3600_000;
}

export default function Planner() {
  useDocumentTitle('Plan');
  const { config, regionId: globalRegion, workspace } = useLive();
  const now = useNow(5000);
  const presets = config?.presets ?? FALLBACK_PRESETS;
  const toast = useToast();
  const [preset, setPreset] = useState('ev');
  const [name, setName] = useState('');
  const [hours, setHours] = useState(4);
  const [kwh, setKwh] = useState(28);
  const [regionId, setRegionId] = useState(globalRegion);
  const [deadlineMode, setDeadlineMode] = useState('morning');
  const [customDeadline, setCustomDeadline] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(null);
  const [forecast, setForecast] = useState(null);

  const deadline = useMemo(() => {
    if (deadlineMode === 'morning') return nextMorning(now);
    if (deadlineMode === 'custom') return customDeadline ? new Date(customDeadline).getTime() : NaN;
    return now + Number(deadlineMode) * 3600_000;
  }, [deadlineMode, customDeadline, Math.floor(now / 60_000)]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!customDeadline) setCustomDeadline(toLocalInput(now + 12 * 3600_000));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const choosePreset = (key) => {
    setPreset(key);
    setHours(presets[key].hours);
    setKwh(presets[key].kwh);
    setResult(null);
    setSaved(null);
  };

  async function find(e) {
    e?.preventDefault();
    setError(null);
    setSaved(null);
    if (!Number.isFinite(deadline)) return setError(new Error('Pick a deadline.'));
    setBusy(true);
    try {
      const q = new URLSearchParams({ hours, kwh, region: regionId, before: String(Math.round(deadline)) });
      const [r, st] = await Promise.all([api('GET', `/api/best-window?${q}`), api('GET', `/api/state?region=${regionId}`)]);
      setResult(r);
      setForecast(st);
    } catch (err) {
      setResult(null);
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    try {
      await workspace();
      const { job } = await wsApi('POST', '/api/jobs', { name: name.trim() || presets[preset].label, preset, hours: Number(hours), kwh: Number(kwh), region: regionId, deadline: Math.round(deadline) });
      setSaved(job);
      toast({ title: `${job.name} planned`, body: `Starts ${fmtWhen(job.slotStart, now)}. GridPulse will move it if a greener slot appears.`, tone: 'accent' });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const bands = result
    ? [
        { from: result.baseline.start, to: result.baseline.end, label: 'Start now', tone: 'base' },
        { from: result.start, to: result.end, label: 'Best', tone: 'best' },
      ].filter((b, i, list) => i === 0 ? list[1].from !== b.from : true)
    : [];
  const chartPeriods = forecast?.forecast.filter((p) => p.from < Math.max(deadline, result?.end ?? 0) + 3 * 3600_000);

  return (
    <div className="page">
      <div className="page__head">
        <div>
          <p className="eyebrow">Best-window finder</p>
          <h1 className="title">When should it run?</h1>
          <p className="lede">Tell GridPulse how long a job takes and when it has to be done. It finds the greenest stretch of the forecast that fits, and how much CO2 that saves against starting now.</p>
        </div>
      </div>

      <div className="grid-plan">
        <form className="card form" onSubmit={find} aria-labelledby="plan-h">
          <h2 id="plan-h" className="card__title">
            The job
          </h2>
          <fieldset className="presets">
            <legend className="field__label">What is it?</legend>
            {Object.entries(presets).map(([key, p]) => (
              <button key={key} type="button" className={`preset ${preset === key ? 'is-on' : ''}`} aria-pressed={preset === key} onClick={() => choosePreset(key)}>
                <span className="preset__icon" aria-hidden="true">
                  {ICONS[key]}
                </span>
                <span className="preset__label">{p.label}</span>
                <span className="preset__note">{key === 'custom' ? 'Your numbers' : `${p.hours} h · ${p.kwh} kWh`}</span>
              </button>
            ))}
          </fieldset>
          <label className="field">
            <span className="field__label">Name (optional)</span>
            <input className="input" value={name} maxLength={60} placeholder={presets[preset].label} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="field-row">
            <label className="field">
              <span className="field__label">Runs for (hours)</span>
              <input className="input" type="number" min="0.5" max="24" step="0.5" value={hours} onChange={(e) => setHours(e.target.value)} required />
            </label>
            <label className="field">
              <span className="field__label">Uses (kWh)</span>
              <input className="input" type="number" min="0" max="500" step="0.1" value={kwh} onChange={(e) => setKwh(e.target.value)} required />
            </label>
          </div>
          <p className="hint">{presets[preset].note}. Windows follow the grid's half hours, so 2.2 hours plans as 2.5.</p>
          <fieldset className="field">
            <legend className="field__label">Done by</legend>
            <div className="chips">
              {[
                ['6', 'In 6 h'],
                ['12', 'In 12 h'],
                ['morning', '07:00 tomorrow'],
                ['24', 'In 24 h'],
                ['custom', 'Pick a time'],
              ].map(([v, l]) => (
                <button key={v} type="button" className={`chip ${deadlineMode === v ? 'is-on' : ''}`} aria-pressed={deadlineMode === v} onClick={() => setDeadlineMode(v)}>
                  {l}
                </button>
              ))}
            </div>
            {deadlineMode === 'custom' && (
              <input className="input" type="datetime-local" aria-label="Deadline (your local time)" value={customDeadline} onChange={(e) => setCustomDeadline(e.target.value)} />
            )}
            {Number.isFinite(deadline) && <p className="hint">Deadline: {fmtWhen(deadline, now)} UK time</p>}
          </fieldset>
          <RegionSelect value={regionId} onChange={setRegionId} />
          <button className="btn btn--primary btn--block" type="submit" disabled={busy}>
            {busy && !result ? 'Searching…' : 'Find the best window'}
          </button>
          <ErrorNote error={error} />
        </form>

        <div className="plan-result">
          {!result && !error && (
            <div className="card placeholder">
              <p className="placeholder__big">Pick a job and a deadline.</p>
              <p className="muted">The answer shows here: when to start, how green that slot is, and what waiting saves.</p>
            </div>
          )}
          {result && (
            <>
              <section className="card result" aria-live="polite" aria-labelledby="res-h">
                <div className="hero__top">
                  <h2 id="res-h" className="card__title">
                    Best window in {result.region.name}
                  </h2>
                  <SimTag show={result.simulated} />
                </div>
                <p className="result__when">
                  {result.waitMs <= 60_000 ? 'Start now' : `Start ${fmtWhen(result.start, now).replace(/^(Today|Tomorrow)/, (w) => w.toLowerCase())}`}
                  <span className="result__end"> · done by {fmtTime(result.end)}</span>
                </p>
                <p className="muted">{result.waitMs > 60_000 ? `That is ${fmtDuration(result.waitMs)} from now.` : 'Right now is already the greenest slot before your deadline.'}</p>
                <div className="result__stats">
                  <Stat label="Best window average" value={Math.round(result.average)} unit="g/kWh">
                    <IndexBadge index={result.index} size="sm" />
                  </Stat>
                  <Stat label="If you start now" value={Math.round(result.baseline.average)} unit="g/kWh">
                    <IndexBadge index={result.baseline.index} size="sm" />
                  </Stat>
                  <Stat label={`Saved on ${result.kwh} kWh`} value={result.savedG > 0 ? fmtGrams(result.savedG) : '0 g'} note={result.savedG > 0 ? `${result.savingPct}% less CO2` : 'Starting now is as good as it gets'} tone={result.savedG > 0 ? 'good' : undefined} />
                </div>
                {result.horizonLimited && <p className="hint">Your deadline is past the end of the forecast, so only the next 48 hours were searched.</p>}
                <div className="advice__actions">
                  {saved ? (
                    <Link className="btn btn--primary" to="/jobs">
                      See it in Jobs
                    </Link>
                  ) : (
                    <button className="btn btn--primary" onClick={save} disabled={busy}>
                      Save as a planned job
                    </button>
                  )}
                  <span className="hint">Saved jobs move to a greener slot by themselves if the forecast changes, and remind you when to start.</span>
                </div>
              </section>
              {chartPeriods && (
                <ChartCard
                  title="The window on the forecast"
                  subtitle="Best: the window GridPulse picked. Start now: the same job started straight away."
                  simulated={forecast.simulated}
                  table={<ForecastTable periods={chartPeriods} now={now} />}
                  legend={
                    <>
                      <span className="key">
                        <span className="key__band key__band--best" /> Best window
                      </span>
                      <span className="key">
                        <span className="key__band key__band--base" /> Start now
                      </span>
                    </>
                  }
                >
                  <ForecastChart periods={chartPeriods} now={now} bands={bands} height={220} simulated={forecast.simulated} ariaLabel="Forecast with the best window marked" />
                </ChartCard>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
