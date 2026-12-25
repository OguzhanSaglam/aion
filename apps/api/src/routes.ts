import { Readable } from 'node:stream';
import { ACTION_CATALOG, ACTIVE_RUN_STATUSES, type EntityKind, type IncidentState, type MetricSeries, type Permission } from '@toagis/contracts';
import { manifest as otlpManifest, SEMCONV_BASELINE } from '@toagis/adapter-opentelemetry';
import { manifest as prometheusManifest, metricsForKind } from '@toagis/adapter-prometheus';
import {
  type Access, type ActionInput, adapterHealth, AppError, audit, badRequest, checkWindow, clamp, type Db, decideAction, entityMetrics, getEntities, getEntity, getIncident, getInvestigation, getRunDetail, getRunRow, graphQuery,
  incidentAlerts, incidentTimeline, incidentWindow, ingestionHealth, investigate, issueToken, listActionRequests, listAgents, listAudit, listChanges, listEntities, listIncidents, listInvestigations, listPolicies, listRules, listRuns, listTenants,
  loadAccess, loadEdges, notFound, overview, type Principal, requestAction, type Runtime, setIncidentState, setPolicyEnabled, setReadOnly, syncByIdNow, type TenantTx, topology, verifyAudit, type Window,
  type ConnectionConfig, createChannel, createEnvironment, createInvite, createProject, deleteChannel, deleteConnection, deliverNotifications, listChannels, listConnections, listMembers, queueTest, revokeInvite, saveConnection, type SecretBox, setMemberGrants, updateRule,
  createPasswordReset, createRule, deleteRule, exportAuditPage, type NewRule, ruleOptions,
} from '@toagis/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Auth } from './auth.ts';
import { observe } from './telemetry.ts';

type Q = Record<string, string | undefined>;
const query = (req: FastifyRequest) => req.query as Q;
const params = (req: FastifyRequest) => req.params as Record<string, string>;

function windowOf(q: Q, fallbackMs = 3 * 3_600_000): Window {
  const to = q.to ? new Date(q.to) : new Date();
  return checkWindow({ from: q.from ? new Date(q.from) : new Date(+to - fallbackMs), to });
}
const intOf = (v: string | undefined, fallback: number, lo: number, hi: number) => { const n = v === undefined ? fallback : Number(v); if (!Number.isInteger(n)) throw badRequest('Expected a whole number'); return clamp(n, lo, hi); };
const note = { type: ['string', 'null'], maxLength: 1000 } as const;
const body = (properties: Record<string, unknown>, required: string[]) => ({ schema: { body: { type: 'object', properties, required, additionalProperties: false } } });

