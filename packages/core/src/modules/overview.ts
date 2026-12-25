import type { EntityKind, EntityStatus, MetricsBackend, ResolutionMethod } from '@toagis/contracts';
import type { Db, TenantTx } from '../db.ts';
import { iso, isoOrNull, type Window } from '../util.ts';
import { listIncidents } from './alerting.ts';
import { listChanges, type ProjectScope } from './inventory.ts';
import { metricDefinition, pooled, runMetric, selectorFor, stepFor } from './metrics.ts';

export async function overview(db: Db, tenantId: string, backend: MetricsBackend | null, w: Window, projects: ProjectScope) {
  const step = stepFor(w);
  const base = await db.tenant(tenantId, async (tx) => {
    const [runs] = await tx.query(
      `SELECT count(*) FILTER (WHERE ended_at IS NULL AND status <> 'unknown')::int AS active, count(*) FILTER (WHERE status = 'failed')::int AS failed, count(*)::int AS total,
         percentile_disc(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - started_at) * 1000) FILTER (WHERE ended_at IS NOT NULL) AS p95, count(*) FILTER (WHERE status = 'unknown')::int AS unknown
       FROM agent_runs WHERE tenant_id = $1 AND started_at <= $3 AND coalesce(ended_at, last_signal_at) >= $2 AND ($4::text[] IS NULL OR project_id = ANY($4))`, [tenantId, iso(w.from), iso(w.to), projects]);
    const throughput = await tx.query(
      `SELECT to_timestamp(floor(extract(epoch FROM started_at) / $4) * $4) AS t, count(*)::int AS started, count(*) FILTER (WHERE status = 'failed')::int AS failed FROM agent_runs
       WHERE tenant_id = $1 AND started_at BETWEEN $2 AND $3 AND ($5::text[] IS NULL OR project_id = ANY($5)) GROUP BY 1 ORDER BY 1`, [tenantId, iso(w.from), iso(w.to), Math.max(300, step), projects]);
    const health = await tx.query(`SELECT kind, status, count(*)::int AS n FROM entities WHERE tenant_id = $1 AND kind IN ('node','pod','gpu_device','inference_server','host') AND status <> 'terminated' GROUP BY 1, 2`, [tenantId]);
    const live = await tx.query(`SELECT id, kind, name, external_ids FROM entities WHERE tenant_id = $1 AND kind IN ('gpu_device','inference_server') AND status <> 'terminated' ORDER BY name LIMIT 64`, [tenantId]);
    const targets = [];
    for (const e of live) targets.push({ e, sel: await selectorFor(tx, e as { id: string; kind: EntityKind; external_ids: Record<string, string> }, w) });
    return { runs: runs!, throughput, health, targets, incidents: await listIncidents(tx, projects, { state: 'open,acknowledged,mitigated', limit: 8 }), changes: await listChanges(tx, w, null, 12), adapters: await adapterHealth(tx), ingestion: await ingestionHealth(tx, w.to) };
  });
  const [gpu, queue] = await Promise.all([['gpu_device', 'gpu_utilization'], ['inference_server', 'queue_depth']].map(([kind, key]) =>
    pooled(base.targets.filter((t) => t.e.kind === kind), 8, async ({ e, sel }) => ({ entity: { id: e.id as string, name: e.name as string }, series: await runMetric(backend, metricDefinition(kind as EntityKind, key!)!, e.id, sel, w) })))) as [{ entity: { id: string; name: string }; series: Awaited<ReturnType<typeof runMetric>> }[], { entity: { id: string; name: string }; series: Awaited<ReturnType<typeof runMetric>> }[]];
  const last = (s: { points: { v: number | null }[] }) => s.points.findLast((p) => p.v !== null)?.v ?? null;
  const depths = queue.map((q) => last(q.series)).filter((v): v is number => v !== null);
  return {
    window: { from: iso(w.from), to: iso(w.to) },
    runs: { active: base.runs.active as number, failed: base.runs.failed as number, total: base.runs.total as number, unknown: base.runs.unknown as number, p95_ms: base.runs.p95 === null ? null : Number(base.runs.p95) },
    throughput: { bucket_seconds: Math.max(300, step), points: base.throughput.map((r) => ({ t: +r.t, started: r.started as number, failed: r.failed as number })) },
    queue_depth: { total: depths.length ? depths.reduce((a, b) => a + b, 0) : null, servers: queue.map((q) => ({ ...q.entity, series: q.series })) },
    gpus: gpu.map((g) => ({ ...g.entity, series: g.series })),
    health: base.health as unknown as { kind: EntityKind; status: EntityStatus; n: number }[],
    incidents: base.incidents, changes: base.changes, adapters: base.adapters, ingestion: base.ingestion,
  };
}

