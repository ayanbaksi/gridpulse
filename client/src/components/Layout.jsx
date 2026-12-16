import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useEffect } from 'react';
import { useLive, useLiveEvent } from '../lib/live.jsx';
import { useTheme } from '../lib/hooks.js';
import { useToast } from '../lib/toasts.jsx';
import { fmtTime } from '../../../shared/format.js';

const NAV = [
  { to: '/', label: 'Now', end: true },
  { to: '/plan', label: 'Plan' },
  { to: '/jobs', label: 'Jobs' },
  { to: '/alerts', label: 'Alerts' },
  { to: '/regions', label: 'Regions' },
  { to: '/history', label: 'History' },
  { to: '/developers', label: 'Developers' },
];

export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 40 24" width="40" height="24" aria-hidden="true">
      <path d="M1 14h8l3-8 6 16 5-14 3 6h13" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ThemeToggle() {
  const [theme, setTheme] = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="icon-btn" onClick={() => setTheme(next)} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      {theme === 'dark' ? (
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}

function Banners() {
  const { connected, overview, staleState, config } = useLive();
  const source = staleState ?? overview;
  return (
    <>
      {!connected && (
        <div className="banner banner--warn" role="status">
          <span className="banner__pulse" aria-hidden="true" />
          Reconnecting to GridPulse. Live updates are paused; the numbers below may be out of date.
        </div>
      )}
      {source?.simulated && (
        <div className="banner banner--sim" role="note">
          <strong>Simulated data.</strong>{' '}
          {source.fallback
            ? `The Carbon Intensity API can't be reached right now, so GridPulse is showing its simulator until it comes back. None of these numbers are real measurements.`
            : config?.demo
              ? `This is the demo: a simulated grid on a clock running ${config.clock.speed}× faster than real time. None of these numbers are real measurements.`
              : 'This server runs on simulated data. None of these numbers are real measurements.'}
        </div>
      )}
    </>
  );
}

export default function Layout() {
  const { overview, config } = useLive();
  const toast = useToast();
  const location = useLocation();
  useLiveEvent('notify', (n) => toast({ title: n.title, body: n.body, tone: n.kind === 'job_due' ? 'accent' : 'info' }));
  useEffect(() => {
    document.getElementById('main')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <div className="top__inner">
          <NavLink to="/" className="brand" aria-label="GridPulse home">
            <Logo />
            <span className="brand__name">GridPulse</span>
          </NavLink>
          <nav className="nav" aria-label="Main">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav__link ${isActive ? 'is-active' : ''}`}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="top__right">
            {overview && (
              <span className="top__updated" title="When GridPulse last fetched the grid data">
                <span className="live-dot" aria-hidden="true" />
                {fmtTime(overview.updatedAt)}
              </span>
            )}
            <ThemeToggle />
          </div>
        </div>
      </header>
      <Banners />
      <main id="main" tabIndex={-1} className="main">
        <Outlet />
      </main>
      <footer className="foot">
        <div>
          Grid data: <a href="https://carbonintensity.org.uk/">Carbon Intensity API</a> by National Grid ESO, covering Great Britain (CC BY 4.0). Times are UK time.
          {config?.demo && ' This server is running the demo with simulated data.'}
        </div>
        <div>
          <a href="https://github.com/ayanbaksi/gridpulse">Source on GitHub</a> · MIT licence
        </div>
      </footer>
    </div>
  );
}
