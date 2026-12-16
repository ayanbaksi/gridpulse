// Live data: one Socket.IO connection for the app, the server clock (which runs fast in
// the demo), the selected region's state and the all-regions overview.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api, ensureWorkspace, getWorkspaceKey } from './api.js';

const LiveContext = createContext(null);
const REGION_KEY = 'gridpulse:region';

export function LiveProvider({ children }) {
  const [config, setConfig] = useState(null);
  const [configError, setConfigError] = useState(null);
  const [regionId, setRegionIdState] = useState(() => {
    const saved = Number(localStorage.getItem(REGION_KEY));
    return Number.isInteger(saved) && saved >= 0 && saved <= 14 ? saved : 0;
  });
  const [state, setState] = useState(null);
  const [stateError, setStateError] = useState(null);
  const [overview, setOverview] = useState(null);
  const [connected, setConnected] = useState(true);
  const [workspaceKey, setWorkspaceKey] = useState(() => getWorkspaceKey());
  const clockRef = useRef({ now: Date.now(), at: Date.now(), speed: 1 });
  const socketRef = useRef(null);
  const listeners = useRef(new Map());
  const regionRef = useRef(regionId);
  regionRef.current = regionId;

  const syncClock = (now, speed) => {
    if (Number.isFinite(now)) clockRef.current = { now, at: Date.now(), speed: speed ?? clockRef.current.speed };
  };

  useEffect(() => {
    api('GET', '/api/config')
      .then((c) => {
        syncClock(c.clock.now, c.clock.speed);
        setConfig(c);
        if (!getWorkspaceKey() && c.demoWorkspaceKey) ensureWorkspace(c).then(setWorkspaceKey);
      })
      .catch((err) => setConfigError(err));
  }, []);

  useEffect(() => {
    const socket = io({ transports: ['websocket', 'polling'] });
    socketRef.current = socket;
    let downTimer = null;
    socket.on('connect', () => {
      clearTimeout(downTimer);
      setConnected(true);
      socket.emit('region:watch', regionRef.current, (s) => (s && !s.error ? (syncClock(s.now), setState(s)) : null));
      const key = getWorkspaceKey();
      if (key) socket.emit('workspace:join', key, () => {});
    });
    socket.on('disconnect', () => {
      downTimer = setTimeout(() => setConnected(false), 1500);
    });
    socket.on('hello', (h) => syncClock(h.clock.now, h.clock.speed));
    socket.on('overview', (o) => {
      syncClock(o.now);
      setOverview(o);
    });
    socket.on('state', (s) => {
      if (s.region.id !== regionRef.current) return;
      syncClock(s.now);
      setState(s);
    });
    for (const event of ['notify', 'jobs:changed', 'alerts:changed', 'deliveries:changed']) {
      socket.on(event, (payload) => listeners.current.get(event)?.forEach((fn) => fn(payload)));
    }
    return () => {
      clearTimeout(downTimer);
      socket.close();
    };
  }, []);

  // Region changes: ask the socket (it also subscribes us to updates), with HTTP as a fallback.
  useEffect(() => {
    localStorage.setItem(REGION_KEY, String(regionId));
    setStateError(null);
    setState((s) => (s && s.region.id === regionId ? s : s ? { ...s, stale: true } : s));
    let done = false;
    const socket = socketRef.current;
    if (socket?.connected) socket.emit('region:watch', regionId, (s) => {
      if (s && !s.error) {
        done = true;
        syncClock(s.now);
        setState(s);
      }
    });
    const t = setTimeout(() => {
      if (done) return;
      api('GET', `/api/state?region=${regionId}`)
        .then((s) => {
          syncClock(s.now);
          setState(s);
        })
        .catch((err) => setStateError(err));
    }, socket?.connected ? 1500 : 0);
    return () => clearTimeout(t);
  }, [regionId]);

  useEffect(() => {
    if (!overview) api('GET', '/api/overview').then(setOverview).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (workspaceKey && socketRef.current?.connected) socketRef.current.emit('workspace:join', workspaceKey, () => {});
  }, [workspaceKey]);

  const on = useCallback((event, fn) => {
    if (!listeners.current.has(event)) listeners.current.set(event, new Set());
    listeners.current.get(event).add(fn);
    return () => listeners.current.get(event).delete(fn);
  }, []);

  const value = useMemo(
    () => ({
      config,
      configError,
      regionId,
      setRegionId: setRegionIdState,
      state: state && state.region.id === regionId ? state : null,
      staleState: state,
      stateError,
      overview,
      connected,
      on,
      clockRef,
      workspaceKey,
      async workspace() {
        const key = await ensureWorkspace(config);
        if (key !== workspaceKey) setWorkspaceKey(key);
        return key;
      },
    }),
    [config, configError, regionId, state, stateError, overview, connected, on, workspaceKey],
  );
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);

/** The server's "now", ticking. In the demo it runs DEMO_SPEED times faster than the wall clock. */
export function useNow(everyMs = 1000) {
  const { clockRef } = useLive();
  const read = () => {
    const c = clockRef.current;
    return c.now + (Date.now() - c.at) * c.speed;
  };
  const [now, setNow] = useState(read);
  useEffect(() => {
    const t = setInterval(() => setNow(read()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]); // eslint-disable-line react-hooks/exhaustive-deps
  return now;
}

/** Subscribe to a workspace socket event for the lifetime of a component. */
export function useLiveEvent(event, fn) {
  const { on } = useLive();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => on(event, (p) => ref.current(p)), [on, event]);
}
