import { createHash, randomBytes, randomUUID } from 'node:crypto';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
export const newSecret = (prefix: string) => `${prefix}_${randomBytes(32).toString('base64url')}`;
export const iso = (d: Date | string | number) => new Date(d).toISOString();
export const isoOrNull = (d: Date | string | null | undefined) => (d ? iso(d) : null);
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const quantile = (values: number[], p: number): number | null => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
};

/** Errors that are safe to show to a caller. Anything else becomes an opaque 500. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} not found`);
export const badRequest = (message: string) => new AppError(400, 'bad_request', message);

export interface Window { from: Date; to: Date }
export const MAX_WINDOW_MS = 7 * 86_400_000;
export function checkWindow(w: Window): Window {
  if (Number.isNaN(+w.from) || Number.isNaN(+w.to)) throw badRequest('from and to must be ISO 8601 timestamps');
  if (w.to <= w.from) throw badRequest('to must be after from');
  if (+w.to - +w.from > MAX_WINDOW_MS) throw badRequest('The time window is limited to 7 days');
  return w;
}
