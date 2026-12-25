import type { AgentRun, EntityObservation, RunStatus, TimelineItem } from '@toagis/contracts';
import { type NormalizedSpan, type WorkloadIdentity, workloadIdentity } from '@toagis/adapter-opentelemetry';
import type { Row, TenantTx } from '../db.ts';
import { badRequest, iso, isoOrNull, notFound, quantile, sha256, type Window } from '../util.ts';
import { latencyBreakdown } from './breakdown.ts';
import { graphQuery } from './correlation.ts';
import { entityId, insertEdges, listChanges, type ProjectScope, type ResolvedEdge, resolveServices, upsertEntities } from './inventory.ts';

export interface Pricing { [providerSlashModel: string]: { input_per_million: number; output_per_million: number; currency: string } }
export interface ProjectionContext { projectId: string; environmentId: string; receivedAt: Date }

interface SpanRow extends Row { trace_id: string; span_id: string; parent_span_id: string | null; normalized: NormalizedSpan; started_at: Date; ended_at: Date }

const DB_KINDS: Record<string, 'cache' | 'database'> = { redis: 'cache', memcached: 'cache', valkey: 'cache' };
const LIFECYCLE: ReadonlySet<string> = new Set(['queued', 'running', 'waiting_model', 'waiting_tool', 'retrying']);
const edgeId = (f: string, t: string, type: string) => `rel_${sha256(`${f}|${t}|${type}|otlp`).slice(0, 24)}`;
/** Conventions without toagis.run.id still get a stable run id, derived from the span that is the run. */
const derivedRunId = (s: SpanRow) => `${s.trace_id.slice(0, 16)}-${s.span_id}`;

