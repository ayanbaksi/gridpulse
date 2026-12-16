import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtDay, fmtDuration, fmtGrams, fmtShortDay, fmtTime, fmtWhen } from '../../../shared/format.js';
import { wsApi } from '../lib/api.js';
import { useLive, useLiveEvent, useNow } from '../lib/live.jsx';
import { useDocumentTitle, useLoader } from '../lib/hooks.js';
import { useToast } from '../lib/toasts.jsx';
import { currentSubscription, disablePush, enablePush, pushSupported } from '../lib/push.js';
import { ChartCard, Empty, ErrorNote, Loading, Stat } from '../components/ui.jsx';
import { ColumnChart } from '../components/charts.jsx';

const STATUS_LABEL = { planned: 'Planned', due: 'Run now', done: 'Done', cancelled: 'Cancelled' };

export function PushCard() {
  const { config, workspace } = useLive();
  const toast = useToast();
  const [state, setState] = useState('checking');
  useEffect(() => {
    if (!pushSupported()) return setState('unsupported');
    if (Notification.permission === 'denied') return setState('denied');
    currentSubscription().then((s) => setState(s ? 'on' : 'off'));
  }, []);
  async function turnOn() {
    try {
      await workspace();
      await enablePush(config.vapidPublicKey);
      setState('on');
      toast({ title: 'Reminders on', body: 'This device will get a notification when a job slot starts.' });
    } catch (err) {
      toast({ title: 'Could not turn on reminders', body: err.message, tone: 'error' });
      if (Notification.permission === 'denied') setState('denied');
    }
  }
  async function turnOff() {
    await disablePush();
    setState('off');
  }
  return (
    <section className="card push" aria-labelledby="push-h">
      <h2 id="push-h" className="card__title">
        Reminders on this device
      </h2>
      {state === 'unsupported' && <p className="muted">This browser can't receive push notifications. Reminders still show here as pop-ups while GridPulse is open. On iPhone, add GridPulse to the Home Screen first.</p>}
      {state === 'denied' && <p className="muted">Notifications are blocked for this site. Allow them in your browser's site settings, then come back.</p>}
      {state === 'off' && (
        <>
          <p className="muted">Get a notification when a planned job's slot starts, even with GridPulse closed.</p>
          <button className="btn btn--primary btn--sm" onClick={turnOn} disabled={!config?.vapidPublicKey}>
            Turn on reminders
          </button>
        </>
      )}
      {state === 'on' && (
        <>
          <p className="muted">
            <span className="ok-dot" aria-hidden="true" /> Reminders are on for this browser.
          </p>
          <div className="row">
            <button className="btn btn--ghost btn--sm" onClick={() => wsApi('POST', '/api/push/test').then((r) => toast({ title: r.sent ? 'Test sent' : 'Nothing sent', body: r.sent ? 'Check your notifications.' : 'No subscription on the server for this workspace.' }))}>
              Send a test
            </button>
            <button className="btn btn--ghost btn--sm" onClick={turnOff}>
              Turn off
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function JobCard({ job, now, onAction }) {
  const moved = job.revisions > 0;
  const waiting = job.slotStart - now;
  const progress = job.status === 'due' ? Math.min(1, Math.max(0, (now - job.slotStart) / (job.slotEnd - job.slotStart))) : null;
  return (
    <li className={`job job--${job.status}`}>
      <div className="job__main">
        <div className="job__name">
          <strong>{job.name}</strong>
          <span className={`pill pill--${job.status}`}>{STATUS_LABEL[job.status]}</span>
        </div>
        <div className="job__slot">
          {fmtWhen(job.slotStart, now)}–{fmtTime(job.slotEnd)}
          <span className="muted"> · {job.region.name}</span>
        </div>
        <div className="job__meta muted">
          {Math.round(job.slotAvg)} g/kWh vs {Math.round(job.baselineAvg)} if started when saved · {job.kwh} kWh · due by {fmtWhen(job.deadline, now)}
        </div>
        {moved && (
          <div className="job__moved">
            Moved {job.revisions}× as the forecast changed
            {job.history?.length ? `, last from ${fmtTime(job.history.at(-1).from)} to ${fmtTime(job.history.at(-1).to)}` : ''}
          </div>
        )}
        {progress !== null && (
          <div className="job__progress" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin="0" aria-valuemax="100" aria-label="Slot progress">
            <span style={{ width: `${progress * 100}%` }} />
          </div>
        )}
      </div>
      <div className="job__side">
        <div className="job__count">{job.status === 'planned' ? (waiting > 0 ? `in ${fmtDuration(waiting)}` : 'starting') : `${fmtDuration(Math.max(0, job.slotEnd - now))} left`}</div>
        <div className="row">
          <button className="btn btn--ghost btn--sm" onClick={() => onAction(job, 'done')}>
            Mark done
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => onAction(job, 'cancel')}>
            Cancel
          </button>
        </div>
      </div>
    </li>
  );
}

export default function Jobs() {
  useDocumentTitle('Jobs');
  const { workspaceKey, config } = useLive();
  const now = useNow(1000);
  const toast = useToast();
  const { data, error, loading, reload } = useLoader(() => (workspaceKey ? wsApi('GET', '/api/jobs') : Promise.resolve({ jobs: [], savings: null })), [workspaceKey]);
  useLiveEvent('jobs:changed', () => reload());

  async function act(job, action) {
    try {
      await wsApi('PATCH', `/api/jobs/${job.id}`, { action });
      toast({ title: action === 'done' ? `${job.name} marked done` : `${job.name} cancelled` });
      reload();
    } catch (err) {
      toast({ title: 'Could not update the job', body: err.message, tone: 'error' });
    }
  }

  const jobs = data?.jobs ?? [];
  const open = jobs.filter((j) => j.status === 'planned' || j.status === 'due').sort((a, b) => a.slotStart - b.slotStart);
  const done = jobs.filter((j) => j.status === 'done').sort((a, b) => b.doneAt - a.doneAt);
  const savings = data?.savings;
  const weekly = savings?.weekly ?? [];
  const simulated = Boolean(config?.demo || config?.status?.simulated);

  return (
    <div className="page">
      <div className="page__head">
        <div>
          <p className="eyebrow">Planned jobs</p>
          <h1 className="title">Jobs waiting for clean power</h1>
          <p className="lede">Each job keeps the greenest slot before its deadline. When the forecast changes, GridPulse moves it; when the slot starts, you get a reminder.</p>
        </div>
        <Link className="btn btn--primary" to="/plan">
          Plan a job
        </Link>
      </div>
      {loading && !data && <Loading label="Loading jobs" />}
      <ErrorNote error={error} onRetry={reload} />
      {data && (
        <div className="grid-jobs">
          <section className="card savings" aria-labelledby="sav-h">
            <h2 id="sav-h" className="card__title">
              CO2 avoided by finished jobs
            </h2>
            <div className="hero__figure">
              <span className="hero__value">{fmtGrams(savings?.totalG ?? 0)}</span>
            </div>
            <div className="hero__stats">
              <Stat label="Jobs finished" value={savings?.jobsDone ?? 0} />
              <Stat label="Energy shifted" value={savings?.kwhShifted ?? 0} unit="kWh" />
            </div>
            <p className="hint">Each finished job counts (intensity if it had started when saved − intensity of its slot) × its energy.</p>
          </section>
          <ChartCard
            className="span-2"
            title="Saved per week"
            subtitle="Kilograms of CO2 avoided by jobs finished each week (weeks start on Monday)."
            simulated={simulated}
            table={
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Week of</th>
                    <th scope="col" className="num">
                      Jobs
                    </th>
                    <th scope="col" className="num">
                      CO2 avoided
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {weekly.map((w) => (
                    <tr key={w.weekStart}>
                      <td>{fmtDay(w.weekStart + 12 * 3600_000)}</td>
                      <td className="num">{w.jobs}</td>
                      <td className="num">{fmtGrams(w.savedG)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            }
          >
            {weekly.some((w) => w.savedG) ? (
              <ColumnChart
                data={weekly.map((w) => ({ key: w.weekStart, label: fmtShortDay(w.weekStart + 12 * 3600_000), value: w.savedG / 1000, detail: `Week of ${fmtDay(w.weekStart + 12 * 3600_000)} · ${w.jobs} jobs` }))}
                format={(v) => (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10)}
                unit="kg CO2"
                height={200}
                simulated={simulated}
                ariaLabel="CO2 avoided per week in kilograms. Arrow keys move between weeks."
              />
            ) : (
              <Empty title="No finished jobs yet">Savings show here once a planned job's slot has run.</Empty>
            )}
          </ChartCard>

          <section className="card span-2" aria-labelledby="open-h">
            <h2 id="open-h" className="card__title">
              Coming up <span className="count">{open.length}</span>
            </h2>
            {open.length ? (
              <ul className="jobs">
                {open.map((j) => (
                  <JobCard key={j.id} job={j} now={now} onAction={act} />
                ))}
              </ul>
            ) : (
              <Empty title="Nothing planned" action={<Link className="btn btn--primary btn--sm" to="/plan">Plan a job</Link>}>
                Find a green window for an EV charge, a wash or a build, then save it here.
              </Empty>
            )}
          </section>

          <PushCard />

          <section className="card span-3" aria-labelledby="done-h">
            <h2 id="done-h" className="card__title">
              Finished <span className="count">{done.length}</span>
            </h2>
            {done.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Job</th>
                      <th scope="col">Ran</th>
                      <th scope="col">Region</th>
                      <th scope="col" className="num">
                        Slot g/kWh
                      </th>
                      <th scope="col" className="num">
                        Saved
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {done.slice(0, 12).map((j) => (
                      <tr key={j.id}>
                        <td>{j.name}</td>
                        <td>
                          {fmtDay(j.slotStart)} {fmtTime(j.slotStart)}
                        </td>
                        <td>{j.region.name}</td>
                        <td className="num">{Math.round(j.slotAvg)}</td>
                        <td className="num">{fmtGrams(j.savedG ?? 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">Finished jobs and what they saved show up here.</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
