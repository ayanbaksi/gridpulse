// Input parsing for the HTTP API. Every handler goes through these, so bad input becomes a
// 400 with a sentence a person can act on, never a stack trace.
import { resolveRegion } from '../../shared/regions.js';

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const bad = (code, message) => new HttpError(400, code, message);

export function parseRegion(value) {
  const region = resolveRegion(value);
  if (!region) throw bad('invalid_region', 'Unknown region. Use an id from 0 to 14 or a slug like "london".');
  return region.id;
}

export function parseNumber(value, { name, min, max, required = false, fallback }) {
  if (value === undefined || value === null || value === '') {
    if (required) throw bad(`invalid_${name}`, `${name} is required`);
    return fallback;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`invalid_${name}`, `${name} must be a number from ${min} to ${max}`);
  return n;
}

/** ISO 8601 or Unix milliseconds → ms. */
export function parseTime(value, name = 'before') {
  if (value === undefined || value === null || value === '') return undefined;
  const ms = /^\d{10,}$/.test(String(value)) ? Number(value) : Date.parse(String(value));
  if (!Number.isFinite(ms)) throw bad(`invalid_${name}`, `${name} must be an ISO 8601 time or Unix milliseconds`);
  return ms;
}

export function parseText(value, { name, max = 80, required = true }) {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!text && required) throw bad(`invalid_${name}`, `${name} is required`);
  if (text.length > max) throw bad(`invalid_${name}`, `${name} must be ${max} characters or fewer`);
  return text;
}

/** Deadline from `before` (a time) or `within` (hours from now), default 24 h. */
export function parseDeadline(query, now) {
  const before = parseTime(query.before);
  if (before !== undefined) return before;
  const within = parseNumber(query.within, { name: 'within', min: 0.5, max: 48, fallback: 24 });
  return now + within * 3600_000;
}
