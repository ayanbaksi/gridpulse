import { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import '@fontsource/instrument-sans/400.css';
import '@fontsource/instrument-sans/500.css';
import '@fontsource/instrument-sans/600.css';
import '@fontsource/instrument-sans/700.css';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles.css';
import Layout from './components/Layout.jsx';
import { LiveProvider } from './lib/live.jsx';
import { ToastProvider } from './lib/toasts.jsx';
import { registerServiceWorker } from './lib/push.js';
import { Loading } from './components/ui.jsx';
import Dashboard from './pages/Dashboard.jsx';
import NotFound from './pages/NotFound.jsx';

const Planner = lazy(() => import('./pages/Planner.jsx'));
const Jobs = lazy(() => import('./pages/Jobs.jsx'));
const Alerts = lazy(() => import('./pages/Alerts.jsx'));
const Regions = lazy(() => import('./pages/Regions.jsx'));
const History = lazy(() => import('./pages/History.jsx'));
const Developers = lazy(() => import('./pages/Developers.jsx'));

const page = (el) => <Suspense fallback={<div className="page"><Loading /></div>}>{el}</Suspense>;

registerServiceWorker();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <LiveProvider>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<Dashboard />} />
              <Route path="plan" element={page(<Planner />)} />
              <Route path="jobs" element={page(<Jobs />)} />
              <Route path="alerts" element={page(<Alerts />)} />
              <Route path="regions" element={page(<Regions />)} />
              <Route path="history" element={page(<History />)} />
              <Route path="developers" element={page(<Developers />)} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </LiveProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>,
);
