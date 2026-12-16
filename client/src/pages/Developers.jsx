import { Fragment, useState } from 'react';
import { fmtDayTime, fmtWhen } from '../../../shared/format.js';
import { api, wsApi } from '../lib/api.js';
import { useLive, useLiveEvent, useNow } from '../lib/live.jsx';
import { useDocumentTitle, useLoader } from '../lib/hooks.js';
import { useToast } from '../lib/toasts.jsx';
import { CopyButton, Empty, ErrorNote, Loading, RegionSelect } from '../components/ui.jsx';

const EVENT_LABEL = { green_window_started: 'Green window started', intensity_below: 'Intensity below', ping: 'Test ping' };
const STATUS_TONE = { succeeded: 'good', failed: 'critical', retrying: 'warning', pending: 'neutral' };

function Secret({ title, value, children }) {
  return (
    <div className="secret" role="status">
      <div className="secret__head">
        <strong>{title}</strong>
        <CopyButton text={value} />
      </div>
      <code className="secret__value">{value}</code>
      <p className="hint">{children}</p>
    </div>
  );
}

function Keys({ now }) {
  const { workspaceKey, workspace } = useLive();
  const toast = useToast();
  const { data, error, reload } = useLoader(() => (workspaceKey ? wsApi('GET', '/api/keys') : Promise.resolve({ keys: [] })), [workspaceKey]);
  const [name, setName] = useState('');
  const [created, setCreated] = useState(null);
  const [formError, setFormError] = useState(null);

  async function create(e) {
    e.preventDefault();
    setFormError(null);
    try {
      await workspace();
      const res = await wsApi('POST', '/api/keys', { name: name.trim() || 'API key' });
      setCreated(res);
      setName('');
      reload();
    } catch (err) {
      setFormError(err);
    }
  }
  async function revoke(k) {
    await wsApi('DELETE', `/api/keys/${k.id}`);
    toast({ title: `Key "${k.name}" revoked`, body: 'Requests with it now get a 401.' });
    reload();
  }

  return (
    <section className="card span-2" aria-labelledby="keys-h">
      <h2 id="keys-h" className="card__title">
        API keys
      </h2>
      <p className="card__sub">Keys are stored as SHA-256 hashes, so a key is shown once, right after you create it.</p>
      <form className="inline-form" onSubmit={create}>
        <label className="field field--grow">
          <span className="visually-hidden">Key name</span>
          <input className="input" placeholder="Name, e.g. Home Assistant" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </label>
        <button className="btn btn--primary" type="submit">
          Create key
        </button>
      </form>
      <ErrorNote error={formError || error} />
      {created && (
        <Secret title={`New key: ${created.key.name}`} value={created.secret}>
          Copy it now. GridPulse keeps only a hash and can't show it again.
        </Secret>
      )}
      {data?.keys.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Key</th>
                <th scope="col">Last used</th>
                <th scope="col" className="num">Calls</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.keys.map((k) => (
                <tr key={k.id} className={k.revokedAt ? 'is-off' : ''}>
                  <td>{k.name}</td>
                  <td>
                    <code>{k.prefix}…</code>
                  </td>
                  <td>{k.revokedAt ? 'Revoked' : k.lastUsedAt ? fmtWhen(k.lastUsedAt, now) : 'Never'}</td>
                  <td className="num">{k.useCount}</td>
                  <td className="num">
                    {!k.revokedAt && (
                      <button className="btn btn--ghost btn--sm" onClick={() => revoke(k)}>
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        data && <p className="muted">No keys yet.</p>
      )}
    </section>
  );
}

function Webhooks({ now }) {
  const { workspaceKey, workspace, regionId: globalRegion } = useLive();
  const toast = useToast();
  const { data, error, reload } = useLoader(() => (workspaceKey ? wsApi('GET', '/api/webhooks') : Promise.resolve({ webhooks: [], deliveries: [] })), [workspaceKey]);
  useLiveEvent('deliveries:changed', () => reload());
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState(['green_window_started']);
  const [regionId, setRegionId] = useState(globalRegion);
  const [threshold, setThreshold] = useState(100);
  const [created, setCreated] = useState(null);
  const [formError, setFormError] = useState(null);
  const [open, setOpen] = useState(null);

  const toggleEvent = (ev) => setEvents((list) => (list.includes(ev) ? list.filter((e) => e !== ev) : [...list, ev]));
  async function create(e) {
    e.preventDefault();
    setFormError(null);
    try {
      await workspace();
      const res = await wsApi('POST', '/api/webhooks', { url: url.trim(), events, region: regionId, threshold: Number(threshold) });
      setCreated(res);
      setUrl('');
      reload();
    } catch (err) {
      setFormError(err);
    }
  }
  async function test(hook) {
    try {
      const { delivery } = await wsApi('POST', `/api/webhooks/${hook.id}/test`);
      toast({ title: delivery.status === 'succeeded' ? 'Test delivered' : 'Test delivery failed', body: delivery.error ?? `Endpoint answered ${delivery.responseStatus}`, tone: delivery.status === 'succeeded' ? 'info' : 'error' });
      reload();
    } catch (err) {
      toast({ title: 'Could not send a test', body: err.message, tone: 'error' });
    }
  }
  async function remove(hook) {
    await wsApi('DELETE', `/api/webhooks/${hook.id}`);
    reload();
  }
  const hookUrl = Object.fromEntries((data?.webhooks ?? []).map((h) => [h.id, h.url]));

  return (
    <>
      <section className="card span-2" aria-labelledby="hooks-h">
        <h2 id="hooks-h" className="card__title">
          Webhooks
        </h2>
        <p className="card__sub">GridPulse POSTs signed JSON when an event fires in the region you pick, and retries failed deliveries with backoff.</p>
        <form className="form form--webhook" onSubmit={create}>
          <label className="field">
            <span className="field__label">Endpoint URL</span>
            <input className="input" type="url" required placeholder="https://example.com/hooks/gridpulse" value={url} onChange={(e) => setUrl(e.target.value)} />
          </label>
          <fieldset className="field">
            <legend className="field__label">Events</legend>
            <div className="chips">
              {['green_window_started', 'intensity_below'].map((ev) => (
                <label key={ev} className={`chip ${events.includes(ev) ? 'is-on' : ''}`}>
                  <input type="checkbox" className="visually-hidden" checked={events.includes(ev)} onChange={() => toggleEvent(ev)} />
                  <code>{ev}</code>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="field-row">
            <RegionSelect value={regionId} onChange={setRegionId} />
            {events.includes('intensity_below') && (
              <label className="field">
                <span className="field__label">Threshold (gCO2/kWh)</span>
                <input className="input" type="number" min="1" max="1000" value={threshold} onChange={(e) => setThreshold(e.target.value)} />
              </label>
            )}
          </div>
          <button className="btn btn--primary" type="submit" disabled={!events.length}>
            Add webhook
          </button>
          <ErrorNote error={formError} />
        </form>
        {created && (
          <Secret title="Signing secret" value={created.secret}>
            Use it to check the <code>X-GridPulse-Signature</code> header. It's shown once.
          </Secret>
        )}
        <ErrorNote error={error} />
        {data?.webhooks.length ? (
          <ul className="hooks">
            {data.webhooks.map((h) => (
              <li key={h.id} className="hook">
                <div className="hook__main">
                  <code className="hook__url">{h.url}</code>
                  <div className="muted">
                    {h.events.map((e) => EVENT_LABEL[e]).join(' + ')} · {h.region.name}
                    {h.threshold ? ` · below ${h.threshold} g` : ''} · secret <code>{h.secretHint}</code>
                  </div>
                </div>
                <div className="row">
                  <button className="btn btn--ghost btn--sm" onClick={() => test(h)}>
                    Send test
                  </button>
                  <button className="btn btn--ghost btn--sm" onClick={() => remove(h)}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          data && <p className="muted">No webhooks yet.</p>
        )}
      </section>

      <section className="card" aria-labelledby="sample-h">
        <h2 id="sample-h" className="card__title">
          What a delivery looks like
        </h2>
        <pre className="code">{`POST /hooks/gridpulse
Content-Type: application/json
X-GridPulse-Event: green_window_started
X-GridPulse-Delivery: dlv_3f9c2a71b0e44d18
X-GridPulse-Signature: t=1797400800,v1=5b1e…

{
  "id": "evt_3f9c2a71b0e44d18",
  "type": "green_window_started",
  "createdAt": "2026-12-16T13:00:00.000Z",
  "data": {
    "region": { "id": 13, "slug": "london" },
    "window": { "hours": 2, "average": 71,
                "index": "low", "from": …, "to": … },
    "intensity": 74
  }
}`}</pre>
        <p className="hint">Answer with any 2xx within 10 seconds. Anything else counts as a failure and is retried.</p>
      </section>

      <section className="card span-3" aria-labelledby="log-h">
        <h2 id="log-h" className="card__title">
          Delivery log
        </h2>
        <p className="card__sub">Every attempt is recorded. Failed deliveries are retried up to {data?.maxAttempts ?? 5} times in all, waiting 30 s, 2 min, 10 min and 1 h.</p>
        {data?.deliveries.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Event</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num">Attempts</th>
                  <th scope="col" className="num">Response</th>
                  <th scope="col" className="num">Time</th>
                  <th scope="col">Endpoint</th>
                  <th scope="col">
                    <span className="visually-hidden">Payload</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.deliveries.map((d) => (
                  <Fragment key={d.id}>
                    <tr>
                      <td>{fmtDayTime(d.createdAt)}</td>
                      <td>
                        <code>{d.event}</code>
                      </td>
                      <td>
                        <span className={`pill pill--${STATUS_TONE[d.status]}`}>{d.status}</span>
                        {d.status === 'retrying' && d.nextAttemptAt && <span className="muted"> next {fmtWhen(d.nextAttemptAt, now)}</span>}
                      </td>
                      <td className="num">{d.attempts}</td>
                      <td className="num">{d.responseStatus ?? (d.error ? 'error' : '–')}</td>
                      <td className="num">{d.durationMs === null ? '–' : d.durationMs >= 1000 ? `${Math.round(d.durationMs / 100) / 10} s` : `${d.durationMs} ms`}</td>
                      <td className="ellipsis">
                        <code>{hookUrl[d.webhookId] ?? '–'}</code>
                      </td>
                      <td>
                        <button className="btn btn--ghost btn--sm" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>
                          {open === d.id ? 'Hide' : 'Payload'}
                        </button>
                      </td>
                    </tr>
                    {open === d.id && (
                      <tr className="payload-row">
                        <td colSpan={8}>
                          {d.error && <p className="muted">Last error: {d.error}</p>}
                          <pre className="code">{JSON.stringify(d.payload, null, 2)}</pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="No deliveries yet">Add a webhook and press "Send test" to see one here.</Empty>
        )}
      </section>
    </>
  );
}

/** Turn `code` spans in API descriptions into <code> elements. */
function inlineCode(text = '') {
  return String(text)
    .split(/`([^`]+)`/)
    .map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}

function Reference() {
  const { data: spec, error } = useLoader(() => api('GET', '/api/v1/openapi.json'), []);
  if (error) return <ErrorNote error={error} />;
  if (!spec) return <Loading label="Loading the API reference" />;
  const origin = window.location.origin;
  const examples = {
    '/api/v1/now': `curl -H "Authorization: Bearer $GRIDPULSE_KEY" \\\n  "${origin}/api/v1/now?region=london"`,
    '/api/v1/forecast': `curl -H "Authorization: Bearer $GRIDPULSE_KEY" \\\n  "${origin}/api/v1/forecast?region=gb"`,
    '/api/v1/best-window': `curl -H "Authorization: Bearer $GRIDPULSE_KEY" \\\n  "${origin}/api/v1/best-window?hours=2&within=12&kwh=1.2&region=london"`,
    '/api/v1/regions': `curl -H "Authorization: Bearer $GRIDPULSE_KEY" \\\n  "${origin}/api/v1/regions"`,
  };
  return (
    <section className="card span-3 reference" aria-labelledby="ref-h">
      <div className="reference__head">
        <div>
          <h2 id="ref-h" className="card__title">
            API reference
          </h2>
          <p className="card__sub">{inlineCode(spec.info.description)}</p>
        </div>
        <a className="btn btn--ghost btn--sm" href="/api/v1/openapi.json">
          openapi.json
        </a>
      </div>
      <div className="endpoints">
        {Object.entries(spec.paths).map(([path, ops]) =>
          Object.entries(ops).map(([method, op]) => (
            <article key={path + method} className="endpoint">
              <h3 className="endpoint__title">
                <span className="method">{method.toUpperCase()}</span> <code>{path}</code>
              </h3>
              <p>{op.summary}</p>
              {op.description && <p className="muted">{inlineCode(op.description)}</p>}
              {op.parameters?.length > 0 && (
                <table className="table table--params">
                  <thead>
                    <tr>
                      <th scope="col">Parameter</th>
                      <th scope="col">Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {op.parameters.map((p) => (
                      <tr key={p.name}>
                        <td>
                          <code>{p.name}</code>
                          {p.required && <span className="req">required</span>}
                        </td>
                        <td>{inlineCode(p.description)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="code-block">
                <CopyButton text={examples[path]} />
                <pre className="code">{examples[path]}</pre>
              </div>
              <p className="muted endpoint__codes">Responses: {Object.keys(op.responses).join(', ')}</p>
            </article>
          )),
        )}
      </div>
      <h3 className="mini-h">Verifying a webhook</h3>
      <pre className="code">{`// Node: X-GridPulse-Signature is "t=<unix seconds>,v1=<hex>"
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(secret, rawBody, header) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((kv) => kv.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // replay window
  const expected = createHmac('sha256', secret).update(\`\${t}.\${rawBody}\`).digest('hex');
  return expected.length === v1.length && timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}`}</pre>
      <p className="muted">
        Each API key gets {spec['x-rate-limit']?.max ?? 60} requests per {(spec['x-rate-limit']?.windowMs ?? 60_000) / 1000} s; over that you get a 429 with <code>Retry-After</code>. Every response carries <code>X-RateLimit-Limit</code>, <code>X-RateLimit-Remaining</code> and <code>X-RateLimit-Reset</code>.
      </p>
    </section>
  );
}

export default function Developers() {
  useDocumentTitle('Developers');
  const now = useNow(15_000);
  return (
    <div className="page">
      <div className="page__head">
        <div>
          <p className="eyebrow">Developers</p>
          <h1 className="title">Make your machines carbon-aware</h1>
          <p className="lede">A small REST API and signed webhooks, so a CI pipeline, a home automation or a batch queue can wait for clean power by itself. There's a CLI and a GitHub Actions example in the repo's <code>examples/</code> folder.</p>
        </div>
      </div>
      <div className="grid-dev">
        <Keys now={now} />
        <section className="card quick" aria-labelledby="quick-h">
          <h2 id="quick-h" className="card__title">
            Wait for a green window in CI
          </h2>
          <pre className="code">{`npx ./examples/cli --hours 1 --within 8 \\
  --region london --max-intensity 120`}</pre>
          <p className="muted">The example CLI asks for the best window, sleeps until it starts (or until the intensity drops below your limit), then exits so the heavy step can run.</p>
        </section>
        <Webhooks now={now} />
        <Reference />
      </div>
    </div>
  );
}
