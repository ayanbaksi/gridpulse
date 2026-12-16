import { useState } from 'react';
import { fmtTime, fmtWhen } from '../../../shared/format.js';
import { wsApi } from '../lib/api.js';
import { useLive, useLiveEvent, useNow } from '../lib/live.jsx';
import { useDocumentTitle, useLoader } from '../lib/hooks.js';
import { useToast } from '../lib/toasts.jsx';
import { Empty, ErrorNote, Loading, RegionSelect, Segmented } from '../components/ui.jsx';
import { PushCard } from './Jobs.jsx';

function describe(alert) {
  if (alert.type === 'intensity_below') return `${alert.region.name} drops below ${alert.threshold} gCO2/kWh`;
  return `The greenest ${alert.windowHours} h of the day starts in ${alert.region.name}`;
}

export default function Alerts() {
  useDocumentTitle('Alerts');
  const { workspaceKey, workspace, regionId: globalRegion, overview } = useLive();
  const now = useNow(10_000);
  const toast = useToast();
  const { data, error, loading, reload } = useLoader(() => (workspaceKey ? wsApi('GET', '/api/alerts') : Promise.resolve({ alerts: [], notifications: [] })), [workspaceKey]);
  useLiveEvent('alerts:changed', () => reload());
  useLiveEvent('notify', () => reload());
  const [type, setType] = useState('intensity_below');
  const [regionId, setRegionId] = useState(globalRegion);
  const [threshold, setThreshold] = useState(100);
  const [windowHours, setWindowHours] = useState(2);
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(false);
  const current = overview?.regions.find((r) => r.id === regionId);

  async function create(e) {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      await workspace();
      await wsApi('POST', '/api/alerts', { type, region: regionId, threshold: Number(threshold), windowHours: Number(windowHours) });
      toast({ title: 'Alert saved', body: 'You will get a pop-up here, and a push notification if reminders are on.' });
      reload();
    } catch (err) {
      setFormError(err);
    } finally {
      setBusy(false);
    }
  }
  async function toggle(alert) {
    await wsApi('PATCH', `/api/alerts/${alert.id}`, { enabled: !alert.enabled });
    reload();
  }
  async function remove(alert) {
    await wsApi('DELETE', `/api/alerts/${alert.id}`);
    reload();
  }

  return (
    <div className="page">
      <div className="page__head">
        <div>
          <p className="eyebrow">Alerts</p>
          <h1 className="title">Tell me when it's clean</h1>
          <p className="lede">Alerts fire once when the condition starts, not every five minutes while it lasts.</p>
        </div>
      </div>
      <div className="grid-alerts">
        <form className="card form" onSubmit={create} aria-labelledby="new-alert-h">
          <h2 id="new-alert-h" className="card__title">
            New alert
          </h2>
          <Segmented
            label="Alert type"
            value={type}
            onChange={setType}
            options={[
              { value: 'intensity_below', label: 'Drops below' },
              { value: 'green_window_started', label: 'Greenest window' },
            ]}
          />
          <RegionSelect value={regionId} onChange={setRegionId} />
          {type === 'intensity_below' ? (
            <label className="field">
              <span className="field__label">
                Threshold: <strong>{threshold} gCO2/kWh</strong>
              </span>
              <input className="range" type="range" min="20" max="300" step="5" value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
              {current && <span className="hint">Now in {current.name}: {current.intensity} g</span>}
            </label>
          ) : (
            <label className="field">
              <span className="field__label">Window length</span>
              <select className="select" value={windowHours} onChange={(e) => setWindowHours(Number(e.target.value))}>
                {[1, 2, 3, 4].map((h) => (
                  <option key={h} value={h}>
                    {h} hour{h > 1 ? 's' : ''}
                  </option>
                ))}
              </select>
              <span className="hint">Fires once a day, when the lowest-average {windowHours}-hour stretch of the UK day begins.</span>
            </label>
          )}
          <button className="btn btn--primary btn--block" type="submit" disabled={busy}>
            Save alert
          </button>
          <ErrorNote error={formError} />
        </form>

        <section className="card span-2" aria-labelledby="alerts-h">
          <h2 id="alerts-h" className="card__title">
            Your alerts <span className="count">{data?.alerts.length ?? 0}</span>
          </h2>
          {loading && !data && <Loading />}
          <ErrorNote error={error} onRetry={reload} />
          {data &&
            (data.alerts.length ? (
              <ul className="alerts">
                {data.alerts.map((a) => (
                  <li key={a.id} className={`alert ${a.enabled ? '' : 'is-off'}`}>
                    <label className="switch">
                      <input type="checkbox" checked={a.enabled} onChange={() => toggle(a)} />
                      <span className="switch__ui" aria-hidden="true" />
                      <span className="visually-hidden">{a.enabled ? 'On' : 'Off'}</span>
                    </label>
                    <div className="alert__main">
                      <div className="alert__what">{describe(a)}</div>
                      <div className="muted">
                        {a.lastFiredAt ? `Last fired ${fmtWhen(a.lastFiredAt, now)}` : 'Not fired yet'} · {a.fireCount} time{a.fireCount === 1 ? '' : 's'}
                        {a.upcoming && a.enabled ? ` · today's window looks like ${fmtTime(a.upcoming.from)}–${fmtTime(a.upcoming.to)}` : ''}
                      </div>
                    </div>
                    <button className="btn btn--ghost btn--sm" onClick={() => remove(a)} aria-label={`Delete alert: ${describe(a)}`}>
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No alerts yet">Make one on the left, for example "London drops below 100 g".</Empty>
            ))}
        </section>

        <PushCard />

        <section className="card span-2" aria-labelledby="recent-h">
          <h2 id="recent-h" className="card__title">
            Recent notifications
          </h2>
          {data?.notifications.length ? (
            <ol className="feed">
              {data.notifications.map((n) => (
                <li key={n.id} className={`feed__item feed__item--${n.kind}`}>
                  <span className="feed__time">{fmtWhen(n.ts, now)}</span>
                  <div>
                    <strong>{n.title}</strong>
                    <p className="muted">{n.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">Alerts and job reminders that fire show up here.</p>
          )}
        </section>
      </div>
    </div>
  );
}