export const adapterHealth = async (tx: TenantTx) => (await tx.query('SELECT * FROM adapter_status WHERE tenant_id = $1 ORDER BY id', [tx.tenantId])).map((r) => ({
  id: r.id as string, type: r.type as string, simulated: r.simulated as boolean, enabled: r.enabled as boolean, last_attempt_at: isoOrNull(r.last_attempt_at), last_success_at: isoOrNull(r.last_success_at),
  last_error: r.last_error as string | null, last_duration_ms: r.last_duration_ms as number | null, entities: r.entities as number | null, edges: r.edges as number | null, unresolved: r.unresolved as number | null,
}));

export async function ingestionHealth(tx: TenantTx, now: Date) {
  const rows = await tx.query(`SELECT signal, sum(accepted)::float8 AS accepted, sum(rejected)::float8 AS rejected, sum(attributes_dropped)::float8 AS dropped, max(max_lag_ms)::float8 AS lag, max(minute) AS last FROM ingest_stats WHERE tenant_id = $1 AND minute BETWEEN $2 AND $3 GROUP BY signal`, [tx.tenantId, iso(+now - 3_600_000), iso(now)]);
  const rejects = await tx.query('SELECT at, signal, reason, count FROM dead_letters WHERE tenant_id = $1 ORDER BY id DESC LIMIT 10', [tx.tenantId]);
  return { window_minutes: 60, signals: rows.map((r) => ({ signal: r.signal as string, accepted: r.accepted as number, rejected: r.rejected as number, attributes_dropped: r.dropped as number, max_lag_ms: r.lag as number, last_at: iso(r.last) })),
    recent_rejections: rejects.map((r) => ({ at: iso(r.at), signal: r.signal as string, reason: r.reason as string, count: r.count as number })) };
}

export interface TopologyNode { id: string; kind: EntityKind; name: string; status: EntityStatus; source_status: string | null; last_seen_at: string; runs: number; failed: number; active_alerts: number; labels: Record<string, unknown>; group: string | null }
export interface TopologyEdge { id: string; from: string; to: string; type: string; count: number; confidence: number; method: ResolutionMethod; sources: string[]; valid_from: string; valid_to: string | null; candidate: boolean; evidence_refs: string[] }

/**
 * The execution graph for a window, folded so it stays readable: runs collapse into their agent, and a
 * workload collapses into its pods. The underlying edges stay available on each entity's page.
 */
