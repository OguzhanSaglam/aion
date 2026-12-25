import { type Decoded, normalizeSpan, type OtlpLog, type OtlpSpan, redactAttributes, redactText } from '@toagis/adapter-opentelemetry';
import type { Db, TenantTx } from '../db.ts';
import { iso, sha256 } from '../util.ts';
import type { IngestScope } from './identity.ts';
import { lockGraph } from './inventory.ts';
import { projectTraces } from './runs.ts';

export const LIMITS = { maxBodyBytes: 4 * 1024 * 1024, maxItemsPerRequest: 5000, maxFutureMs: 5 * 60_000 };

export interface IngestResult { accepted: number; rejected: number; message: string }

/** Token bucket per tenant, counted in items, so one noisy tenant cannot starve the others. */
export class RateLimiter {
  readonly #perSecond: number;
  readonly #burst: number;
  readonly #buckets = new Map<string, { tokens: number; at: number }>();
  constructor(perSecond = 2000, burst = 20_000) {
    this.#perSecond = perSecond;
    this.#burst = burst;
  }
  /** Returns 0 when allowed, otherwise the seconds to wait. */
  take(key: string, n: number, now = Date.now()): number {
    const b = this.#buckets.get(key) ?? { tokens: this.#burst, at: now };
    b.tokens = Math.min(this.#burst, b.tokens + ((now - b.at) / 1000) * this.#perSecond);
    b.at = now;
    this.#buckets.set(key, b);
    if (b.tokens >= n || b.tokens >= this.#burst) { b.tokens -= n; return 0; }
    return Math.ceil((n - b.tokens) / this.#perSecond);
  }
}

class Rejections {
  readonly #reasons = new Map<string, number>();
  add(reason: string) { this.#reasons.set(reason, (this.#reasons.get(reason) ?? 0) + 1); }
  get count() { return [...this.#reasons.values()].reduce((a, b) => a + b, 0); }
  get message() { return [...this.#reasons].map(([r, n]) => `${r} (${n})`).join('; '); }
  async store(tx: TenantTx, signal: string, now: Date) {
    for (const [reason, n] of this.#reasons) await tx.query('INSERT INTO dead_letters (tenant_id, at, signal, reason, count) VALUES ($1,$2,$3,$4,$5)', [tx.tenantId, iso(now), signal, reason, n]);
  }
}

async function recordStats(tx: TenantTx, signal: string, now: Date, accepted: number, rejected: number, dropped: number, lagMs: number) {
  await tx.query(
    `INSERT INTO ingest_stats AS s (tenant_id, minute, signal, accepted, rejected, attributes_dropped, max_lag_ms) VALUES ($1, date_trunc('minute', $2::timestamptz), $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, minute, signal) DO UPDATE SET accepted = s.accepted + excluded.accepted, rejected = s.rejected + excluded.rejected, attributes_dropped = s.attributes_dropped + excluded.attributes_dropped, max_lag_ms = greatest(s.max_lag_ms, excluded.max_lag_ms)`,
    [tx.tenantId, iso(now), signal, accepted, rejected, dropped, Math.max(0, Math.round(lagMs))]);
}

/** The token decides tenant and project. A payload that claims another tenant is refused, not remapped. */
const claimsOtherTenant = (scope: IngestScope, ...sources: Record<string, unknown>[]) => sources.some((a) => a['toagis.tenant_id'] !== undefined && a['toagis.tenant_id'] !== scope.tenantId);

export async function ingestTraces(db: Db, scope: IngestScope, batch: Decoded<OtlpSpan>, now = new Date()): Promise<IngestResult> {
  return db.tenant(scope.tenantId, async (tx) => {
    const rejected = new Rejections();
    for (const r of batch.rejected) rejected.add(r.reason);
    let dropped = 0;
    const rows = new Map<string, Record<string, unknown>>();
    let newest = 0;
    for (const s of batch.items) {
      if (claimsOtherTenant(scope, s.attributes, s.resource)) { rejected.add('toagis.tenant_id does not match the token'); continue; }
      if (s.startMs > +now + LIMITS.maxFutureMs) { rejected.add('span starts in the future; check the sender clock'); continue; }
      const a = redactAttributes(s.attributes);
      const r = redactAttributes(s.resource);
      dropped += a.dropped + r.dropped;
      newest = Math.max(newest, s.endMs);
      rows.set(`${s.traceId}:${s.spanId}`, {
        t: s.traceId, s: s.spanId, p: s.parentSpanId, n: redactText(s.name, 200), st: iso(s.startMs), en: iso(s.endMs), status: s.status, msg: s.statusMessage ? redactText(s.statusMessage, 500) : null,
        // Normalize the redacted copy, so nothing derived from it can carry a secret either.
        norm: normalizeSpan({ ...s, attributes: a.attributes, resource: r.attributes }), a: a.attributes, r: r.attributes,
      });
    }
    if (rows.size) {
      await lockGraph(tx);
      const list = [...rows.values()].map((r) => ({ ...r, cat: (r.norm as { category: string }).category }));
      await tx.query(
        `INSERT INTO spans AS sp (tenant_id, trace_id, span_id, parent_span_id, project_id, environment_id, name, category, started_at, ended_at, status, status_message, normalized, attributes, resource)
         SELECT $1, x.t, x.s, x.p, $3, $4, x.n, x.cat, x.st, x.en, x.status, x.msg, x.norm, x.a, x.r
         FROM jsonb_to_recordset($2::jsonb) AS x(t text, s text, p text, n text, cat text, st timestamptz, en timestamptz, status text, msg text, norm jsonb, a jsonb, r jsonb) ORDER BY x.t, x.s
         ON CONFLICT (tenant_id, trace_id, span_id) DO UPDATE SET ended_at = excluded.ended_at, status = excluded.status, status_message = excluded.status_message, normalized = excluded.normalized, attributes = excluded.attributes
         WHERE sp.project_id = excluded.project_id`,
        [scope.tenantId, JSON.stringify(list), scope.projectId, scope.environmentId]);
      await projectTraces(tx, [...new Set(list.map((r) => (r as unknown as { t: string }).t))], { projectId: scope.projectId, environmentId: scope.environmentId, receivedAt: now });
      await tx.query("INSERT INTO outbox (tenant_id, topic) VALUES ($1, 'runs')", [scope.tenantId]);
    }
    await rejected.store(tx, 'traces', now);
    await recordStats(tx, 'traces', now, rows.size, rejected.count, dropped, newest ? +now - newest : 0);
    return { accepted: rows.size, rejected: rejected.count, message: rejected.message };
  });
}

export async function ingestLogs(db: Db, scope: IngestScope, batch: Decoded<OtlpLog>, now = new Date()): Promise<IngestResult> {
  return db.tenant(scope.tenantId, async (tx) => {
    const rejected = new Rejections();
    for (const r of batch.rejected) rejected.add(r.reason);
    let dropped = 0;
    const rows = new Map<string, Record<string, unknown>>();
    for (const l of batch.items) {
      if (claimsOtherTenant(scope, l.attributes, l.resource)) { rejected.add('toagis.tenant_id does not match the token'); continue; }
      // General logs belong in a log backend. Toagis XV keeps only records it can tie to a trace.
      if (!l.traceId) { rejected.add('log record has no trace context'); continue; }
      const a = redactAttributes(l.attributes);
      dropped += a.dropped;
      const body = redactText(l.body);
      const id = sha256(`${l.traceId}|${l.spanId}|${l.timeMs}|${body}`).slice(0, 32);
      rows.set(id, { id, t: l.traceId, s: l.spanId, at: iso(l.timeMs), sev: l.severity.slice(0, 20), num: l.severityNumber, body, a: a.attributes });
    }
    if (rows.size) {
      await tx.query(
        `INSERT INTO run_logs (id, tenant_id, project_id, trace_id, span_id, at, severity, severity_number, body, attributes)
         SELECT x.id, $1, $3, x.t, x.s, x.at, x.sev, x.num, x.body, x.a FROM jsonb_to_recordset($2::jsonb) AS x(id text, t text, s text, at timestamptz, sev text, num int, body text, a jsonb) ON CONFLICT DO NOTHING`,
        [scope.tenantId, JSON.stringify([...rows.values()]), scope.projectId]);
    }
    await rejected.store(tx, 'logs', now);
    await recordStats(tx, 'logs', now, rows.size, rejected.count, dropped, 0);
    return { accepted: rows.size, rejected: rejected.count, message: rejected.message };
  });
}
