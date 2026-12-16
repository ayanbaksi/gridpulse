import { Link } from 'react-router-dom';
import { useDocumentTitle } from '../lib/hooks.js';

export default function NotFound() {
  useDocumentTitle('Not found');
  return (
    <div className="page notfound">
      <svg viewBox="0 0 320 80" className="notfound__art" aria-hidden="true">
        <path d="M4 50h70l10-28 14 40 12-34 10 22h30" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M150 50h166" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray="2 10" opacity=".5" />
      </svg>
      <p className="eyebrow">404</p>
      <h1 className="title">This line has gone quiet</h1>
      <p className="lede">There's no page at this address. The grid is still running, though.</p>
      <div className="row">
        <Link className="btn btn--primary" to="/">
          See the grid now
        </Link>
        <Link className="btn btn--ghost" to="/plan">
          Plan a job
        </Link>
      </div>
    </div>
  );
}
