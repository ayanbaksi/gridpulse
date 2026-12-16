// Hand-rolled SVG charts. Rules they follow (from the data-viz method this app uses):
// one y-axis per chart, thin marks (2px lines, bars ≤24px with 4px rounded data-ends),
// hairline solid gridlines, a dashed reference line only for "now" and averages, a hover
// layer that is also reachable from the keyboard (one tab stop, arrow keys move), and every
// chart has a table twin in its card. Text never wears a series colour.
import { useId, useMemo, useState } from 'react';
import { fmtDayTime, fmtShortDay, fmtTime } from '../../../shared/format.js';
import { useWidth } from '../lib/hooks.js';
import { rampColor, rampStops, RAMP_MAX, ticks } from '../lib/scale.js';

const ukParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: 'numeric', minute: 'numeric', weekday: 'short', hourCycle: 'h23' });
const partsOf = (ms) => Object.fromEntries(ukParts.formatToParts(ms).map((p) => [p.type, p.value]));

function Tooltip({ x, width, children, top = 8 }) {
  const w = 190;
  const left = Math.max(0, Math.min(width - w, x - w / 2));
  return (
    <div className="tip" style={{ left, top, width: w }} aria-hidden="true">
      {children}
    </div>
  );
}

function Watermark({ show, x, y }) {
  if (!show) return null;
  return (
    <text x={x} y={y} textAnchor="end" className="watermark">
      SIMULATED DATA
    </text>
  );
}

/** Keyboard navigation for a chart with `count` positions. Returns props for the focusable wrapper. */
function useKeyNav(count, active, setActive, { start = 0, page = 6 } = {}) {
  return {
    tabIndex: 0,
    onFocus: () => active === null && setActive(Math.min(count - 1, Math.max(0, start))),
    onBlur: () => setActive(null),
    onKeyDown: (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: 1, ArrowDown: -1, PageUp: page, PageDown: -page }[e.key];
      if (step !== undefined) {
        e.preventDefault();
        setActive((i) => Math.max(0, Math.min(count - 1, (i ?? start) + step)));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setActive(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setActive(count - 1);
      } else if (e.key === 'Escape') setActive(null);
    },
  };
}

// ---------------------------------------------------------------- forecast line

/**
 * 48-hour intensity line with a "now" reference line and shaded windows.
 * `bands`: [{ from, to, label, tone: 'green' | 'best' | 'base' }]
 */
