import { useId, useState } from 'react';
import { REGIONS } from '../../../shared/regions.js';

const INDEX_TONE = { 'very low': 'good', low: 'good', moderate: 'warning', high: 'serious', 'very high': 'critical' };
const INDEX_ICON = { good: '▼', warning: '■', serious: '▲', critical: '▲' };

/** Status chip for the intensity index: always icon + label, never colour alone. */
export function IndexBadge({ index, size = 'md' }) {
  if (!index) return null;
  const tone = INDEX_TONE[index] ?? 'warning';
  return (
    <span className={`badge badge--${tone} badge--${size}`}>
      <span className="badge__icon" aria-hidden="true">
        {INDEX_ICON[tone]}
      </span>
      {index}
    </span>
  );
}

export function SimTag({ show = true }) {
  if (!show) return null;
  return (
    <span className="sim-tag" title="These numbers come from GridPulse's simulator, not from National Grid ESO.">
      Simulated data
    </span>
  );
}

/** A card around one chart: title, simulated label, chart/table toggle and a legend slot. */
export function ChartCard({ title, subtitle, simulated, table, legend, actions, children, className = '', dimmed = false }) {
  const [showTable, setShowTable] = useState(false);
  const id = useId();
  return (
    <section className={`card chart-card ${className}`} aria-labelledby={id}>
      <header className="chart-card__head">
        <div>
          <h2 id={id} className="card__title">
            {title}
          </h2>
          {subtitle && <p className="card__sub">{subtitle}</p>}
        </div>
        <div className="chart-card__tools">
          <SimTag show={simulated} />
          {actions}
          {table && (
            <button type="button" className="btn btn--ghost btn--sm" aria-pressed={showTable} onClick={() => setShowTable((v) => !v)}>
              {showTable ? 'Chart' : 'Table'}
            </button>
          )}
        </div>
      </header>
      <div className={`chart-card__body ${dimmed ? 'is-dimmed' : ''}`}>{showTable ? <div className="table-wrap">{table}</div> : children}</div>
      {legend && !showTable && <div className="legend">{legend}</div>}
    </section>
  );
}

export function Stat({ label, value, unit, note, children, tone }) {
  return (
    <div className={`stat ${tone ? `stat--${tone}` : ''}`}>
      <div className="stat__label">{label}</div>
      <div className="stat__value">
        {value}
        {unit && <span className="stat__unit">{unit}</span>}
      </div>
      {note && <div className="stat__note">{note}</div>}
      {children}
    </div>
  );
}

export function RegionSelect({ value, onChange, id, label = 'Region', compact = false }) {
  return (
    <label className={`field ${compact ? 'field--compact' : ''}`}>
      <span className={compact ? 'visually-hidden' : 'field__label'}>{label}</span>
      <select id={id} className="select" value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {REGIONS.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Empty({ title, children, action }) {
  return (
    <div className="empty">
      <svg viewBox="0 0 120 40" width="120" height="40" aria-hidden="true" className="empty__art">
        <path d="M2 26h24l6-14 10 22 9-26 7 18h60" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Loading({ label = 'Loading' }) {
  return (
    <div className="loading" role="status">
      <span className="loading__pulse" aria-hidden="true" />
      {label}…
    </div>
  );
}

export function ErrorNote({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="note note--error" role="alert">
      <span>{error.message || 'Something went wrong.'}</span>
      {onRetry && (
        <button className="btn btn--ghost btn--sm" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Segmented({ options, value, onChange, label }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'is-on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function CopyButton({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn--ghost btn--sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          /* clipboard blocked; the text is on screen to select */
        }
      }}
    >
      {done ? 'Copied' : label}
    </button>
  );
}
