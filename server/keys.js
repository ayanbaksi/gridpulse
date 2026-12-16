// Secrets: workspace keys, API keys and webhook signing secrets. Workspace and API keys are
// stored only as SHA-256 hashes; webhook secrets have to be kept to sign each delivery.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function randomToken(length = 32) {
  const bytes = randomBytes(length);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export const hashKey = (key) => createHash('sha256').update(String(key)).digest('hex');
export const newId = (prefix) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

/** Workspace keys hold a browser's jobs, alerts, keys and webhooks. 190 bits of randomness. */
export const newWorkspaceKey = () => `gpw_${randomToken(32)}`;
/** API keys for /api/v1. Shown once; the prefix is kept so people can tell keys apart. */
export const newApiKey = () => `gp_live_${randomToken(32)}`;
export const apiKeyPrefix = (key) => key.slice(0, 12);
export const newWebhookSecret = () => `whsec_${randomToken(32)}`;

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
