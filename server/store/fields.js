// Field map shared by every store: API field → [column, kind]. Both the SQLite and the
// PostgreSQL store read and write rows through it, so the two return identical shapes.
// kind: t text, i integer, r real, b boolean, j json
export const TABLES = {
  workspaces: { id: ['id', 't'], keyHash: ['key_hash', 't'], name: ['name', 't'], isDemo: ['is_demo', 'b'], createdAt: ['created_at', 'i'] },
  jobs: {
    id: ['id', 't'], workspaceId: ['workspace_id', 't'], name: ['name', 't'], preset: ['preset', 't'], regionId: ['region_id', 'i'],
    durationMin: ['duration_min', 'i'], deadline: ['deadline', 'i'], kwh: ['kwh', 'r'], status: ['status', 't'],
    slotStart: ['slot_start', 'i'], slotEnd: ['slot_end', 'i'], slotAvg: ['slot_avg', 'r'], baselineAvg: ['baseline_avg', 'r'],
    savedG: ['saved_g', 'r'], revisions: ['revisions', 'i'], history: ['history_json', 'j'], createdAt: ['created_at', 'i'],
    updatedAt: ['updated_at', 'i'], dueAt: ['due_at', 'i'], doneAt: ['done_at', 'i'],
  },
  alerts: {
    id: ['id', 't'], workspaceId: ['workspace_id', 't'], type: ['type', 't'], regionId: ['region_id', 'i'], threshold: ['threshold', 'r'],
    windowHours: ['window_hours', 'r'], enabled: ['enabled', 'b'], state: ['state_json', 'j'], lastFiredAt: ['last_fired_at', 'i'],
    fireCount: ['fire_count', 'i'], createdAt: ['created_at', 'i'],
  },
  apiKeys: {
    id: ['id', 't'], workspaceId: ['workspace_id', 't'], name: ['name', 't'], prefix: ['prefix', 't'], keyHash: ['key_hash', 't'],
    createdAt: ['created_at', 'i'], lastUsedAt: ['last_used_at', 'i'], useCount: ['use_count', 'i'], revokedAt: ['revoked_at', 'i'],
  },
  webhooks: {
    id: ['id', 't'], workspaceId: ['workspace_id', 't'], url: ['url', 't'], events: ['events_json', 'j'], regionId: ['region_id', 'i'],
    threshold: ['threshold', 'r'], windowHours: ['window_hours', 'r'], secret: ['secret', 't'], enabled: ['enabled', 'b'],
    state: ['state_json', 'j'], createdAt: ['created_at', 'i'],
  },
  deliveries: {
    id: ['id', 't'], webhookId: ['webhook_id', 't'], workspaceId: ['workspace_id', 't'], event: ['event', 't'], payload: ['payload', 'j'],
    status: ['status', 't'], attempts: ['attempts', 'i'], responseStatus: ['response_status', 'i'], error: ['error', 't'],
    durationMs: ['duration_ms', 'i'], nextAttemptAt: ['next_attempt_at', 'i'], createdAt: ['created_at', 'i'], updatedAt: ['updated_at', 'i'],
  },
};
export const SQL_TABLE = { workspaces: 'workspaces', jobs: 'jobs', alerts: 'alerts', apiKeys: 'api_keys', webhooks: 'webhooks', deliveries: 'webhook_deliveries' };
