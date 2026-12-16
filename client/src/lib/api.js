// Fetch helpers. Anything a person saves lives in a workspace whose key this browser keeps.
const WS_KEY = 'gridpulse:workspace';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error;
  }
}

export const getWorkspaceKey = () => localStorage.getItem(WS_KEY);
export const setWorkspaceKey = (key) => (key ? localStorage.setItem(WS_KEY, key) : localStorage.removeItem(WS_KEY));

export async function api(method, path, body, { workspace = false } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (workspace) {
    const key = getWorkspaceKey();
    if (key) headers['x-workspace-key'] = key;
  }
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

let creating = null;
/** The workspace key for this browser: the demo workspace on a demo server, otherwise a new one made on first save. */
export async function ensureWorkspace(config) {
  const existing = getWorkspaceKey();
  if (existing) return existing;
  if (config?.demoWorkspaceKey) {
    setWorkspaceKey(config.demoWorkspaceKey);
    return config.demoWorkspaceKey;
  }
  creating ??= api('POST', '/api/workspaces', { name: 'My workspace' }).then((ws) => {
    setWorkspaceKey(ws.key);
    return ws.key;
  });
  try {
    return await creating;
  } finally {
    creating = null;
  }
}

export const wsApi = (method, path, body) => api(method, path, body, { workspace: true });