export async function topology(tx: TenantTx, w: Window, projects: ProjectScope): Promise<{ nodes: TopologyNode[]; edges: TopologyEdge[]; truncated: boolean }> {
  const scope = (a: string) => `($4::text[] IS NULL OR ${a}.project_id IS NULL OR ${a}.project_id = ANY($4))`;
  const LIMIT = 1500;
  const rows = await tx.query(
    `SELECT CASE WHEN a.kind = 'agent_run' THEN a.attributes->>'agent_entity_id' ELSE a.id END AS f, r.to_entity_id AS t, r.relationship_type AS type, count(*)::int AS n, min(r.confidence) AS confidence,
       (array_agg(r.resolution_method ORDER BY r.confidence))[1] AS method, array_agg(DISTINCT r.source) AS sources, min(r.valid_from) AS vf, CASE WHEN bool_or(r.valid_to IS NULL) THEN NULL ELSE max(r.valid_to) END AS vt,
       bool_and(coalesce((r.attributes->>'candidate')::boolean, false)) AS candidate, (array_agg(r.evidence_refs ORDER BY r.valid_from DESC))[1] AS ev,
       count(DISTINCT CASE WHEN a.kind = 'agent_run' THEN a.id END)::int AS runs, count(DISTINCT CASE WHEN a.kind = 'agent_run' AND a.source_status = 'failed' THEN a.id END)::int AS failed
     FROM relationships r JOIN entities a ON a.id = r.from_entity_id JOIN entities b ON b.id = r.to_entity_id
     WHERE r.tenant_id = $1 AND r.valid_from <= $3 AND (r.valid_to IS NULL OR r.valid_to >= $2) AND ${scope('a')} AND ${scope('b')}
       AND (r.relationship_type IN ('RUNS_AS','SCHEDULED_ON','CALLS','SERVED_BY','USES_DEVICE','CONNECTS_TO','DEPLOYED_AS') OR (r.relationship_type = 'CONTAINS' AND a.kind = 'node')) AND b.kind <> 'agent_run'
     GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT ${LIMIT + 1}`, [tx.tenantId, iso(w.from), iso(w.to), projects]);
  const truncated = rows.length > LIMIT;
  const kinds = new Map((await tx.query(`SELECT id, kind FROM entities WHERE tenant_id = $1 AND kind = 'workload'`, [tx.tenantId])).map((r) => [r.id, r.kind]));
  const podsOf = Map.groupBy(rows.filter((r) => kinds.has(r.f) && r.type === 'DEPLOYED_AS'), (r) => r.f as string);
  const edges: TopologyEdge[] = [];
  const push = (r: (typeof rows)[number], to: string, via?: (typeof rows)[number]) => edges.push({
    id: `${r.f}>${to}>${r.type}`, from: r.f, to, type: r.type, count: r.n, confidence: Math.min(r.confidence, via?.confidence ?? 1), method: r.method, sources: r.sources,
    valid_from: iso(via && via.vf > r.vf ? via.vf : r.vf), valid_to: isoOrNull(via ? via.vt : r.vt), candidate: r.candidate, evidence_refs: (r.ev as string[]).slice(0, 4),
  });
  for (const r of rows.slice(0, LIMIT)) {
    if (kinds.has(r.f)) continue;
    if (kinds.has(r.t)) for (const p of podsOf.get(r.t) ?? []) push(r, p.t, p);
    else push(r, r.t);
  }
  const ids = [...new Set(edges.flatMap((e) => [e.from, e.to]))];
  const ents = ids.length ? await tx.query(
    `SELECT e.*, (SELECT count(*) FROM alerts a WHERE a.entity_id = e.id AND a.state = 'firing')::int AS alerts,
       (SELECT w.name FROM relationships d JOIN entities w ON w.id = d.from_entity_id AND w.kind = 'workload' WHERE d.to_entity_id = e.id AND d.relationship_type = 'DEPLOYED_AS' LIMIT 1) AS workload
     FROM entities e WHERE e.tenant_id = $1 AND e.id = ANY($2)`, [tx.tenantId, ids]) : [];
  const counts = await tx.query(
    `SELECT e.attributes->>'agent_entity_id' AS id, count(*)::int AS runs, count(*) FILTER (WHERE r.status = 'failed')::int AS failed FROM agent_runs r JOIN entities e ON e.id = r.entity_id
     WHERE r.tenant_id = $1 AND r.started_at <= $3 AND coalesce(r.ended_at, r.last_signal_at) >= $2 AND ($4::text[] IS NULL OR r.project_id = ANY($4)) GROUP BY 1`, [tx.tenantId, iso(w.from), iso(w.to), projects]);
  const byAgent = new Map(counts.map((c) => [c.id, c]));
  return {
    truncated, edges,
    nodes: ents.map((e) => ({ id: e.id, kind: e.kind, name: e.name, status: e.status, source_status: e.source_status, last_seen_at: iso(e.last_seen_at), runs: byAgent.get(e.id)?.runs ?? 0, failed: byAgent.get(e.id)?.failed ?? 0,
      active_alerts: e.alerts, labels: { ...e.labels, ...(e.external_ids.namespace ? { namespace: e.external_ids.namespace } : {}) }, group: e.workload ?? null })),
  };
}
