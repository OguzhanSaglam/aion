import type { TenantTx } from '../db.ts';
import { iso, sha256 } from '../util.ts';

export interface AuditInput {
  actor: string;
  action: string;
  target: string;
  outcome: 'success' | 'denied' | 'failure';
  detail?: Record<string, unknown>;
  at?: Date;
}
const GENESIS = '0'.repeat(64);

/** jsonb does not keep key order, so hashing needs a canonical form. */
const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
};
const digest = (tenant: string, seq: number, at: string, e: Omit<AuditInput, 'at'>, prev: string) =>
  sha256([tenant, seq, at, e.actor, e.action, e.target, e.outcome, canonical(e.detail ?? {}), prev].join('\n'));

/** Runs in the caller's transaction, so an action and its audit record commit or roll back together. */
export async function audit(tx: TenantTx, e: AuditInput): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`audit:${tx.tenantId}`]);
  const [last] = await tx.query('SELECT seq, hash FROM audit_events WHERE tenant_id = $1 ORDER BY seq DESC LIMIT 1', [tx.tenantId]);
  const seq = Number(last?.seq ?? 0) + 1;
  const prev = last?.hash ?? GENESIS;
  const at = iso(e.at ?? new Date());
  const detail = JSON.parse(JSON.stringify(e.detail ?? {})) as Record<string, unknown>;
  await tx.query(
    `INSERT INTO audit_events (tenant_id, seq, at, actor, action, target, outcome, detail, prev_hash, hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [tx.tenantId, seq, at, e.actor, e.action, e.target, e.outcome, JSON.stringify(detail), prev, digest(tx.tenantId, seq, at, { ...e, detail }, prev)]);
}

export async function listAudit(tx: TenantTx, o: { limit: number; before?: number }) {
  const rows = await tx.query(
    `SELECT seq, at, actor, action, target, outcome, detail, hash FROM audit_events
     WHERE tenant_id = $1 AND ($2::bigint IS NULL OR seq < $2) ORDER BY seq DESC LIMIT $3`, [tx.tenantId, o.before ?? null, o.limit]);
  return rows.map((r) => ({ ...r, seq: Number(r.seq), at: iso(r.at) }));
}

/** One page of the log in its original order, with the hashes, so a copy can be checked without Toagis XV. */
export async function exportAuditPage(tx: TenantTx, after: number, limit: number) {
  const rows = await tx.query('SELECT seq, at, actor, action, target, outcome, detail, prev_hash, hash FROM audit_events WHERE tenant_id = $1 AND seq > $2 ORDER BY seq LIMIT $3', [tx.tenantId, after, limit]);
  return rows.map((r) => ({ ...r, seq: Number(r.seq), at: iso(r.at) }));
}

export async function verifyAudit(tx: TenantTx): Promise<{ valid: boolean; events: number; broken_at: number | null }> {
  const rows = await tx.query('SELECT * FROM audit_events WHERE tenant_id = $1 ORDER BY seq', [tx.tenantId]);
  let prev = GENESIS;
  for (const [i, r] of rows.entries()) {
    const seq = Number(r.seq);
    if (seq !== i + 1 || r.prev_hash !== prev || r.hash !== digest(tx.tenantId, seq, iso(r.at), r as AuditInput, prev)) return { valid: false, events: rows.length, broken_at: seq };
    prev = r.hash;
  }
  return { valid: true, events: rows.length, broken_at: null };
}
