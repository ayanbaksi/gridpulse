import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

/** Width of an element, kept up to date with a ResizeObserver. */
export function useWidth(initial = 640) {
  const ref = useRef(null);
  const [width, setWidth] = useState(initial);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width || initial);
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(200, entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [initial]);
  return [ref, width];
}

/** Load something asynchronously; `reload()` fetches again while keeping the old data on screen. */
export function useLoader(load, deps) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const reload = useCallback(() => {
    const n = ++seq.current;
    setLoading(true);
    return load()
      .then((d) => {
        if (n !== seq.current) return;
        setData(d);
        setError(null);
      })
      .catch((err) => n === seq.current && setError(err))
      .finally(() => n === seq.current && setLoading(false));
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

// One theme for the whole app, shared through a tiny external store so every chart repaints.
const themeListeners = new Set();
const readTheme = () => document.documentElement.dataset.theme || 'dark';
function writeTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('gridpulse:theme', theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0b1013' : '#f3f1ea');
  themeListeners.forEach((fn) => fn());
}
export function useTheme() {
  const theme = useSyncExternalStore((fn) => (themeListeners.add(fn), () => themeListeners.delete(fn)), readTheme);
  return [theme, writeTheme];
}

export function useDocumentTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} · GridPulse` : 'GridPulse';
  }, [title]);
}
