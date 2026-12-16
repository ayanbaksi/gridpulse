// Webhook delivery: HMAC-SHA256 signed POSTs, retried with exponential backoff, every
// attempt recorded in the delivery log. Deliveries live in the store, so retries survive
// a restart.
import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { newId, safeEqual } from './keys.js';

export const WEBHOOK_EVENTS = ['green_window_started', 'intensity_below'];
export const SIGNATURE_HEADER = 'x-gridpulse-signature';

/** Signature header value: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. */
export function signPayload(secret, body, timestampSec) {
  const v1 = createHmac('sha256', secret).update(`${timestampSec}.${body}`).digest('hex');
  return `t=${timestampSec},v1=${v1}`;
}

/** Check a signature header against the raw body. Rejects anything older than `toleranceSec`. */
export function verifySignature(secret, body, header, { toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const parts = Object.fromEntries(
    String(header ?? '')
      .split(',')
      .map((kv) => kv.trim().split('='))
      .filter((kv) => kv.length === 2),
  );
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1) return false;
  if (Math.abs(nowSec - t) > toleranceSec) return false;
  return safeEqual(signPayload(secret, body, t).split('v1=')[1], parts.v1);
}

const PRIVATE_V4 = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./];

/** Webhook targets must be http(s) URLs; private and loopback hosts are refused unless allowed. */
export function validateWebhookUrl(value, { allowPrivate = false } = {}) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return 'Enter a full URL, like https://example.com/hooks/gridpulse';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Webhook URLs must use http or https';
  if (url.username || url.password) return 'Put credentials in the URL path or a query parameter, not before the host';
  if (String(value).length > 500) return 'That URL is too long';
  if (allowPrivate) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return 'Webhooks cannot point at local or internal hosts';
  if (isIP(host) === 4 && PRIVATE_V4.some((re) => re.test(host))) return 'Webhooks cannot point at private IP addresses';
  if (isIP(host) === 6 && (host === '::1' || host === '::' || /^f[cd]/.test(host) || host.startsWith('fe80') || host.startsWith('::ffff:'))) return 'Webhooks cannot point at private IP addresses';
  return null;
}

/**
 * @param retryDelaysMs delays before the 2nd, 3rd, ... attempt. Defaults: 30 s, 2 min, 10 min, 1 h.
 */
export function createWebhookDispatcher({
  store,
  fetch: fetchImpl = globalThis.fetch,
  clock = { now: () => Date.now() },
  retryDelaysMs = [30_000, 120_000, 600_000, 3_600_000],
  timeoutMs = 10_000,
  onDelivery = () => {},
  logger = console,
}) {
  const maxAttempts = retryDelaysMs.length + 1;
  // In clock time: the demo clock runs `speed` times faster than the request timeout.
  const leaseMs = () => (timeoutMs + 30_000) * (clock.speed ?? 1);
  const inFlight = new Set();

  function buildEvent(webhook, type, data, now) {
    return { id: newId('evt'), type, createdAt: new Date(now).toISOString(), webhookId: webhook.id, data };
  }

  async function attempt(delivery, webhook) {
    if (inFlight.has(delivery.id)) return delivery;
    inFlight.add(delivery.id);
    try {
      const now = clock.now();
      const body = JSON.stringify(delivery.payload);
      const started = Date.now();
      let responseStatus = null;
      let error = null;
      try {
        const res = await fetchImpl(webhook.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': 'GridPulse-Webhooks/2',
            'x-gridpulse-event': delivery.event,
            'x-gridpulse-delivery': delivery.id,
            [SIGNATURE_HEADER]: signPayload(webhook.secret, body, Math.floor(now / 1000)),
          },
          body,
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
        responseStatus = res.status;
        await res.text().catch(() => '');
        if (res.status < 200 || res.status >= 300) error = `Endpoint answered ${res.status}`;
      } catch (err) {
        error = err.name === 'TimeoutError' ? `No answer within ${timeoutMs / 1000} s` : err.message;
      }
      const attempts = delivery.attempts + 1;
      const done = !error;
      const giveUp = !done && attempts >= maxAttempts;
      const patch = {
        attempts,
        responseStatus,
        error,
        durationMs: Date.now() - started,
        status: done ? 'succeeded' : giveUp ? 'failed' : 'retrying',
        nextAttemptAt: done || giveUp ? null : clock.now() + retryDelaysMs[attempts - 1],
        updatedAt: clock.now(),
      };
      const updated = await store.updateDelivery(delivery.id, patch);
      onDelivery(updated);
      return updated;
    } finally {
      inFlight.delete(delivery.id);
    }
  }

  return {
    maxAttempts,
    buildEvent,
    /** Record a delivery and make the first attempt. Resolves once that attempt is logged. */
    async send(webhook, type, data) {
      const now = clock.now();
      const payload = buildEvent(webhook, type, data, now);
      const delivery = await store.createDelivery({
        id: payload.id.replace('evt_', 'dlv_'),
        webhookId: webhook.id,
        workspaceId: webhook.workspaceId,
        event: type,
        payload,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      });
      return attempt(delivery, webhook);
    },
    /**
     * Retry every delivery whose back-off has passed. Due deliveries are claimed atomically
     * (with a lease longer than one attempt), so two server processes sharing a database never
     * send the same retry twice.
     */
    async processDue() {
      const due = await store.claimDueDeliveries(clock.now(), { leaseMs: leaseMs() });
      const results = [];
      for (const d of due) {
        const hook = await store.getWebhook(d.webhookId);
        if (!hook) continue;
        results.push(await attempt(d, hook).catch((err) => logger.error?.('[webhooks] retry failed', err)));
      }
      return results;
    },
  };
}