export function ForecastChart({ periods, now, bands = [], height = 260, simulated = false, ariaLabel }) {
  const [ref, width] = useWidth(720);
  const [active, setActive] = useState(null);
  const descId = useId();
  const m = { top: 30, right: 14, bottom: 30, left: 44 };
  const w = Math.max(10, width - m.left - m.right);
  const h = height - m.top - m.bottom;

  const geo = useMemo(() => {
    if (!periods?.length) return null;
    const t0 = periods[0].from;
    const t1 = periods.at(-1).to;
    const values = periods.map((p) => p.intensity);
    const { top, ticks: yTicks } = ticks(Math.max(...values, 50), 4);
    const x = (t) => m.left + ((t - t0) / (t1 - t0)) * w;
    const y = (v) => m.top + h - (v / top) * h;
    const pts = periods.map((p) => [x((p.from + p.to) / 2), y(p.intensity)]);
    const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
    const area = `${line}L${pts.at(-1)[0].toFixed(1)},${m.top + h}L${pts[0][0].toFixed(1)},${m.top + h}Z`;
    // Label every 3, 6, 12 or 24 hours, whichever keeps labels about 48px apart or more.
    const pxPerHour = w / ((t1 - t0) / 3600_000);
    const stepH = [3, 6, 12, 24].find((s) => s * pxPerHour >= 48) ?? 24;
    const xTicks = periods
      .filter((p) => {
        const parts = partsOf(p.from);
        return Number(parts.minute) === 0 && Number(parts.hour) % stepH === 0;
      })
      .map((p) => {
        const parts = partsOf(p.from);
        return { x: x(p.from), label: Number(parts.hour) === 0 ? parts.weekday : `${parts.hour.padStart(2, '0')}:00`, major: Number(parts.hour) === 0 };
      });
    return { t0, t1, x, y, pts, line, area, yTicks, xTicks, top };
  }, [periods, w, h]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!geo) return <div className="chart-empty">No forecast yet</div>;
  const nowIdx = Math.max(0, periods.findIndex((p) => p.to > now));
  const nowX = Math.max(m.left, Math.min(m.left + w, geo.x(now)));
  const nav = useKeyNav(periods.length, active, setActive, { start: nowIdx, page: 6 });
  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    let best = 0;
    for (let i = 1; i < geo.pts.length; i++) if (Math.abs(geo.pts[i][0] - px) < Math.abs(geo.pts[best][0] - px)) best = i;
    setActive(best);
  };
  const a = active !== null ? periods[active] : null;
  const isPast = (p) => p.to <= now;

  return (
    <div className="chart" ref={ref}>
      <div
        className="chart__focus"
        role="group"
        aria-label={ariaLabel ?? 'Carbon intensity forecast'}
        aria-describedby={descId}
        {...nav}
        onPointerMove={onMove}
        onPointerLeave={() => setActive(null)}
      >
        <svg width={width} height={height} className="chart__svg" aria-hidden="true">
          {bands.map((b, i) => {
            // 1px inset on each side keeps neighbouring windows visibly separate.
            const bx = Math.max(m.left, geo.x(b.from)) + 1;
            const bw = Math.max(2, Math.min(m.left + w, geo.x(b.to)) - bx - 1);
            return (
              <g key={i} className={`band band--${b.tone ?? 'green'}`}>
                <rect x={bx} y={m.top} width={bw} height={h} rx="3" />
                {b.label && bw > 26 && (
                  <text x={bx + bw / 2} y={m.top - 8} textAnchor="middle" className="band__label">
                    {b.label}
                  </text>
                )}
              </g>
            );
          })}
          {geo.yTicks.map((t) => (
            <g key={t}>
              <line x1={m.left} x2={m.left + w} y1={geo.y(t)} y2={geo.y(t)} className={t === 0 ? 'axis' : 'grid'} />
              <text x={m.left - 8} y={geo.y(t) + 4} textAnchor="end" className="tick">
                {t}
              </text>
            </g>
          ))}
          {geo.xTicks.map((t) => (
            <text key={t.x} x={t.x} y={height - 9} textAnchor="middle" className={`tick ${t.major ? 'tick--major' : ''}`}>
              {t.label}
            </text>
          ))}
          <path d={geo.area} className="series-area" />
          <path d={geo.line} className="series-line" />
          <line x1={nowX} x2={nowX} y1={m.top - 2} y2={m.top + h} className="refline" />
          <text x={nowX + 6} y={m.top + 12} className="refline__label">
            Now
          </text>
          {a && (
            <g>
              <line x1={geo.pts[active][0]} x2={geo.pts[active][0]} y1={m.top} y2={m.top + h} className="crosshair" />
              <circle cx={geo.pts[active][0]} cy={geo.pts[active][1]} r="5" className="dot" />
            </g>
          )}
          <Watermark show={simulated} x={m.left + w - 4} y={m.top + h - 8} />
        </svg>
        {a && (
          <Tooltip x={geo.pts[active][0]} width={width}>
            <div className="tip__value">
              {Math.round(a.intensity)} <span>gCO2/kWh</span>
            </div>
            <div className="tip__row">{a.index}</div>
            <div className="tip__row tip__muted">
              {fmtDayTime(a.from)}–{fmtTime(a.to)} · {isPast(a) || a.actual !== null ? 'measured' : 'forecast'}
            </div>
          </Tooltip>
        )}
      </div>
      <p id={descId} className="visually-hidden">
        Line chart of carbon intensity in grams of CO2 per kilowatt-hour, every 30 minutes from {fmtDayTime(geo.t0)} to {fmtDayTime(geo.t1)}. Use the arrow keys to move between periods. The table view lists every value.
      </p>
      <div className="visually-hidden" aria-live="polite">
        {a ? `${fmtDayTime(a.from)}: ${Math.round(a.intensity)} grams, ${a.index}` : ''}
      </div>
    </div>
  );
}