function finalStatus(s: Row): RunStatus {
  const outcome = (s.normalized as NormalizedSpan).outcome?.toLowerCase();
  if (outcome === 'success' || outcome === 'succeeded') return 'succeeded';
  if (outcome === 'cancelled' || outcome === 'canceled') return 'cancelled';
  if (outcome === 'failed' || outcome === 'failure' || outcome === 'error') return 'failed';
  return s.status === 'error' ? 'failed' : 'succeeded';
}
const sumKnown = (values: (number | null)[]) => { const k = values.filter((v): v is number => v !== null); return k.length ? k.reduce((a, b) => a + b, 0) : null; };
const mostCommon = (values: (string | null)[]) => {
  const c = new Map<string, number>();
  for (const v of values) if (v) c.set(v, (c.get(v) ?? 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

/**
 * Rebuilds runs from every stored span of the given traces. Always recomputing from the full set makes
 * late, duplicated and out-of-order batches converge on the same result.
 */
export async function projectTraces(tx: TenantTx, traceIds: string[], ctx: ProjectionContext): Promise<string[]> {
  const spans = await tx.query<SpanRow>(
    'SELECT * FROM spans WHERE tenant_id = $1 AND project_id = $2 AND trace_id = ANY($3) ORDER BY started_at, span_id', [tx.tenantId, ctx.projectId, traceIds]);
  const byId = new Map(spans.map((s) => [`${s.trace_id}:${s.span_id}`, s]));
  const runOf = new Map<SpanRow, string | null>();
  const resolveRun = (s: SpanRow, guard = 0): string | null => {
    const known = runOf.get(s);
    if (known !== undefined) return known;
    let id = s.normalized.runId;
    if (!id && s.normalized.category === 'run') id = derivedRunId(s);
    if (!id && s.parent_span_id && guard < 200) {
      const parent = byId.get(`${s.trace_id}:${s.parent_span_id}`);
      id = parent ? resolveRun(parent, guard + 1) : null;
    }
    runOf.set(s, id ?? null);
    return id ?? null;
  };
  const byRun = new Map<string, SpanRow[]>();
  const moved: { t: string; s: string; r: string }[] = [];
  for (const s of spans) {
    const id = resolveRun(s);
    if (!id) continue;
    if (s.run_id !== id) moved.push({ t: s.trace_id, s: s.span_id, r: id });
    const list = byRun.get(id);
    if (list) list.push(s); else byRun.set(id, [s]);
  }
  if (moved.length) {
    await tx.query(
      `UPDATE spans SET run_id = x.r FROM jsonb_to_recordset($2::jsonb) AS x(t text, s text, r text) WHERE spans.tenant_id = $1 AND trace_id = x.t AND span_id = x.s`, [tx.tenantId, JSON.stringify(moved)]);
  }
  await projectInfrastructureCalls(tx, spans, ctx);
  const [tenant] = await tx.query('SELECT pricing FROM tenants WHERE id = $1', [tx.tenantId]);
  const done: string[] = [];
  for (const [runId, list] of byRun) if (await projectRun(tx, runId, list, byId, runOf, ctx, tenant!.pricing as Pricing)) done.push(runId);
  await linkDelegation(tx, done, ctx.receivedAt);
  await resolveServices(tx, ctx.receivedAt);
  return done;
}

async function projectRun(tx: TenantTx, runId: string, spans: SpanRow[], byId: Map<string, SpanRow>, runOf: Map<SpanRow, string | null>, ctx: ProjectionContext, pricing: Pricing): Promise<boolean> {
  const runSpan = spans.find((s) => s.normalized.category === 'run' && (s.normalized.runId ?? derivedRunId(s)) === runId);
  const lifecycle = spans.filter((s) => s.normalized.category === 'lifecycle');
  // A lone child span with an inherited id is not evidence of a run; wait for the run or its start event.
  if (!runSpan && !spans.some((s) => s.normalized.runId)) return false;
  const pick = (k: 'agentId' | 'agentName' | 'agentVersion') => runSpan?.normalized[k] ?? spans.find((s) => s.normalized[k])?.normalized[k] ?? null;
  const agentId = pick('agentId') ?? pick('agentName') ?? 'unidentified-agent';
  const agentName = pick('agentName') ?? agentId;
  const started = runSpan ? runSpan.started_at : new Date(Math.min(...spans.map((s) => +s.started_at)));
  const lastSignal = new Date(Math.max(...spans.map((s) => +s.ended_at)));
  const reported = lifecycle.at(-1)?.normalized.runStatus;
  const status: RunStatus = runSpan ? finalStatus(runSpan) : reported && LIFECYCLE.has(reported) ? (reported as RunStatus) : 'running';
  const calls = spans.filter((s) => s.normalized.category === 'model');
  const tools = spans.filter((s) => s.normalized.category === 'tool' || s.normalized.category === 'mcp');
  const input = sumKnown(calls.map((c) => c.normalized.inputTokens)) ?? runSpan?.normalized.inputTokens ?? null;
  const output = sumKnown(calls.map((c) => c.normalized.outputTokens)) ?? runSpan?.normalized.outputTokens ?? null;

  let cost: number | null = calls.length ? 0 : null;
  let currency: string | null = null;
  for (const c of calls) {
    const p = pricing[`${c.normalized.provider}/${c.normalized.model}`];
    // One unpriced or unmeasured call makes the total unknown; a partial sum would look like a real one.
    if (!p || c.normalized.inputTokens === null || c.normalized.outputTokens === null || (currency && currency !== p.currency)) { cost = null; currency = null; break; }
    cost = cost! + (c.normalized.inputTokens * p.input_per_million + c.normalized.outputTokens * p.output_per_million) / 1e6;
    currency = p.currency;
  }

  let parentRun = runSpan?.normalized.parentRunId ?? null;
  if (!parentRun && runSpan?.parent_span_id) {
    const parent = byId.get(`${runSpan.trace_id}:${runSpan.parent_span_id}`);
    const pr = parent ? runOf.get(parent) : null;
    if (pr && pr !== runId) parentRun = pr;
  }
  const failed = spans.filter((s) => s.status === 'error');
  const identity = workloadIdentity((runSpan ?? spans[0]!).resource);
  const ended = runSpan ? runSpan.ended_at : null;
  const entity = entityId(tx.tenantId, 'agent_run', runId);

  // A run id already used by another project must not be taken over by this project's token.
  const [owner] = await tx.query('SELECT project_id FROM agent_runs WHERE tenant_id = $1 AND id = $2', [tx.tenantId, runId]);
  if (owner && owner.project_id !== ctx.projectId) {
    await tx.query('INSERT INTO dead_letters (tenant_id, at, signal, reason, count) VALUES ($1,$2,$3,$4,$5)', [tx.tenantId, iso(ctx.receivedAt), 'traces', 'run id belongs to another project', spans.length]);
    return false;
  }

  await upsertEntities(tx, [
    { kind: 'agent', natural_key: `${ctx.projectId}/${agentId}`, name: agentName, status: 'healthy', external_ids: { agent_id: agentId }, first_seen_at: started, project_id: ctx.projectId },
    { kind: 'agent_run', natural_key: runId, name: runId, status: status === 'failed' ? 'critical' : status === 'unknown' ? 'unknown' : 'healthy', source_status: status, first_seen_at: started, project_id: ctx.projectId,
      external_ids: { run_id: runId, agent_id: agentId }, attributes: { agent_name: agentName, agent_entity_id: entityId(tx.tenantId, 'agent', `${ctx.projectId}/${agentId}`) } },
  ], { source: 'otlp', at: lastSignal, authoritative: true });

  const window = { from: started, to: ended };
  const placement = await resolvePlacement(tx, identity, window, ctx);
  const edges: (ResolvedEdge & { id: string })[] = placement.targets.map((t) => ({
    id: edgeId(entity, t.id, 'RUNS_AS'), from: entity, to: t.id, type: 'RUNS_AS', valid_from: started, valid_to: ended, confidence: t.confidence,
    resolution_method: t.method, evidence_refs: [`trace:${spans[0]!.trace_id}`, ...t.evidence], attributes: placement.targets.length > 1 ? { candidate: true } : {},
  }));
  edges.push(...await callEdges(tx, entity, calls, tools, ctx));
  await insertEdges(tx, edges, { source: 'otlp', at: ctx.receivedAt });
  await tx.query(`DELETE FROM relationships WHERE tenant_id = $1 AND from_entity_id = $2 AND source = 'otlp' AND relationship_type <> 'DELEGATES_TO' AND NOT id = ANY($3)`, [tx.tenantId, entity, edges.map((e) => e.id)]);

  const context = {
    resolution: placement.resolution, reason: placement.reason,
    ...Object.fromEntries(Object.entries({ pod_name: identity.podName, pod_uid: identity.podUid, namespace: identity.namespace, container_id: identity.containerId, host_name: identity.hostName, service_name: identity.serviceName }).filter(([, v]) => v)),
  };
  const errorType = runSpan?.normalized.errorType ?? (status === 'failed' ? failed.find((s) => s.normalized.errorType)?.normalized.errorType ?? null : null);
  await tx.query(
    `INSERT INTO agent_runs (id, tenant_id, project_id, environment_id, agent_id, agent_name, agent_version, parent_run_id, trace_id, status, started_at, ended_at, last_signal_at,
       model_provider, model_name, input_tokens, output_tokens, estimated_cost, cost_currency, model_calls, tool_calls, error_count, retry_count, error_type, entity_id, resource_context, source_refs)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
     ON CONFLICT (tenant_id, id) DO UPDATE SET agent_id = excluded.agent_id, agent_name = excluded.agent_name, agent_version = excluded.agent_version, parent_run_id = excluded.parent_run_id,
       trace_id = excluded.trace_id, status = excluded.status, started_at = excluded.started_at, ended_at = excluded.ended_at, last_signal_at = excluded.last_signal_at, model_provider = excluded.model_provider,
       model_name = excluded.model_name, input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens, estimated_cost = excluded.estimated_cost, cost_currency = excluded.cost_currency,
       model_calls = excluded.model_calls, tool_calls = excluded.tool_calls, error_count = excluded.error_count, retry_count = excluded.retry_count, error_type = excluded.error_type,
       resource_context = excluded.resource_context, source_refs = excluded.source_refs`,
    [runId, tx.tenantId, ctx.projectId, ctx.environmentId, agentId, agentName, pick('agentVersion'), parentRun, (runSpan ?? spans[0]!).trace_id, status, iso(started), isoOrNull(ended), iso(lastSignal),
      mostCommon(calls.map((c) => c.normalized.provider)), mostCommon(calls.map((c) => c.normalized.model)), input, output, cost, currency,
      calls.length, tools.length, failed.filter((s) => s !== runSpan).length, spans.filter((s) => s.normalized.category === 'retry').length, errorType, entity,
      JSON.stringify(context), JSON.stringify([`trace:${(runSpan ?? spans[0]!).trace_id}`])]);
  return true;
}

interface Placement {
  resolution: 'resolved' | 'candidates' | 'unresolved' | 'unavailable';
  reason: string;
  targets: { id: string; confidence: number; method: 'direct' | 'deterministic' | 'heuristic'; evidence: string[] }[];
}

/** Follows the order of trust in docs/ENTITY_MODEL.md section 5. */
async function resolvePlacement(tx: TenantTx, w: WorkloadIdentity, run: { from: Date; to: Date | null }, ctx: ProjectionContext): Promise<Placement> {
  if (w.podUid) {
    const id = entityId(tx.tenantId, 'pod', w.podUid);
    const ids: Record<string, string> = { pod_uid: w.podUid, ...(w.podName ? { pod_name: w.podName } : {}), ...(w.namespace ? { namespace: w.namespace } : {}) };
    await upsertEntities(tx, [{ kind: 'pod', natural_key: w.podUid, name: w.podName ?? w.podUid, status: 'unknown', source_status: 'Seen in traces only', external_ids: ids, first_seen_at: run.from }], { source: 'otlp', at: run.to ?? ctx.receivedAt, authoritative: false });
    return { resolution: 'resolved', reason: 'The trace carries the pod UID.', targets: [{ id, confidence: 1, method: 'direct', evidence: [`resource:k8s.pod.uid=${w.podUid}`] }] };
  }
  if (w.podName) {
    const rows = await tx.query(
      `SELECT id FROM entities WHERE tenant_id = $1 AND kind = 'pod' AND external_ids->>'pod_name' = $2 AND ($3::text IS NULL OR external_ids->>'namespace' = $3)
         AND first_seen_at <= $5 AND last_seen_at >= $4::timestamptz - interval '2 minutes' ORDER BY id LIMIT 11`,
      [tx.tenantId, w.podName, w.namespace, iso(run.from), iso(run.to ?? ctx.receivedAt)]);
    const ev = [`resource:k8s.pod.name=${w.podName}`];
    if (rows.length === 1) return { resolution: 'resolved', reason: 'Exactly one pod with this name existed during the run.', targets: [{ id: rows[0]!.id, confidence: 0.8, method: 'deterministic', evidence: ev }] };
    if (rows.length > 1 && rows.length <= 10) return { resolution: 'candidates', reason: `${rows.length} pods with this name existed during the run and the trace has no pod UID or namespace.`, targets: rows.map((r) => ({ id: r.id, confidence: Math.round(50 / rows.length) / 100, method: 'heuristic' as const, evidence: ev })) };
    return { resolution: 'unresolved', reason: rows.length ? 'Too many pods share this name to list as candidates.' : 'The trace names a pod that no adapter has reported.', targets: [] };
  }
  if (w.hostName) {
    const id = entityId(tx.tenantId, 'host', w.hostName.toLowerCase());
    await upsertEntities(tx, [{ kind: 'host', natural_key: w.hostName.toLowerCase(), name: w.hostName, status: 'unknown', source_status: 'Seen in traces only', external_ids: { host_name: w.hostName }, first_seen_at: run.from }], { source: 'otlp', at: run.to ?? ctx.receivedAt, authoritative: false });
    return { resolution: 'resolved', reason: 'The trace carries the host name.', targets: [{ id, confidence: 0.9, method: 'direct', evidence: [`resource:host.name=${w.hostName}`] }] };
  }
  return { resolution: 'unavailable', reason: 'The trace has no pod, container or host identity.', targets: [] };
}

async function callEdges(tx: TenantTx, runEntity: string, calls: SpanRow[], tools: SpanRow[], ctx: ProjectionContext): Promise<(ResolvedEdge & { id: string })[]> {
  const groups = new Map<string, { obs: EntityObservation; spans: SpanRow[]; ref: string }>();
  const add = (obs: EntityObservation, s: SpanRow, ref: string) => {
    const k = `${obs.kind}|${obs.natural_key}`;
    const g = groups.get(k);
    if (g) g.spans.push(s); else groups.set(k, { obs, spans: [s], ref });
  };
  for (const s of calls) {
    const n = s.normalized;
    if (n.endpoint) add({ kind: 'model_endpoint', natural_key: n.endpoint, name: n.endpoint, status: 'unknown', source_status: 'Health comes from its server', external_ids: { address: n.endpoint }, labels: { ...(n.model ? { model: n.model } : {}), ...(n.provider ? { provider: n.provider } : {}) }, first_seen_at: s.started_at }, s, `server.address=${n.endpoint}`);
  }
  for (const s of tools) {
    const n = s.normalized;
    const server = n.mcpServer ?? n.endpoint;
    if (n.category === 'mcp' && server) add({ kind: 'mcp_server', natural_key: (n.endpoint ?? server).toLowerCase(), name: server, status: 'unknown', external_ids: { address: n.endpoint ?? server }, first_seen_at: s.started_at }, s, `mcp server=${server}`);
    else if (n.toolName) add({ kind: 'tool', natural_key: `${ctx.projectId}/${n.toolName}`, name: n.toolName, status: 'unknown', external_ids: { tool_name: n.toolName }, first_seen_at: s.started_at, project_id: ctx.projectId }, s, `gen_ai.tool.name=${n.toolName}`);
  }
  if (!groups.size) return [];
  const latest = new Date(Math.max(...[...calls, ...tools].map((s) => +s.ended_at)));
  await upsertEntities(tx, [...groups.values()].map((g) => g.obs), { source: 'otlp', at: latest, authoritative: false });
  return [...groups.values()].map((g) => {
    const to = entityId(tx.tenantId, g.obs.kind, g.obs.natural_key);
    return {
      id: edgeId(runEntity, to, 'CALLS'), from: runEntity, to, type: 'CALLS', confidence: 1, resolution_method: 'direct' as const,
      valid_from: new Date(Math.min(...g.spans.map((s) => +s.started_at))), valid_to: new Date(Math.max(...g.spans.map((s) => +s.ended_at))),
      evidence_refs: [...g.spans.slice(0, 5).map((s) => `span:${s.trace_id}/${s.span_id}`), g.ref],
      attributes: { calls: g.spans.length, errors: g.spans.filter((s) => s.status === 'error').length },
    };
  });
}

/** Database and cache calls made by instrumented services in the same trace, e.g. an MCP server. */
async function projectInfrastructureCalls(tx: TenantTx, spans: SpanRow[], ctx: ProjectionContext): Promise<void> {
  const seen = new Map<string, { pod: string; id: WorkloadIdentity; obs: EntityObservation; first: Date; last: Date; ref: string }>();
  for (const s of spans) {
    const system = s.attributes['db.system.name'] ?? s.attributes['db.system'];
    const id = workloadIdentity(s.resource);
    const address = s.normalized.endpoint;
    if (typeof system !== 'string' || !address || !id.podUid) continue;
    const kind = DB_KINDS[system] ?? 'database';
    const k = `${id.podUid}|${kind}|${address}`;
    const g = seen.get(k);
    if (g) { if (s.ended_at > g.last) g.last = s.ended_at; if (s.started_at < g.first) g.first = s.started_at; }
    else seen.set(k, { pod: id.podUid, id, first: s.started_at, last: s.ended_at, ref: `span:${s.trace_id}/${s.span_id}`, obs: { kind, natural_key: address, name: address, status: 'unknown', source_status: 'Seen in traces only', external_ids: { address }, labels: { system }, first_seen_at: s.started_at } });
  }
  for (const g of seen.values()) {
    await upsertEntities(tx, [g.obs, { kind: 'pod', natural_key: g.pod, name: g.id.podName ?? g.pod, status: 'unknown', external_ids: { pod_uid: g.pod }, first_seen_at: g.first }], { source: 'otlp', at: g.last, authoritative: false });
    const from = entityId(tx.tenantId, 'pod', g.pod);
    const to = entityId(tx.tenantId, g.obs.kind, g.obs.natural_key);
    // The dependency holds from the first call seen to the last; it is not assumed to outlive the traffic.
    await tx.query(
      `INSERT INTO relationships AS r (id, tenant_id, from_entity_id, to_entity_id, relationship_type, valid_from, valid_to, observed_at, source, confidence, resolution_method, evidence_refs)
       VALUES ($1,$2,$3,$4,'CONNECTS_TO',$5,$6,$7,'otlp',1,'direct',$8)
       ON CONFLICT (id) DO UPDATE SET valid_from = least(r.valid_from, excluded.valid_from), valid_to = greatest(r.valid_to, excluded.valid_to), observed_at = excluded.observed_at, evidence_refs = excluded.evidence_refs`,
      [edgeId(from, to, 'CONNECTS_TO'), tx.tenantId, from, to, iso(g.first), iso(g.last), iso(ctx.receivedAt), JSON.stringify([g.ref])]);
  }
}

async function linkDelegation(tx: TenantTx, runIds: string[], at: Date): Promise<void> {
  if (!runIds.length) return;
  const rows = await tx.query(
    `SELECT p.entity_id f, c.entity_id t, c.started_at, c.ended_at, c.trace_id FROM agent_runs c JOIN agent_runs p ON p.tenant_id = c.tenant_id AND p.id = c.parent_run_id AND p.project_id = c.project_id
     WHERE c.tenant_id = $1 AND (c.id = ANY($2) OR p.id = ANY($2))`, [tx.tenantId, runIds]);
  await insertEdges(tx, rows.map((r) => ({
    id: edgeId(r.f, r.t, 'DELEGATES_TO'), from: r.f, to: r.t, type: 'DELEGATES_TO' as const, valid_from: r.started_at, valid_to: r.ended_at, confidence: 1, resolution_method: 'direct' as const, evidence_refs: [`trace:${r.trace_id}`],
  })), { source: 'otlp', at });
}

/** Runs whose pod was not known yet are placed again after an inventory sync. */
export async function retryPlacement(tx: TenantTx, now: Date): Promise<number> {
  const rows = await tx.query(
    `SELECT DISTINCT trace_id, project_id, environment_id FROM agent_runs WHERE tenant_id = $1 AND resource_context->>'resolution' = 'unresolved' AND started_at > $2 AND trace_id IS NOT NULL LIMIT 200`, [tx.tenantId, iso(+now - 3_600_000)]);
  for (const r of rows) await projectTraces(tx, [r.trace_id], { projectId: r.project_id, environmentId: r.environment_id, receivedAt: now });
  return rows.length;
}

/**
 * An unfinished run that has gone quiet is unknown: it may have crashed or may still be working. Its
 * placement is kept for five minutes past the last signal, so a failure right after it still counts the
 * run as affected, and much later ones do not.
 */
export async function markQuietRuns(tx: TenantTx, now: Date, afterSeconds = 1800): Promise<void> {
  const rows = await tx.query(
    `UPDATE agent_runs SET status = 'unknown', resource_context = resource_context || '{"status_reason":"No signal for 30 minutes and no end was reported"}'
     WHERE tenant_id = $1 AND ended_at IS NULL AND status <> 'unknown' AND last_signal_at < $2 RETURNING entity_id`, [tx.tenantId, iso(+now - afterSeconds * 1000)]);
  if (!rows.length) return;
  await tx.query(
    `UPDATE relationships e SET valid_to = r.last_signal_at + interval '5 minutes', attributes = e.attributes || '{"end":"unknown, assumed 5 minutes after the last signal"}' FROM agent_runs r
     WHERE e.tenant_id = $1 AND r.tenant_id = $1 AND r.entity_id = e.from_entity_id AND e.relationship_type = 'RUNS_AS' AND e.valid_to IS NULL AND e.from_entity_id = ANY($2)`, [tx.tenantId, rows.map((r) => r.entity_id)]);
}

export const toRun = (r: Row): AgentRun => ({
  id: r.id, tenant_id: r.tenant_id, project_id: r.project_id, environment_id: r.environment_id, agent_id: r.agent_id, ...(r.agent_version ? { agent_version: r.agent_version } : {}),
  parent_run_id: r.parent_run_id, trace_id: r.trace_id, status: r.status, started_at: iso(r.started_at), ended_at: isoOrNull(r.ended_at),
  model_provider: r.model_provider, model_name: r.model_name, input_tokens: r.input_tokens, output_tokens: r.output_tokens,
  estimated_cost: r.estimated_cost, cost_currency: r.cost_currency, error_type: r.error_type, resource_context: r.resource_context, source_refs: r.source_refs,
});

const listItem = (r: Row) => ({
  run: toRun(r), agent_name: r.agent_name as string, entity_id: r.entity_id as string, duration_ms: r.ended_at ? +r.ended_at - +r.started_at : null,
  model_calls: r.model_calls as number, tool_calls: r.tool_calls as number, error_count: r.error_count as number, retry_count: r.retry_count as number,
  placement: (r.placement ?? []) as { pod_id: string; pod: string; kind: string; node_id: string | null; node: string | null; candidate: boolean }[],
});
export type RunListItem = ReturnType<typeof listItem>;

/** Where the run executed, using only placements that were valid while it ran. */
const PLACEMENT = `(SELECT jsonb_agg(jsonb_build_object('pod_id', p.id, 'pod', p.name, 'kind', p.kind, 'node_id', n.id, 'node', n.name, 'candidate', coalesce((ra.attributes->>'candidate')::boolean, false)) ORDER BY p.name, n.name)
  FROM relationships ra JOIN entities p ON p.id = ra.to_entity_id
  LEFT JOIN relationships so ON so.tenant_id = ra.tenant_id AND so.from_entity_id = p.id AND so.relationship_type = 'SCHEDULED_ON' AND so.valid_from <= coalesce(r.ended_at, r.last_signal_at) AND (so.valid_to IS NULL OR so.valid_to >= r.started_at)
  LEFT JOIN entities n ON n.id = so.to_entity_id
  WHERE ra.tenant_id = r.tenant_id AND ra.from_entity_id = r.entity_id AND ra.relationship_type = 'RUNS_AS')`;

export interface RunFilter {
  window: Window; projects: ProjectScope; project?: string; environment?: string; agent?: string; status?: string; model?: string; provider?: string; errorType?: string;
  minDurationMs?: number; search?: string; limit: number; cursor?: string; ids?: string[];
}

export async function listRuns(tx: TenantTx, f: RunFilter): Promise<{ items: RunListItem[]; next_cursor: string | null; total: number }> {
  let before: { t: string; id: string } | null = null;
  if (f.cursor) {
    try { before = JSON.parse(Buffer.from(f.cursor, 'base64url').toString()) as { t: string; id: string }; if (!before.id || Number.isNaN(Date.parse(before.t))) throw new Error(); } catch { throw badRequest('Invalid cursor'); }
  }
  // Runs that overlap the window, not only those that started in it. With explicit ids the graph has already
  // decided on overlap, including for runs that stopped reporting and have no end.
  const where = `r.tenant_id = $1 AND ($14::text[] IS NOT NULL OR (r.started_at <= $3 AND coalesce(r.ended_at, r.last_signal_at) >= $2)) AND ($4::text[] IS NULL OR r.project_id = ANY($4))
    AND ($5::text IS NULL OR r.project_id = $5) AND ($6::text IS NULL OR r.environment_id = $6) AND ($7::text IS NULL OR r.agent_id = $7) AND ($8::text[] IS NULL OR r.status = ANY($8))
    AND ($9::text IS NULL OR r.model_name = $9) AND ($10::text IS NULL OR r.model_provider = $10) AND ($11::text IS NULL OR r.error_type = $11)
    AND ($12::float8 IS NULL OR extract(epoch FROM r.ended_at - r.started_at) * 1000 >= $12) AND ($13::text IS NULL OR r.id ILIKE $13 OR r.agent_name ILIKE $13 OR r.trace_id ILIKE $13) AND ($14::text[] IS NULL OR r.id = ANY($14))`;
  const params = [tx.tenantId, iso(f.window.from), iso(f.window.to), f.projects, f.project ?? null, f.environment ?? null, f.agent ?? null, f.status ? f.status.split(',') : null, f.model ?? null, f.provider ?? null, f.errorType ?? null,
    f.minDurationMs ?? null, f.search ? `%${f.search.replace(/[%_\\]/g, '\\$&')}%` : null, f.ids ?? null];
  const rows = await tx.query(
    `SELECT r.*, ${PLACEMENT} AS placement FROM agent_runs r WHERE ${where} AND ($15::timestamptz IS NULL OR (r.started_at, r.id) < ($15, $16::text)) ORDER BY r.started_at DESC, r.id DESC LIMIT $17`,
    [...params, before?.t ?? null, before?.id ?? null, f.limit + 1]);
  const [count] = await tx.query(`SELECT count(*) AS n FROM agent_runs r WHERE ${where}`, params);
  const page = rows.slice(0, f.limit);
  const last = page.at(-1);
  return { items: page.map(listItem), total: Number(count!.n), next_cursor: rows.length > f.limit && last ? Buffer.from(JSON.stringify({ t: last.started_at.toISOString(), id: last.id })).toString('base64url') : null };
}

const NOISE = /^toagis\.(?!step\.name)|^gen_ai\.(usage|request\.model|provider|operation|system)/;
const toTimelineItem = (r: SpanRow): TimelineItem => ({
  span_id: r.span_id, parent_span_id: r.parent_span_id, trace_id: r.trace_id, run_id: r.run_id, name: r.name, category: r.normalized.category,
  started_at: iso(r.started_at), ended_at: iso(r.ended_at), duration_ms: +r.ended_at - +r.started_at, status: r.status,
  error_type: r.normalized.errorType, error_message: r.status_message, target: r.normalized.toolName ?? r.normalized.mcpServer ?? r.normalized.endpoint, model: r.normalized.model,
  input_tokens: r.normalized.inputTokens, output_tokens: r.normalized.outputTokens, queue_wait_ms: r.normalized.queueWaitMs, ttft_ms: r.normalized.ttftMs,
  attributes: Object.fromEntries(Object.entries(r.attributes as Record<string, unknown>).filter(([k]) => !NOISE.test(k))),
});

export async function getRunRow(tx: TenantTx, runId: string, projects: ProjectScope): Promise<Row> {
  const [r] = await tx.query(`SELECT r.*, ${PLACEMENT} AS placement FROM agent_runs r WHERE r.tenant_id = $1 AND r.id = $2 AND ($3::text[] IS NULL OR r.project_id = ANY($3))`, [tx.tenantId, runId, projects]);
  if (!r) throw notFound('Run');
  return r;
}

export async function getTimeline(tx: TenantTx, run: Row): Promise<TimelineItem[]> {
  const rows = await tx.query<SpanRow>('SELECT * FROM spans WHERE tenant_id = $1 AND run_id = $2 AND project_id = $3 ORDER BY started_at, ended_at DESC, span_id LIMIT 2000', [tx.tenantId, run.id, run.project_id]);
  return rows.map(toTimelineItem);
}

export async function getRunDetail(tx: TenantTx, runId: string, projects: ProjectScope, now: Date) {
  const row = await getRunRow(tx, runId, projects);
  const timeline = await getTimeline(tx, row);
  const calls = timeline.filter((t) => t.category === 'model');
  const window = { from: row.started_at as Date, to: (row.ended_at ?? row.last_signal_at) as Date };
  const graph = await graphQuery(tx, row.entity_id, { from: window.from, to: new Date(Math.max(+window.to, +window.from + 1)) }, 'dependencies', projects, { maxDepth: 7 });
  const children = await tx.query(`SELECT r.*, ${PLACEMENT} AS placement FROM agent_runs r WHERE r.tenant_id = $1 AND r.parent_run_id = $2 AND r.project_id = $3 ORDER BY r.started_at LIMIT 50`, [tx.tenantId, runId, row.project_id]);
  const logs = await tx.query(
    `SELECT l.* FROM run_logs l WHERE l.tenant_id = $1 AND l.trace_id = $2 AND l.project_id = $3 AND (l.span_id IS NULL OR EXISTS (SELECT 1 FROM spans s WHERE s.tenant_id = l.tenant_id AND s.trace_id = l.trace_id AND s.span_id = l.span_id AND s.run_id = $4)) ORDER BY l.at LIMIT 200`,
    [tx.tenantId, row.trace_id, row.project_id, runId]);
  const infra = graph.nodes.filter((n) => n.kind !== 'agent_run').map((n) => n.id);
  const changes = await listChanges(tx, { from: new Date(+window.from - 30 * 60_000), to: new Date(Math.min(+now, +window.to + 5 * 60_000)) }, infra, 20);
  const missing: string[] = [];
  if (!row.ended_at) missing.push('End time');
  if (!calls.length) missing.push('Model calls');
  else {
    const noTokens = calls.filter((c) => c.input_tokens === null || c.output_tokens === null).length;
    if (noTokens) missing.push(`Token counts for ${noTokens} of ${calls.length} model calls`);
    if (!calls.some((c) => c.ttft_ms !== null)) missing.push('Time to first token');
  }
  if (row.resource_context.resolution === 'unavailable') missing.push('Pod, container and host identity');
  return {
    ...listItem(row), timeline, breakdown: latencyBreakdown(+row.started_at, row.ended_at ? +row.ended_at : null, timeline), graph, children: children.map(listItem), changes, missing,
    logs: logs.map((l) => ({ id: l.id, at: iso(l.at), severity: l.severity, severity_number: l.severity_number, body: l.body, span_id: l.span_id })),
  };
}

export async function listAgents(tx: TenantTx, w: Window, projects: ProjectScope) {
  const rows = await tx.query(
    `SELECT r.agent_id, r.project_id, max(r.agent_name) AS name, max(r.agent_version) AS version, count(*)::int AS runs, count(*) FILTER (WHERE r.status = 'failed')::int AS failed,
       count(*) FILTER (WHERE r.ended_at IS NULL AND r.status <> 'unknown')::int AS active, max(r.started_at) AS last_run_at,
       array_agg(extract(epoch FROM r.ended_at - r.started_at) * 1000) FILTER (WHERE r.ended_at IS NOT NULL) AS durations,
       sum(r.input_tokens)::float8 AS input_tokens, sum(r.output_tokens)::float8 AS output_tokens, count(*) FILTER (WHERE r.input_tokens IS NULL)::int AS runs_without_tokens,
       sum(r.estimated_cost) AS cost, count(*) FILTER (WHERE r.estimated_cost IS NULL)::int AS runs_without_cost, max(r.cost_currency) AS currency,
       array_agg(DISTINCT r.model_name) FILTER (WHERE r.model_name IS NOT NULL) AS models
     FROM agent_runs r WHERE r.tenant_id = $1 AND r.started_at BETWEEN $2 AND $3 AND ($4::text[] IS NULL OR r.project_id = ANY($4)) GROUP BY r.agent_id, r.project_id ORDER BY runs DESC, r.agent_id`,
    [tx.tenantId, iso(w.from), iso(w.to), projects]);
  return rows.map(({ durations, ...r }) => ({
    ...r, entity_id: entityId(tx.tenantId, 'agent', `${r.project_id}/${r.agent_id}`), last_run_at: iso(r.last_run_at), models: r.models ?? [],
    p50_ms: quantile((durations ?? []).map(Number), 0.5), p95_ms: quantile((durations ?? []).map(Number), 0.95),
  }));
}