export async function apiRoutes(app: FastifyInstance, o: { db: Db; auth: Auth; runtime: Runtime; box: SecretBox; publicUrl: string; authMode: string }): Promise<void> {
  const { db, auth, runtime, box } = o;
  app.decorateRequest('principal', null as unknown as Principal);
  app.addHook('onRequest', async (req) => { (req as unknown as { principal: Principal }).principal = await auth.authenticate(req); });
  const principal = (req: FastifyRequest) => (req as unknown as { principal: Principal }).principal;

  const access = async (req: FastifyRequest, permission: Permission): Promise<Access> => {
    const tenant = (req.headers['x-toagis-tenant'] as string | undefined) ?? query(req).tenant;
    if (!tenant) throw badRequest('Send the organization id in X-Toagis-Tenant');
    const a = await loadAccess(db, principal(req), tenant);
    a.require(permission);
    return a;
  };
  /** Refused attempts are audited in their own transaction, because the refused one rolls back. */
  const auditedDenial = async <T>(a: Access, action: string, target: string, fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); } catch (e) {
      if (e instanceof AppError && e.status === 403) await db.tenant(a.tenantId, (tx) => audit(tx, { actor: a.principal.subject, action, target, outcome: 'denied', detail: { reason: e.code } }));
      throw e;
    }
  };
  const read = <T>(path: string, permission: Permission, fn: (c: { a: Access; q: Q; p: Record<string, string>; tx: TenantTx; projects: string[] | null }) => Promise<T>) =>
    app.get(path, async (req) => {
      const a = await access(req, permission);
      return db.tenant(a.tenantId, (tx) => fn({ a, q: query(req), p: params(req), tx, projects: a.projects(permission) }));
    });

  app.get('/me', async (req) => ({ user: { name: principal(req).name, subject: principal(req).subject }, tenants: await listTenants(db, principal(req)), auth_mode: o.authMode }));

  read('/context', 'policies:read', async ({ a, tx }) => {
    const [t] = await tx.query('SELECT id, name, read_only_mode, span_retention_days, entity_retention_days FROM tenants WHERE id = $1', [a.tenantId]);
    const scope = a.projects('telemetry:read');
    const projects = await tx.query('SELECT id, name FROM projects WHERE tenant_id = $1 AND ($2::text[] IS NULL OR id = ANY($2)) ORDER BY name', [a.tenantId, scope]);
    const environments = await tx.query('SELECT id, name, project_id FROM environments WHERE tenant_id = $1 AND ($2::text[] IS NULL OR project_id = ANY($2)) ORDER BY project_id, name', [a.tenantId, scope]);
    const rt = (await runtime.for(db, a.tenantId));
    return { tenant: t, projects, environments, permissions: a.permissions, roles: a.grants, simulated: Boolean(rt.metrics?.simulated) || rt.adapters.some((x) => x.simulated), semconv: SEMCONV_BASELINE, server_time: new Date().toISOString() };
  });

  app.get('/overview', async (req) => { const a = await access(req, 'telemetry:read'); return overview(db, a.tenantId, (await runtime.for(db, a.tenantId)).metrics, windowOf(query(req)), a.projects('telemetry:read')); });
  read('/topology', 'telemetry:read', ({ tx, q, projects }) => topology(tx, windowOf(q), projects));

  // Agent plane
  const runFilter = (q: Q, projects: string[] | null) => {
    const f: Parameters<typeof listRuns>[1] = { window: windowOf(q), projects, limit: intOf(q.limit, 50, 1, 200) };
    if (q.min_duration_ms) f.minDurationMs = intOf(q.min_duration_ms, 0, 0, 1e9);
    for (const [k, v] of [['project', q.project], ['environment', q.environment], ['agent', q.agent], ['model', q.model], ['provider', q.provider], ['errorType', q.error_type], ['search', q.search], ['cursor', q.cursor]] as const) if (v) f[k] = v.slice(0, 300);
    if (q.status) f.status = q.status === 'active' ? ACTIVE_RUN_STATUSES.join(',') : q.status;
    return f;
  };
  read('/runs', 'telemetry:read', ({ tx, q, projects }) => listRuns(tx, runFilter(q, projects)));
  read('/runs/facets', 'telemetry:read', async ({ tx, q, projects }) => {
    const w = windowOf(q);
    const [r] = await tx.query(
      `SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('id', agent_id, 'name', agent_name)), '[]') AS agents, coalesce(jsonb_agg(DISTINCT model_name) FILTER (WHERE model_name IS NOT NULL), '[]') AS models,
         coalesce(jsonb_agg(DISTINCT error_type) FILTER (WHERE error_type IS NOT NULL), '[]') AS error_types FROM agent_runs WHERE tenant_id = $1 AND started_at BETWEEN $2 AND $3 AND ($4::text[] IS NULL OR project_id = ANY($4))`,
      [tx.tenantId, w.from.toISOString(), w.to.toISOString(), projects]);
    return r;
  });
  read('/runs/:runId', 'telemetry:read', ({ tx, p, projects }) => getRunDetail(tx, p.runId!, projects, new Date()));
  read('/runs/:runId/timeline', 'telemetry:read', async ({ tx, p, projects }) => (await getRunDetail(tx, p.runId!, projects, new Date())).timeline);
  read('/agents', 'telemetry:read', ({ tx, q, projects }) => listAgents(tx, windowOf(q), projects));
  read('/agents/:agentId/runs', 'telemetry:read', ({ tx, q, p, projects }) => listRuns(tx, { ...runFilter(q, projects), agent: p.agentId! }));

  /** Metrics of everything the run depended on, for the time around it. */
  app.get('/runs/:runId/metrics', async (req) => {
    const a = await access(req, 'telemetry:read');
    const projects = a.projects('telemetry:read');
    const { w, targets } = await db.tenant(a.tenantId, async (tx) => {
      const r = await getRunRow(tx, params(req).runId!, projects);
      const run: Window = { from: r.started_at, to: new Date(Math.max(+(r.ended_at ?? r.last_signal_at), +r.started_at + 1000)) };
      const pad = Math.max(10 * 60_000, (+run.to - +run.from) * 2);
      const g = await graphQuery(tx, r.entity_id, run, 'dependencies', projects, { maxDepth: 7, kinds: ['pod', 'node', 'inference_server', 'gpu_device'] });
      const own = new Set((r.placement ?? []).flatMap((x: { pod_id: string; node_id: string | null }) => [x.pod_id, x.node_id]));
      return { w: { from: new Date(+run.from - pad), to: new Date(Math.min(Date.now(), +run.to + pad)) }, targets: g.nodes.filter((n) => own.has(n.id) || n.kind === 'inference_server' || n.kind === 'gpu_device') };
    });
    const KEYS: Partial<Record<EntityKind, string[]>> = { pod: ['cpu', 'memory'], node: ['cpu', 'memory'], inference_server: ['queue_depth'], gpu_device: ['gpu_utilization', 'gpu_memory'] };
    const rt = (await runtime.for(db, a.tenantId));
    const series = await Promise.all(targets.slice(0, 10).map(async (e) => (await entityMetrics(db, a.tenantId, rt.metrics, e, KEYS[e.kind]!, w)).map((s) => ({ ...s, entity_name: e.name, entity_kind: e.kind }))));
    return { window: w, series: series.flat() };
  });

  // Infrastructure plane
  read('/entities', 'telemetry:read', ({ tx, q, projects }) => listEntities(tx, {
    ...(q.kind ? { kinds: q.kind.split(',') } : {}), ...(q.status ? { status: q.status } : {}), ...(q.search ? { search: q.search.slice(0, 200) } : {}), includeTerminated: q.include_terminated === 'true', projects, limit: intOf(q.limit, 100, 1, 500), offset: intOf(q.offset, 0, 0, 100_000),
  }));
  read('/entities/:id', 'telemetry:read', async ({ tx, p, q, projects }) => {
    const entity = await getEntity(tx, p.id!, projects);
    const w = windowOf(q);
    const relationships = await loadEdges(tx, [entity.id], { from: +w.from, to: +w.to }, projects, 300);
    const others = await getEntities(tx, relationships.map((r) => (r.from_entity_id === entity.id ? r.to_entity_id : r.from_entity_id)), projects);
    const alerts = await tx.query(`SELECT id, rule_name, severity, state, started_at, resolved_at, summary, incident_id, no_data FROM alerts WHERE tenant_id = $1 AND entity_id = $2 ORDER BY started_at DESC LIMIT 20`, [tx.tenantId, entity.id]);
    return { entity, relationships: relationships.filter((r) => others.get(r.from_entity_id)?.kind !== 'agent_run').map((r) => ({ ...r, other: others.get(r.from_entity_id === entity.id ? r.to_entity_id : r.from_entity_id) ?? null })), alerts, changes: await listChanges(tx, w, [entity.id], 20), metrics: metricsForKind(entity.kind).map((m) => ({ key: m.key, title: m.title, unit: m.unit })) };
  });
  read('/entities/:id/relationships', 'telemetry:read', async ({ tx, p, q, projects }) => {
    const e = await getEntity(tx, p.id!, projects);
    const w = windowOf(q);
    return { items: await loadEdges(tx, [e.id], { from: +w.from, to: +w.to }, projects, 1000) };
  });
  app.get('/entities/:id/metrics', async (req) => {
    const a = await access(req, 'telemetry:read');
    const e = await db.tenant(a.tenantId, (tx) => getEntity(tx, params(req).id!, a.projects('telemetry:read')));
    const w = windowOf(query(req));
    return { window: w, series: await entityMetrics(db, a.tenantId, (await runtime.for(db, a.tenantId)).metrics, e, query(req).keys?.split(',') ?? null, w) };
  });

  const impact = async (tx: TenantTx, id: string, w: Window, projects: string[] | null) => {
    const entity = await getEntity(tx, id, projects);
    const g = await graphQuery(tx, id, w, 'dependents', projects, { maxDepth: 8, maxEntities: 5000 });
    const runEntities = g.nodes.filter((n) => n.kind === 'agent_run');
    const runs = runEntities.length ? await listRuns(tx, { window: w, projects, ids: runEntities.map((n) => n.external_ids.run_id!), limit: 200 }) : { items: [], total: 0 };
    const link = new Map(runEntities.map((n) => [n.id, n]));
    return { entity: { id: entity.id, name: entity.name, kind: entity.kind }, window: { from: w.from.toISOString(), to: w.to.toISOString() }, truncated: g.truncated,
      resources: g.nodes.filter((n) => n.kind !== 'agent_run'), edges: g.edges, runs_total: runs.total,
      runs: runs.items.map((r) => { const n = link.get(r.entity_id)!; return { ...r, impact: { confidence: n.confidence, candidate: n.candidate, overlap_from: n.overlap_from, overlap_to: n.overlap_to, path: n.path } }; }),
      note: 'These resources and runs depended on it during the window. That does not prove each of them failed or slowed down.' };
  };
  read('/entities/:id/impact', 'telemetry:read', ({ tx, p, q, projects }) => impact(tx, p.id!, windowOf(q), projects));
  app.get('/entities/:id/impact/export', async (req, reply) => {
    const a = await access(req, 'export:read');
    a.require('telemetry:read');
    const out = await db.tenant(a.tenantId, async (tx) => {
      const r = await impact(tx, params(req).id!, windowOf(query(req)), a.projects('telemetry:read'));
      await audit(tx, { actor: principal(req).subject, action: 'impact.export', target: params(req).id!, outcome: 'success', detail: { runs: r.runs_total, window: r.window } });
      return r;
    });
    return reply.header('content-disposition', 'attachment; filename="toagis-impact.json"').send({ exported_at: new Date().toISOString(), format: 'toagis.impact/v1', ...out });
  });

  app.get('/gpus', async (req) => {
    const a = await access(req, 'telemetry:read');
    const w = windowOf(query(req));
    const rt = (await runtime.for(db, a.tenantId));
    const list = await db.tenant(a.tenantId, async (tx) => {
      const { items } = await listEntities(tx, { kinds: ['gpu_device'], projects: a.projects('telemetry:read'), limit: 500, offset: 0 });
      const edges = await loadEdges(tx, items.map((g) => g.id), { from: +w.from, to: +w.to }, a.projects('telemetry:read'));
      const near = await getEntities(tx, edges.flatMap((e) => [e.from_entity_id]), a.projects('telemetry:read'));
      return items.map((g) => {
        const mine = edges.filter((e) => e.to_entity_id === g.id);
        return { entity: g, node: near.get(mine.find((e) => e.relationship_type === 'CONTAINS')?.from_entity_id ?? '') ?? null, users: mine.filter((e) => e.relationship_type === 'USES_DEVICE').map((e) => ({ entity: near.get(e.from_entity_id)!, edge: e })) };
      });
    });
    return { window: w, items: await Promise.all(list.map(async (g) => ({ ...g, series: await entityMetrics(db, a.tenantId, rt.metrics, g.entity, ['gpu_utilization', 'gpu_memory', 'gpu_temperature', 'gpu_power'], w) }))) };
  });

  app.get('/model-serving', async (req) => {
    const a = await access(req, 'telemetry:read');
    const projects = a.projects('telemetry:read');
    const w = windowOf(query(req));
    const rt = (await runtime.for(db, a.tenantId));
    const list = await db.tenant(a.tenantId, async (tx) => {
      const { items } = await listEntities(tx, { kinds: ['model_endpoint'], projects, limit: 200, offset: 0 });
      const stats = await tx.query(
        `SELECT normalized->>'endpoint' AS address, count(*)::int AS calls, count(*) FILTER (WHERE status = 'error')::int AS errors, percentile_disc(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - started_at) * 1000)::float8 AS p50_ms,
           percentile_disc(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - started_at) * 1000)::float8 AS p95_ms, percentile_disc(0.5) WITHIN GROUP (ORDER BY (normalized->>'ttftMs')::float8)::float8 AS ttft_ms, sum((normalized->>'outputTokens')::float8) AS output_tokens
         FROM spans WHERE tenant_id = $1 AND category = 'model' AND started_at BETWEEN $2 AND $3 AND ($4::text[] IS NULL OR project_id = ANY($4)) GROUP BY 1`, [tx.tenantId, w.from.toISOString(), w.to.toISOString(), projects]);
      const by = new Map(stats.map((s) => [s.address, s]));
      const out = [];
      for (const e of items) out.push({ entity: e, stats: by.get(e.external_ids.address) ?? null, serving: (await graphQuery(tx, e.id, w, 'dependencies', projects, { maxDepth: 5, kinds: ['inference_server', 'pod', 'gpu_device', 'node'] })).nodes });
      return out;
    });
    return { window: w, items: await Promise.all(list.map(async (x) => {
      const server = x.serving.find((n) => n.kind === 'inference_server');
      const series: MetricSeries[] = server ? await entityMetrics(db, a.tenantId, rt.metrics, server, ['queue_depth', 'requests_running', 'kv_cache', 'ttft_p95'], w) : [];
      return { ...x, series };
    })) };
  });

  // Incidents and investigations
  read('/incidents', 'incidents:read', ({ tx, q, projects }) => listIncidents(tx, projects, { ...(q.state ? { state: q.state } : {}), limit: intOf(q.limit, 50, 1, 200) }));
  read('/incidents/:id', 'incidents:read', async ({ tx, p, projects }) => {
    const incident = await getIncident(tx, p.id!, projects);
    const w = incidentWindow(incident, new Date());
    const window = { from: w.from, to: new Date(Math.max(+w.to, +w.from + 1000)) };
    const alerts = await incidentAlerts(tx, incident.id, projects);
    const seeds = [...new Set([incident.primary_entity.id, ...alerts.filter((x) => x.entity.kind !== 'agent').map((x) => x.entity.id)])].slice(0, 8);
    const maps: Awaited<ReturnType<typeof impact>>[] = [];
    for (const s of seeds) maps.push(await impact(tx, s, window, projects));
    const resources = new Map(maps.flatMap((m) => m.resources).map((n) => [n.id, n]));
    const runs = new Map(maps.flatMap((m) => m.runs).map((r) => [r.run.id, r]));
    const related = [...new Set([...seeds, ...resources.keys()])];
    const deps = await graphQuery(tx, incident.primary_entity.id, window, 'dependencies', projects, { maxDepth: 5 });
    return { incident, window, alerts, timeline: await incidentTimeline(tx, incident.id, window, [...related, ...deps.nodes.map((n) => n.id)]), resources: [...resources.values()],
      runs: [...runs.values()].sort((x, y) => y.run.started_at.localeCompare(x.run.started_at)), agents: [...new Set([...runs.values()].map((r) => r.agent_name))], investigations: await listInvestigations(tx, projects, { type: 'incident', id: incident.id, limit: 10 }), truncated: maps.some((m) => m.truncated) };
  });
  app.post<{ Params: { id: string }; Body: { state: IncidentState; note?: string | null } }>('/incidents/:id/state', body({ state: { enum: ['acknowledged', 'resolved'] }, note }, ['state']), async (req) => {
    const a = await access(req, 'incidents:write');
    return db.tenant(a.tenantId, (tx) => setIncidentState(tx, a, req.params.id, req.body.state, req.body.note ?? null));
  });
  app.post<{ Body: { subject_type: 'incident' | 'run'; subject_id: string } }>('/investigations', body({ subject_type: { enum: ['incident', 'run'] }, subject_id: { type: 'string', minLength: 1, maxLength: 200 } }, ['subject_type', 'subject_id']), async (req, reply) => {
    const a = await access(req, 'investigations:run');
    const rt = (await runtime.for(db, a.tenantId));
    const t0 = performance.now();
    const r = await investigate(db, a, { type: req.body.subject_type, id: req.body.subject_id, backend: rt.metrics, narrator: rt.narrator });
    observe('toagis_investigation_duration_seconds', { engine: rt.narrator ? 'model' : 'rules' }, (performance.now() - t0) / 1000);
    return reply.code(201).send(r);
  });
  read('/investigations', 'incidents:read', ({ tx, q, projects }) => listInvestigations(tx, projects, { ...(q.subject_type ? { type: q.subject_type } : {}), ...(q.subject_id ? { id: q.subject_id } : {}), limit: intOf(q.limit, 50, 1, 200) }));
  read('/investigations/:id', 'incidents:read', async ({ tx, p, projects }) => {
    const investigation = await getInvestigation(tx, p.id!, projects);
    const ids = [...investigation.result.affected_entities.map((e) => e.entity_id), ...investigation.result.proposed_actions.map((x) => x.target_entity_id)];
    return { investigation, entities: Object.fromEntries([...(await getEntities(tx, ids, projects))].map(([id, e]) => [id, { id, name: e.name, kind: e.kind, status: e.status, run_id: e.external_ids.run_id ?? null }])) };
  });
  read('/alert-rules', 'incidents:read', ({ tx }) => listRules(tx));
  read('/alert-rules/options', 'incidents:read', async () => ruleOptions());

  // Policy and approvals
  read('/policies', 'policies:read', async ({ a, tx }) => ({ policies: await listPolicies(tx), read_only: (await tx.query('SELECT read_only_mode FROM tenants WHERE id = $1', [a.tenantId]))[0]!.read_only_mode }));
  app.patch<{ Params: { id: string }; Body: { enabled: boolean } }>('/policies/:id', body({ enabled: { type: 'boolean' } }, ['enabled']), async (req) => {
    const a = await access(req, 'policies:write');
    a.require('policies:write', null);
    return db.tenant(a.tenantId, async (tx) => { await setPolicyEnabled(tx, a, req.params.id, req.body.enabled); return { ok: true }; });
  });
  app.put<{ Body: { enabled: boolean } }>('/settings/read-only', body({ enabled: { type: 'boolean' } }, ['enabled']), async (req) => {
    const a = await access(req, 'settings:write');
    a.require('settings:write', null);
    return db.tenant(a.tenantId, async (tx) => { await setReadOnly(tx, a, req.body.enabled); return { ok: true }; });
  });
  read('/actions/catalog', 'policies:read', async () => ACTION_CATALOG);
  read('/approvals', 'policies:read', ({ a, tx }) => listActionRequests(tx, a));
  app.post<{ Body: ActionInput }>('/actions', body({ action_id: { type: 'string', maxLength: 100 }, target_entity_id: { type: 'string', maxLength: 100 }, params: { type: 'object' }, idempotency_key: { type: 'string', minLength: 8, maxLength: 100 }, incident_id: { type: ['string', 'null'], maxLength: 100 } }, ['action_id', 'target_entity_id', 'params', 'idempotency_key']), async (req, reply) => {
    const a = await loadAccess(db, principal(req), String(req.headers['x-toagis-tenant'] ?? ''));
    return reply.code(201).send(await auditedDenial(a, 'action.request', req.body.action_id, async () => { a.require('actions:request'); return db.tenant(a.tenantId, (tx) => requestAction(tx, a, req.body)); }));
  });
  app.post<{ Params: { id: string }; Body: { decision: 'approve' | 'reject'; note?: string | null } }>('/approvals/:id/decision', body({ decision: { enum: ['approve', 'reject'] }, note }, ['decision']), async (req) => {
    const a = await loadAccess(db, principal(req), String(req.headers['x-toagis-tenant'] ?? ''));
    return auditedDenial(a, `action.${req.body.decision}`, req.params.id, async () => { a.require('actions:decide'); return db.tenant(a.tenantId, (tx) => decideAction(tx, a, req.params.id, req.body.decision, req.body.note ?? null)); });
  });

  // Integrations
  read('/integrations', 'telemetry:read', async ({ a, tx }) => {
    const rt = (await runtime.for(db, a.tenantId));
    const status = new Map((await adapterHealth(tx)).map((s) => [s.id, s]));
    return { ingestion: await ingestionHealth(tx, new Date()), items: [
      { id: 'opentelemetry', manifest: otlpManifest, configured: true, simulated: false, manageable: false, status: null },
      { id: 'prometheus', manifest: prometheusManifest, configured: rt.metrics !== null, simulated: rt.metrics?.simulated ?? false, manageable: false, status: null },
      ...rt.adapters.map((x) => ({ id: x.id, manifest: x.adapter.manifest, configured: true, simulated: x.simulated, manageable: true, status: status.get(x.id) ?? null })),
    ] };
  });
  app.post<{ Params: { id: string } }>('/integrations/:id/sync', async (req) => {
    const a = await access(req, 'integrations:manage');
    a.require('integrations:manage', null);
    const ok = await syncByIdNow(db, a.tenantId, (await runtime.for(db, a.tenantId)), req.params.id);
    await db.tenant(a.tenantId, (tx) => audit(tx, { actor: a.principal.subject, action: 'integration.sync', target: req.params.id, outcome: ok ? 'success' : 'failure' }));
    return { ok };
  });
  app.patch<{ Params: { id: string }; Body: { enabled: boolean } }>('/integrations/:id', body({ enabled: { type: 'boolean' } }, ['enabled']), async (req) => {
    const a = await access(req, 'integrations:manage');
    a.require('integrations:manage', null);
    return db.tenant(a.tenantId, async (tx) => {
      const r = await tx.query('UPDATE adapter_status SET enabled = $3 WHERE tenant_id = $1 AND id = $2 RETURNING id', [a.tenantId, req.params.id, req.body.enabled]);
      if (!r.length) throw notFound('Integration');
      await audit(tx, { actor: a.principal.subject, action: req.body.enabled ? 'integration.enable' : 'integration.disable', target: req.params.id, outcome: 'success' });
      return { ok: true };
    });
  });
  read('/ingest-tokens', 'integrations:manage', ({ tx, projects }) => tx.query('SELECT id, name, project_id, environment_id, created_at, revoked_at FROM ingest_tokens WHERE tenant_id = $1 AND ($2::text[] IS NULL OR project_id = ANY($2)) ORDER BY created_at DESC', [tx.tenantId, projects]));
  app.post<{ Body: { project_id: string; environment_id: string; name: string } }>('/ingest-tokens', body({ project_id: { type: 'string' }, environment_id: { type: 'string' }, name: { type: 'string', minLength: 1, maxLength: 80 } }, ['project_id', 'environment_id', 'name']), async (req, reply) => {
    const a = await access(req, 'integrations:manage');
    a.require('integrations:manage', req.body.project_id);
    const [env] = await db.tenant(a.tenantId, (tx) => tx.query('SELECT 1 FROM environments WHERE tenant_id = $1 AND id = $2 AND project_id = $3', [a.tenantId, req.body.environment_id, req.body.project_id]));
    if (!env) throw notFound('Environment');
    return reply.code(201).send({ token: await issueToken(db, { tenantId: a.tenantId, projectId: req.body.project_id, environmentId: req.body.environment_id }, req.body.name, a.principal.subject) });
  });

  // Organization settings. Everything here needs a tenant-wide admin.
  const manage = async (req: FastifyRequest) => { const a = await access(req, 'settings:write'); a.require('settings:write', null); return a; };
  const str = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength }) as const;
  const orNull = (maxLength: number) => ({ type: ['string', 'null'], maxLength }) as const;
  app.patch<{ Body: { name?: string; span_retention_days?: number; entity_retention_days?: number } }>('/settings/organization', body({ name: str(100), span_retention_days: { type: 'integer', minimum: 1, maximum: 365 }, entity_retention_days: { type: 'integer', minimum: 1, maximum: 730 } }, []), async (req) => {
    const a = await manage(req);
    return db.tenant(a.tenantId, async (tx) => {
      const b = req.body;
      await tx.query('UPDATE tenants SET name = coalesce($2, name), span_retention_days = coalesce($3, span_retention_days), entity_retention_days = coalesce($4, entity_retention_days) WHERE id = $1', [a.tenantId, b.name ?? null, b.span_retention_days ?? null, b.entity_retention_days ?? null]);
      await audit(tx, { actor: a.principal.subject, action: 'organization.update', target: a.tenantId, outcome: 'success', detail: { ...b } });
      return { ok: true };
    });
  });
  app.get('/settings/pricing', async (req) => { const a = await access(req, 'policies:read'); return (await db.tenant(a.tenantId, (tx) => tx.query('SELECT pricing FROM tenants WHERE id = $1', [a.tenantId])))[0]!.pricing; });
  app.put<{ Body: Record<string, unknown> }>('/settings/pricing', { schema: { body: { type: 'object', maxProperties: 200, additionalProperties: { type: 'object', properties: { input_per_million: { type: 'number', minimum: 0 }, output_per_million: { type: 'number', minimum: 0 }, currency: { type: 'string', pattern: '^[A-Z]{3}$' } }, required: ['input_per_million', 'output_per_million', 'currency'], additionalProperties: false } } } }, async (req) => {
    const a = await manage(req);
    return db.tenant(a.tenantId, async (tx) => {
      await tx.query('UPDATE tenants SET pricing = $2 WHERE id = $1', [a.tenantId, JSON.stringify(req.body)]);
      await audit(tx, { actor: a.principal.subject, action: 'pricing.update', target: a.tenantId, outcome: 'success', detail: { models: Object.keys(req.body) } });
      return { ok: true };
    });
  });
  app.post<{ Body: { name: string; environment: string } }>('/settings/projects', body({ name: str(100), environment: str(100) }, ['name', 'environment']), async (req, reply) => { const a = await manage(req); return reply.code(201).send(await db.tenant(a.tenantId, (tx) => createProject(tx, a, req.body.name, req.body.environment))); });
  app.post<{ Params: { id: string }; Body: { name: string } }>('/settings/projects/:id/environments', body({ name: str(100) }, ['name']), async (req, reply) => { const a = await manage(req); return reply.code(201).send(await db.tenant(a.tenantId, (tx) => createEnvironment(tx, a, req.params.id, req.body.name))); });
  app.get('/settings/members', async (req) => listMembers(db, (await manage(req)).tenantId));
  app.put<{ Params: { id: string }; Body: { grants: { role: string; project_id: string | null }[] } }>('/settings/members/:id', body({ grants: { type: 'array', maxItems: 50, items: { type: 'object', properties: { role: str(20), project_id: orNull(60) }, required: ['role', 'project_id'], additionalProperties: false } } }, ['grants']), async (req) => {
    const a = await manage(req);
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw notFound('Member');
    await setMemberGrants(db, a, req.params.id, req.body.grants);
    return { ok: true };
  });
  app.post<{ Body: { email: string; role: string; project_id: string | null } }>('/settings/invites', body({ email: str(255), role: str(20), project_id: orNull(60) }, ['email', 'role', 'project_id']), async (req, reply) => {
    const a = await manage(req);
    const i = await db.tenant(a.tenantId, (tx) => createInvite(tx, a, req.body));
    // After "#", so browsers never send the token to a server or a proxy log.
    return reply.code(201).send({ id: i.id, expires_at: i.expires_at, link: `${o.publicUrl}/invite#${i.token}` });
  });
  app.delete<{ Params: { id: string } }>('/settings/invites/:id', async (req) => { const a = await manage(req); await db.tenant(a.tenantId, (tx) => revokeInvite(tx, a, req.params.id)); return { ok: true }; });

  app.get('/connections', async (req) => { const a = await access(req, 'integrations:manage'); a.require('integrations:manage', null); return { managed_by_file: runtime.isFileManaged(a.tenantId), items: await db.tenant(a.tenantId, listConnections) }; });
  app.put<{ Body: { type: 'prometheus' | 'kubernetes'; config: ConnectionConfig; token?: string | null } }>('/connections', body({ type: { enum: ['prometheus', 'kubernetes'] }, token: orNull(8000), config: { type: 'object', properties: { url: str(500), cluster: str(63), org_id: str(200), cluster_domain: str(200), ca: str(20_000), linux: { type: 'boolean' }, nvidia_gpu: { type: 'boolean' } }, required: ['url'], additionalProperties: false } }, ['type', 'config']), async (req) => {
    const a = await access(req, 'integrations:manage');
    a.require('integrations:manage', null);
    if (runtime.isFileManaged(a.tenantId)) throw new AppError(409, 'managed_by_file', 'Connections for this organization are managed in a configuration file on the server');
    const { id } = await saveConnection(db, a, box, req.body);
    const rt = await runtime.for(db, a.tenantId, 0);
    // Try it right away, so a wrong address or token shows up now and not in the next worker cycle.
    let error: string | null = null;
    if (req.body.type === 'prometheus') { try { await rt.metrics!.queryInstant('vector(1)', new Date()); } catch (e) { error = (e as Error).message; } }
    for (const x of rt.adapters.filter((y) => (req.body.type === 'kubernetes' ? y.id === id : !error && !y.id.startsWith('kubernetes:')))) {
      if (!(await syncByIdNow(db, a.tenantId, rt, x.id))) error ??= (await db.tenant(a.tenantId, adapterHealth)).find((s) => s.id === x.id)?.last_error ?? 'The first collection failed';
    }
    return { id, ok: !error, error };
  });
  app.delete<{ Params: { id: string } }>('/connections/:id', async (req) => { const a = await access(req, 'integrations:manage'); a.require('integrations:manage', null); await db.tenant(a.tenantId, (tx) => deleteConnection(tx, a, req.params.id)); await runtime.for(db, a.tenantId, 0); return { ok: true }; });

  app.get('/channels', async (req) => db.tenant((await manage(req)).tenantId, listChannels));
  app.post<{ Body: { type: 'slack' | 'webhook'; name: string; url: string; min_severity: 'critical' | 'warning' | 'info' } }>('/channels', body({ type: { enum: ['slack', 'webhook'] }, name: str(80), url: str(1000), min_severity: { enum: ['critical', 'warning', 'info'] } }, ['type', 'name', 'url', 'min_severity']), async (req, reply) => reply.code(201).send(await createChannel(db, await manage(req), box, req.body)));
  app.delete<{ Params: { id: string } }>('/channels/:id', async (req) => { const a = await manage(req); await db.tenant(a.tenantId, (tx) => deleteChannel(tx, a, req.params.id)); return { ok: true }; });
  app.post<{ Params: { id: string } }>('/channels/:id/test', async (req) => {
    const a = await manage(req);
    await db.tenant(a.tenantId, (tx) => queueTest(tx, req.params.id));
    await deliverNotifications(db, a.tenantId, { box, publicUrl: o.publicUrl });
    const c = (await db.tenant(a.tenantId, listChannels)).find((x) => x.id === req.params.id);
    return c!.last_delivery;
  });
  app.patch<{ Params: { id: string }; Body: { enabled?: boolean; for_seconds?: number; threshold?: number; severity?: 'critical' | 'warning' | 'info' } }>('/alert-rules/:id', body({ enabled: { type: 'boolean' }, for_seconds: { type: 'integer', minimum: 0, maximum: 3600 }, threshold: { type: 'number', minimum: 0, maximum: 1e15 }, severity: { enum: ['critical', 'warning', 'info'] } }, []), async (req) => { const a = await manage(req); return db.tenant(a.tenantId, (tx) => updateRule(tx, a, req.params.id, req.body)); });
  app.post<{ Body: NewRule }>('/alert-rules', body({ name: str(80), severity: { enum: ['critical', 'warning', 'info'] }, for_seconds: { type: 'integer', minimum: 0, maximum: 3600 }, type: { enum: ['metric', 'entity_status', 'run_failure_rate', 'run_latency'] }, name_contains: orNull(100), kind: str(40), metric: str(60), op: { enum: ['>', '<'] }, threshold: { type: 'number' }, window_minutes: { type: 'integer' }, min_runs: { type: 'integer' } }, ['name', 'severity', 'for_seconds', 'type']), async (req, reply) => { const a = await manage(req); return reply.code(201).send(await db.tenant(a.tenantId, (tx) => createRule(tx, a, req.body))); });
  app.delete<{ Params: { id: string } }>('/alert-rules/:id', async (req) => { const a = await manage(req); await db.tenant(a.tenantId, (tx) => deleteRule(tx, a, req.params.id)); return { ok: true }; });
  app.post<{ Params: { id: string } }>('/settings/members/:id/reset-link', async (req, reply) => {
    const a = await manage(req);
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw notFound('Member');
    const r = await createPasswordReset(db, a, req.params.id);
    return reply.code(201).send({ email: r.email, expires_at: r.expires_at, link: `${o.publicUrl}/reset#${r.token}` });
  });
  app.delete<{ Params: { id: string } }>('/ingest-tokens/:id', async (req) => {
    const a = await access(req, 'integrations:manage');
    const [t] = /^[0-9a-f-]{36}$/.test(req.params.id) ? await db.tenant(a.tenantId, (tx) => tx.query('SELECT project_id FROM ingest_tokens WHERE tenant_id = $1 AND id = $2', [a.tenantId, req.params.id])) : [];
    if (!t) throw notFound('Token');
    a.require('integrations:manage', t.project_id);
    await db.system((tx) => tx.query('UPDATE ingest_tokens SET revoked_at = now() WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL', [a.tenantId, req.params.id]));
    await db.tenant(a.tenantId, (tx) => audit(tx, { actor: a.principal.subject, action: 'ingest_token.revoke', target: req.params.id, outcome: 'success' }));
    return { ok: true };
  });

  // Audit
  read('/audit', 'audit:read', ({ tx, q }) => listAudit(tx, { limit: intOf(q.limit, 100, 1, 500), ...(q.before ? { before: intOf(q.before, 0, 0, Number.MAX_SAFE_INTEGER) } : {}) }));
  app.get('/audit/export', async (req, reply) => {
    const a = await access(req, 'audit:read');
    await db.tenant(a.tenantId, (tx) => audit(tx, { actor: a.principal.subject, action: 'audit.export', target: a.tenantId, outcome: 'success' }));
    const lines = async function* () { for (let after = 0; ;) { const page = await db.tenant(a.tenantId, (tx) => exportAuditPage(tx, after, 1000)); if (page.length) yield page.map((e) => `${JSON.stringify(e)}\n`).join(''); if (page.length < 1000) return; after = page.at(-1)!.seq; } };
    return reply.header('content-type', 'application/x-ndjson').header('content-disposition', 'attachment; filename="toagis-audit.jsonl"').send(Readable.from(lines()));
  });
  read('/audit/verify', 'audit:read', ({ tx }) => verifyAudit(tx));

  read('/search', 'telemetry:read', async ({ tx, q, projects }) => {
    const term = (q.q ?? '').trim().slice(0, 100);
    if (term.length < 2) return { entities: [], runs: [] };
    const entities = await listEntities(tx, { search: term, kinds: ['agent', 'node', 'host', 'pod', 'gpu_device', 'inference_server', 'model_endpoint', 'mcp_server', 'database', 'cache', 'workload', 'tool'], projects, limit: 8, offset: 0 });
    const runs = await listRuns(tx, { window: { from: new Date(Date.now() - 7 * 86_400_000), to: new Date() }, projects, search: term, limit: 5 });
    return { entities: entities.items.map((e) => ({ id: e.id, kind: e.kind, name: e.name, status: e.status })), runs: runs.items.map((r) => ({ id: r.run.id, agent: r.agent_name, status: r.run.status })) };
  });

  /** Tells open consoles which views changed. Carries topic names only, never data. */
  let streams = 0;
  app.get('/stream', async (req: FastifyRequest, reply: FastifyReply) => {
    const a = await access(req, 'telemetry:read');
    if (streams >= 500) throw new AppError(503, 'busy', 'Too many open streams');
    streams++;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const latest = () => db.tenant(a.tenantId, (tx) => tx.query('SELECT coalesce(max(id), 0) AS id FROM outbox WHERE tenant_id = $1', [a.tenantId]));
    let last = Number((await latest())[0]!.id);
    let beat = 0;
    const timer = setInterval(async () => {
      try {
        const rows = await db.tenant(a.tenantId, (tx) => tx.query('SELECT max(id) AS id, topic FROM outbox WHERE tenant_id = $1 AND id > $2 GROUP BY topic', [a.tenantId, last]));
        for (const r of rows) { last = Math.max(last, Number(r.id)); res.write(`event: change\ndata: ${JSON.stringify({ topic: r.topic })}\n\n`); }
        if (++beat % 5 === 0) res.write(': keep-alive\n\n');
      } catch { res.end(); }
    }, 3000);
    // Membership can be revoked while a stream is open, so streams are short-lived and reconnect.
    const expiry = setTimeout(() => res.end(), 10 * 60_000);
    req.raw.on('close', () => { streams--; clearInterval(timer); clearTimeout(expiry); });
  });
}