export function ForecastTable({ periods, now }) {
  return (
    <table className="table">
      <caption className="visually-hidden">Carbon intensity by 30-minute period</caption>
      <thead>
        <tr>
          <th scope="col">Period (UK time)</th>
          <th scope="col" className="num">gCO2/kWh</th>
          <th scope="col">Index</th>
          <th scope="col">Type</th>
        </tr>
      </thead>
      <tbody>
        {periods.map((p) => (
          <tr key={p.from} className={p.from <= now && now < p.to ? 'is-now' : ''}>
            <td>
              {fmtDayTime(p.from)}–{fmtTime(p.to)}
            </td>
            <td className="num">{Math.round(p.intensity)}</td>
            <td>{p.index}</td>
            <td>{p.actual !== null && p.actual !== undefined ? 'measured' : 'forecast'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------- columns

/** Vertical columns for one series. `data`: [{ key, label, value, detail }] */
export function ColumnChart({ data, height = 220, format = (v) => v, unit = '', refLine = null, labelEvery = 1, highlight = null, simulated = false, ariaLabel }) {
  const [ref, width] = useWidth(640);
  const [active, setActive] = useState(null);
  const m = { top: 22, right: 12, bottom: 28, left: 48 };
  const w = Math.max(10, width - m.left - m.right);
  const h = height - m.top - m.bottom;
  const values = data.map((d) => d.value ?? 0);
  const { top, ticks: yTicks } = ticks(Math.max(...values, refLine?.value ?? 0, 1), 4);
  const band = w / Math.max(1, data.length);
  const barW = Math.max(3, Math.min(24, band - 2));
  const y = (v) => m.top + h - (v / top) * h;
  const nav = useKeyNav(data.length, active, setActive, { start: data.length - 1, page: 7 });
  const a = active !== null ? data[active] : null;

  const barPath = (x, v) => {
    const yTop = y(v);
    const hh = m.top + h - yTop;
    if (hh <= 0) return '';
    const r = Math.min(4, barW / 2, hh);
    return `M${x},${m.top + h}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + barW - r}Q${x + barW},${yTop} ${x + barW},${yTop + r}V${m.top + h}Z`;
  };

  return (
    <div className="chart" ref={ref}>
      <div className="chart__focus" role="group" aria-label={ariaLabel} {...nav} onPointerLeave={() => setActive(null)}>
        <svg width={width} height={height} className="chart__svg" aria-hidden="true">
          {yTicks.map((t) => (
            <g key={t}>
              <line x1={m.left} x2={m.left + w} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis' : 'grid'} />
              <text x={m.left - 8} y={y(t) + 4} textAnchor="end" className="tick">
                {format(t)}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const x = m.left + i * band + (band - barW) / 2;
            return (
              <g key={d.key} onPointerEnter={() => setActive(i)}>
                <rect x={m.left + i * band} y={m.top} width={band} height={h} fill="transparent" />
                {d.value !== null && d.value !== undefined && <path d={barPath(x, d.value)} className={`bar ${highlight === d.key ? 'bar--accent' : ''} ${active === i ? 'is-active' : ''}`} />}
                {i % labelEvery === 0 && (
                  <text x={x + barW / 2} y={height - 9} textAnchor="middle" className="tick">
                    {d.label}
                  </text>
                )}
              </g>
            );
          })}
          {refLine && (
            <g>
              <line x1={m.left} x2={m.left + w} y1={y(refLine.value)} y2={y(refLine.value)} className="refline" />
              <text x={m.left + w} y={y(refLine.value) - 6} textAnchor="end" className="refline__label">
                {refLine.label}
              </text>
            </g>
          )}
          <Watermark show={simulated} x={m.left + w - 4} y={m.top + 12} />
        </svg>
        {a && (
          <Tooltip x={m.left + active * band + band / 2} width={width} top={4}>
            <div className="tip__value">
              {a.value === null ? 'No data' : format(a.value)} <span>{unit}</span>
            </div>
            <div className="tip__row tip__muted">{a.detail ?? a.label}</div>
          </Tooltip>
        )}
      </div>
      <div className="visually-hidden" aria-live="polite">
        {a ? `${a.detail ?? a.label}: ${a.value === null ? 'no data' : format(a.value)} ${unit}` : ''}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- ranked bars (HTML)

/** Horizontal bars on one baseline, for comparing parts or regions. `emphasis` highlights one row. */
export function RankedBars({ items, max, format = (v) => v, unit = '', emphasis = null, onSelect }) {
  const top = max ?? Math.max(...items.map((i) => i.value), 1);
  return (
    <ul className="ranked" data-emphasis={emphasis !== null ? 'on' : 'off'}>
      {items.map((item) => {
        const pct = Math.max(0, Math.min(100, (item.value / top) * 100));
        const content = (
          <>
            <span className="ranked__label">{item.label}</span>
            <span className="ranked__track">
              <span className={`ranked__bar ${emphasis === item.key ? 'is-emphasis' : ''}`} style={{ width: `${pct}%` }} />
            </span>
            <span className="ranked__value">
              {format(item.value)}
              {unit && <span className="ranked__unit">{unit}</span>}
            </span>
            <span className="ranked__extra">{item.extra}</span>
          </>
        );
        return (
          <li key={item.key} className={emphasis === item.key ? 'is-emphasis' : ''} title={item.title}>
            {onSelect ? (
              <button type="button" className="ranked__row" onClick={() => onSelect(item.key)} aria-pressed={emphasis === item.key}>
                {content}
              </button>
            ) : (
              <div className="ranked__row">{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------- tall segmented bar

/** One whole split into six fixed groups (categorical slots 1-6, never re-ordered). */
export function MixBar({ groups }) {
  const [ref, width] = useWidth(600);
  const [active, setActive] = useState(null);
  const shown = groups.filter((g) => g.perc > 0);
  const total = shown.reduce((s, g) => s + g.perc, 0) || 1;
  const gap = 2;
  const usable = width - gap * (shown.length - 1);
  let x = 0;
  const segs = shown.map((g) => {
    const segW = (g.perc / total) * usable;
    const seg = { ...g, x, w: segW, slot: groups.findIndex((o) => o.group === g.group) + 1 };
    x += segW + gap;
    return seg;
  });
  const a = active !== null ? segs[active] : null;
  return (
    <div className="mixbar" ref={ref}>
      <div className="chart__focus" role="group" aria-label={`Generation mix: ${shown.map((g) => `${g.label} ${g.perc}%`).join(', ')}`} {...useKeyNav(segs.length, active, setActive)} onPointerLeave={() => setActive(null)}>
        <div className="mixbar__track">
          {segs.map((s, i) => (
            <div
              key={s.group}
              className={`mixbar__seg cat-${s.slot} ${active === i ? 'is-active' : ''}`}
              style={{ left: s.x, width: s.w }}
              onPointerEnter={() => setActive(i)}
            >
              {s.w > String(Math.round(s.perc)).length * 8 + 22 && <span>{Math.round(s.perc)}%</span>}
            </div>
          ))}
        </div>
        {a && (
          <Tooltip x={a.x + a.w / 2} width={width} top={34}>
            <div className="tip__value">
              {a.perc}% <span>of generation</span>
            </div>
            <div className="tip__row tip__muted">{a.label}</div>
          </Tooltip>
        )}
      </div>
      <ul className="legend legend--inline" aria-hidden="true">
        {segs.map((s) => (
          <li key={s.group}>
            <span className={`swatch cat-${s.slot}`} />
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- heatmap

/** Hour (columns) × day (rows), filled on the sequential ramp. `rows`: [{ day, start, hours: [24 values] }] */
export function Heatmap({ rows, theme, simulated = false }) {
  const [ref, width] = useWidth(720);
  const [active, setActive] = useState(null); // index into the flattened grid
  const labelW = 58;
  const cell = Math.max(8, Math.floor((width - labelW) / 24));
  const cellH = Math.max(10, Math.min(18, cell));
  const gridW = cell * 24;
  const height = rows.length * cellH + 26;
  const count = rows.length * 24;
  const nav = {
    tabIndex: 0,
    onFocus: () => active === null && setActive((rows.length - 1) * 24 + 12),
    onBlur: () => setActive(null),
    onKeyDown: (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 24, ArrowUp: -24 }[e.key];
      if (d !== undefined) {
        e.preventDefault();
        setActive((i) => Math.max(0, Math.min(count - 1, (i ?? 0) + d)));
      } else if (e.key === 'Escape') setActive(null);
    },
  };
  const a = active !== null ? { row: rows[Math.floor(active / 24)], hour: active % 24 } : null;
  const aValue = a ? a.row.hours[a.hour] : null;

  return (
    <div className="chart" ref={ref}>
      <div className="chart__focus" role="group" aria-label="Heatmap of average carbon intensity by hour of day and date. Arrow keys move between cells." {...nav} onPointerLeave={() => setActive(null)}>
        <svg width={labelW + gridW} height={height} className="chart__svg" aria-hidden="true">
          {rows.map((r, ri) => (
            <g key={r.day}>
              {(ri % Math.ceil(14 / cellH) === 0 || ri === rows.length - 1) && (
                <text x={labelW - 8} y={ri * cellH + cellH / 2 + 4} textAnchor="end" className="tick">
                  {fmtShortDay(r.start + 12 * 3600_000)}
                </text>
              )}
              {r.hours.map((v, h) => {
                const idx = ri * 24 + h;
                return (
                  <rect
                    key={h}
                    x={labelW + h * cell + 1}
                    y={ri * cellH + 1}
                    width={cell - 2}
                    height={cellH - 2}
                    rx="2"
                    className={v === null ? 'heat heat--empty' : `heat ${active === idx ? 'is-active' : ''}`}
                    style={v === null ? undefined : { fill: rampColor(v, theme).fill }}
                    onPointerEnter={() => setActive(idx)}
                  />
                );
              })}
            </g>
          ))}
          {[0, 6, 12, 18, 23].map((h) => (
            <text key={h} x={labelW + h * cell + cell / 2} y={height - 8} textAnchor="middle" className="tick">
              {String(h).padStart(2, '0')}:00
            </text>
          ))}
        </svg>
        {a && (
          <Tooltip x={labelW + a.hour * cell + cell / 2} width={labelW + gridW} top={Math.max(0, Math.floor(active / 24) * cellH - 74)}>
            <div className="tip__value">
              {aValue === null ? 'No data' : Math.round(aValue)} {aValue !== null && <span>gCO2/kWh</span>}
            </div>
            <div className="tip__row tip__muted">
              {fmtShortDay(a.row.start + 12 * 3600_000)}, {String(a.hour).padStart(2, '0')}:00–{String((a.hour + 1) % 24).padStart(2, '0')}:00
            </div>
          </Tooltip>
        )}
      </div>
      <div className="visually-hidden" aria-live="polite">
        {a ? `${fmtShortDay(a.row.start + 12 * 3600_000)} ${a.hour}:00, ${aValue === null ? 'no data' : `${Math.round(aValue)} grams`}` : ''}
      </div>
      {simulated && <div className="watermark-html">Simulated data</div>}
    </div>
  );
}

/** Legend for the sequential ramp: a gradient bar with its domain. */
export function RampLegend({ theme, label = 'gCO2/kWh' }) {
  const stops = rampStops(theme);
  return (
    <div className="ramp">
      <span className="ramp__end">0</span>
      <span className="ramp__bar" style={{ background: `linear-gradient(90deg, ${stops.join(', ')})` }} />
      <span className="ramp__end">{RAMP_MAX}+</span>
      <span className="ramp__label">{label}</span>
    </div>
  );
}

// ---------------------------------------------------------------- cartogram

/** Great Britain's 14 DNO regions as tiles, roughly where they sit, filled on the sequential ramp. */
export function Cartogram({ regions, theme, selected, onSelect, simulated }) {
  const tiles = regions.filter((r) => r.tile);
  return (
    <div className="cartogram-wrap">
      <div className="cartogram" role="list">
        {tiles.map((r) => {
          const { fill, ink } = rampColor(r.intensity, theme);
          return (
            <button
              key={r.id}
              role="listitem"
              type="button"
              className={`tile ${selected === r.id ? 'is-selected' : ''}`}
              style={{ gridColumn: r.tile[0] + 1, gridRow: r.tile[1] + 1, background: fill, color: ink }}
              onClick={() => onSelect?.(r.id)}
              aria-pressed={selected === r.id}
              aria-label={`${r.name}: ${r.intensity} grams per kilowatt-hour, ${r.index}`}
            >
              <span className="tile__name">{r.short}</span>
              <span className="tile__value">{r.intensity}</span>
            </button>
          );
        })}
      </div>
      {simulated && <div className="watermark-html">Simulated data</div>}
    </div>
  );
}
