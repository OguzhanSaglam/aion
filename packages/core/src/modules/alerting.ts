import type { EntityKind, IncidentState, MetricsBackend, Severity } from '@aion/contracts';
import type { Db, Row, TenantTx } from '../db.ts';
import { AppError, iso, isoOrNull, newId, notFound, quantile } from '../util.ts';
import type { Access } from './identity.ts';
import { audit } from './audit.ts';
import { walk } from './correlation.ts';
import { listChanges, type ProjectScope, toEntity } from './inventory.ts';
import { queueNotifications } from './notifications.ts';
import { formatValue, metricDefinition, pooled, runMetric, selectorFor } from './metrics.ts';

export type RuleCondition =
  | { type: 'metric'; kind: EntityKind; metric: string; op: '>' | '<'; threshold: number }
  | { type: 'entity_status'; kind: EntityKind; statuses: string[] }
  | { type: 'run_failure_rate'; window_seconds: number; min_runs: number; threshold_percent: number }
  | { type: 'run_latency'; window_seconds: number; baseline_seconds: number; min_runs: number; factor: number };

export interface AlertRule { id: string; name: string; description: string; severity: Severity; condition: RuleCondition; for_seconds: number; enabled: boolean }

export const DEFAULT_RULES: AlertRule[] = [
  { id: 'node-not-ready', name: 'Node not ready', description: 'The Kubernetes node reports NotReady, or the control plane lost contact with it.', severity: 'critical', for_seconds: 0, enabled: true, condition: { type: 'entity_status', kind: 'node', statuses: ['critical', 'unreachable'] } },
  { id: 'pod-crash', name: 'Pod failing', description: 'A pod failed or is crash looping.', severity: 'warning', for_seconds: 0, enabled: true, condition: { type: 'entity_status', kind: 'pod', statuses: ['critical'] } },
  { id: 'gpu-saturated', name: 'GPU saturated', description: 'Device utilization stays above 95%.', severity: 'warning', for_seconds: 300, enabled: true, condition: { type: 'metric', kind: 'gpu_device', metric: 'gpu_utilization', op: '>', threshold: 95 } },
  { id: 'model-queue', name: 'Model server queue growing', description: 'More than 10 requests are waiting for the model server.', severity: 'critical', for_seconds: 180, enabled: true, condition: { type: 'metric', kind: 'inference_server', metric: 'queue_depth', op: '>', threshold: 10 } },
  { id: 'agent-failures', name: 'Agent failure rate', description: 'At least 25% of an agent\'s runs, and at least two, failed in the last 15 minutes.', severity: 'critical', for_seconds: 0, enabled: true, condition: { type: 'run_failure_rate', window_seconds: 900, min_runs: 5, threshold_percent: 25 } },
  { id: 'agent-slow', name: 'Agent slower than usual', description: 'Median run time is at least twice the median of the previous hour.', severity: 'warning', for_seconds: 0, enabled: true, condition: { type: 'run_latency', window_seconds: 900, baseline_seconds: 3600, min_runs: 4, factor: 2 } },
];

export async function seedRules(tx: TenantTx): Promise<void> {
  for (const r of DEFAULT_RULES) {
    await tx.query('INSERT INTO alert_rules (id, tenant_id, name, description, severity, condition, for_seconds, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING',
      [r.id, tx.tenantId, r.name, r.description, r.severity, JSON.stringify(r.condition), r.for_seconds, r.enabled]);
  }
}
/** Only the numbers are editable. What a rule looks at is fixed, so a change cannot turn it into something else. */
export async function updateRule(tx: TenantTx, access: Access, id: string, change: { enabled?: boolean; for_seconds?: number; threshold?: number; severity?: Severity }): Promise<AlertRule> {
  const rule = (await listRules(tx)).find((r) => r.id === id);
  if (!rule) throw notFound('Alert rule');
  const c = { ...rule.condition };
  if (change.threshold !== undefined) {
    if (c.type === 'metric') c.threshold = change.threshold;
    else if (c.type === 'run_failure_rate') c.threshold_percent = change.threshold;
    else if (c.type === 'run_latency') c.factor = change.threshold;
    else throw new AppError(400, 'bad_request', 'This rule has no threshold');
    if (!(change.threshold > 0) || (c.type === 'run_latency' && change.threshold < 1.1) || (c.type === 'run_failure_rate' && change.threshold > 100)) throw new AppError(400, 'bad_request', 'The threshold is out of range');
  }
  await tx.query('UPDATE alert_rules SET condition = $3, enabled = $4, for_seconds = $5, severity = $6 WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id, JSON.stringify(c), change.enabled ?? rule.enabled, change.for_seconds ?? rule.for_seconds, change.severity ?? rule.severity]);
  await audit(tx, { actor: access.principal.subject, action: 'alert_rule.update', target: id, outcome: 'success', detail: { ...change } });
  return (await listRules(tx)).find((r) => r.id === id)!;
}
export const listRules = (tx: TenantTx) => tx.query<AlertRule>('SELECT id, name, description, severity, condition, for_seconds, enabled FROM alert_rules WHERE tenant_id = $1 ORDER BY name', [tx.tenantId]);

interface Outcome {
  rule: AlertRule; entityId: string; entityName: string; kind: EntityKind;
  state: 'breach' | 'ok' | 'no_data';
  since: Date; value: number | null; threshold: number | null; unit: string | null; summary: string; evidence: Record<string, unknown>;
}

async function evaluateRule(db: Db, tenantId: string, backend: MetricsBackend | null, rule: AlertRule, now: Date): Promise<Outcome[]> {
  const c = rule.condition;
  if (c.type === 'entity_status') {
    const rows = await db.tenant(tenantId, (tx) => tx.query(`SELECT * FROM entities WHERE tenant_id = $1 AND kind = $2 AND status <> 'terminated'`, [tenantId, c.kind]));
    return rows.map((r) => ({
      rule, entityId: r.id, entityName: r.name, kind: c.kind, since: now, value: null, threshold: null, unit: null, evidence: { source_status: r.source_status },
      // Stale and unknown are gaps in what we know. They neither raise nor clear an alert.
      state: c.statuses.includes(r.status) ? 'breach' as const : r.status === 'stale' || r.status === 'unknown' ? 'no_data' as const : 'ok' as const,
      summary: `${r.name}: ${r.source_status ?? r.status}`,
    }));
  }
  if (c.type === 'metric') {
    const def = metricDefinition(c.kind, c.metric);
    if (!def) return [];
    const window = { from: new Date(+now - Math.max(rule.for_seconds, 60) * 1000), to: now };
    const targets = await db.tenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT * FROM entities WHERE tenant_id = $1 AND kind = $2 AND status <> 'terminated' LIMIT 1000`, [tenantId, c.kind]);
      const out = [];
      for (const r of rows) { const e = toEntity(r); out.push({ e, sel: await selectorFor(tx, e, window) }); }
      return out;
    });
    return pooled(targets, 8, async ({ e, sel }) => {
      const s = await runMetric(backend, def, e.id, sel, window);
      const known = s.points.filter((p) => p.v !== null);
      const breaches = (v: number) => (c.op === '>' ? v > c.threshold : v < c.threshold);
      const last = known.at(-1);
      const peak = known.length ? known.reduce((a, b) => (c.op === '>' ? Math.max(a, b.v!) : Math.min(a, b.v!)), known[0]!.v!) : null;
      const enough = known.length >= Math.max(2, Math.floor(s.points.length * 0.8));
      const state = !last || +now - last.t > 180_000 ? 'no_data' as const : enough && known.every((p) => breaches(p.v!)) ? 'breach' as const : known.slice(-2).every((p) => !breaches(p.v!)) ? 'ok' as const : 'no_data' as const;
      return { rule, entityId: e.id, entityName: e.name, kind: e.kind, state, since: new Date(known[0]?.t ?? +now), value: peak, threshold: c.threshold, unit: def.unit,
        summary: `${def.title} on ${e.name} ${c.op === '>' ? 'reached' : 'fell to'} ${peak === null ? 'an unknown value' : formatValue(peak, def.unit)} (threshold ${formatValue(c.threshold, def.unit)})`,
        evidence: { metric: c.metric, query: s.query, source: s.source, simulated: s.simulated } };
    });
  }
  // Rules on agent behavior are computed from stored runs.
  const span = c.type === 'run_latency' ? c.window_seconds + c.baseline_seconds : c.window_seconds;
  const rows = await db.tenant(tenantId, (tx) => tx.query(
    `SELECT r.agent_name, r.project_id, r.status, r.started_at, r.ended_at, r.entity_id, e.attributes->>'agent_entity_id' AS agent_entity FROM agent_runs r JOIN entities e ON e.id = r.entity_id
     WHERE r.tenant_id = $1 AND r.ended_at BETWEEN $2 AND $3`, [tenantId, iso(+now - span * 1000), iso(now)]));
  const byAgent = Map.groupBy(rows, (r) => r.agent_entity as string);
  const cut = +now - c.window_seconds * 1000;
  return [...byAgent].flatMap(([entityId, runs]): Outcome[] => {
    const recent = runs.filter((r) => +r.ended_at >= cut);
    const base = { rule, entityId, entityName: runs[0]!.agent_name as string, kind: 'agent' as const };
    const ms = (r: Row) => +r.ended_at - +r.started_at;
    if (c.type === 'run_failure_rate') {
      if (recent.length < c.min_runs) return [];
      const failed = recent.filter((r) => r.status === 'failed');
      const rate = (100 * failed.length) / recent.length;
      return [{ ...base, state: rate >= c.threshold_percent && failed.length >= 2 ? 'breach' : 'ok', since: failed.length ? new Date(Math.min(...failed.map((r) => +r.ended_at))) : now, value: rate, threshold: c.threshold_percent, unit: 'percent',
        summary: `${failed.length} of ${recent.length} runs of ${base.entityName} failed in ${c.window_seconds / 60} minutes`, evidence: { anchors: failed.slice(0, 10).map((r) => r.entity_id) } }];
    }
    const before = runs.filter((r) => +r.ended_at < cut);
    if (recent.length < c.min_runs || before.length < c.min_runs) return [];
    const m = quantile(recent.map(ms), 0.5)!;
    const b = quantile(before.map(ms), 0.5)!;
    const slow = recent.filter((r) => ms(r) > b * c.factor);
    return [{ ...base, state: m >= b * c.factor ? 'breach' : 'ok', since: slow.length ? new Date(Math.min(...slow.map((r) => +r.started_at))) : now, value: m / b, threshold: c.factor, unit: 'ratio',
      summary: `Median run time of ${base.entityName} is ${(m / 1000).toFixed(1)} s, ${(m / b).toFixed(1)}x the previous hour (${(b / 1000).toFixed(1)} s)`, evidence: { anchors: slow.slice(0, 10).map((r) => r.entity_id) } }];
  });
}

/** Lower is closer to the likely origin. Decides which alert names the incident. */
const DEPTH: Partial<Record<EntityKind, number>> = { node: 0, host: 0, gpu_device: 2, inference_server: 1, model_endpoint: 1, pod: 3, agent: 5 };
const SEVERITY: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

async function findRelatedIncident(tx: TenantTx, o: Outcome, now: Date): Promise<string | null> {
  const open = await tx.query(
    `SELECT i.id, array_agg(a.entity_id) AS entities, jsonb_agg(a.evidence->'anchors') AS anchors FROM incidents i JOIN alerts a ON a.incident_id = i.id
     WHERE i.tenant_id = $1 AND (i.state IN ('open','acknowledged') OR (i.state = 'mitigated' AND i.mitigated_at > $2)) GROUP BY i.id ORDER BY max(i.started_at) DESC`, [tx.tenantId, iso(+now - 900_000)]);
  if (!open.length) return null;
  const anchors = (o.evidence.anchors as string[] | undefined) ?? [];
  const near = new Set<string>([o.entityId, ...anchors]);
  const window = { from: new Date(+o.since - 300_000), to: now };
  for (const start of anchors.length ? anchors.slice(0, 5) : [o.entityId]) {
    for (const direction of ['dependencies', 'dependents'] as const) {
      for (const r of (await walk(tx, start, window, direction, null, { maxDepth: 6, maxEntities: 500 })).reached) near.add(r.entity_id);
    }
  }
  const hit = open.find((i) => [...(i.entities as string[]), ...((i.anchors as (string[] | null)[]).flatMap((a) => a ?? []))].some((id) => near.has(id)));
  return hit?.id ?? null;
}

const event = (tx: TenantTx, incidentId: string, at: Date, type: string, message: string, actor: string | null = null, link: string | null = null) =>
  tx.query('INSERT INTO incident_events (tenant_id, incident_id, at, type, message, actor, link) VALUES ($1,$2,$3,$4,$5,$6,$7)', [tx.tenantId, incidentId, iso(at), type, message, actor, link]);

async function refreshIncident(tx: TenantTx, id: string, now: Date, isNew: boolean): Promise<void> {
  const alerts = await tx.query(`SELECT a.*, e.kind FROM alerts a JOIN entities e ON e.id = a.entity_id WHERE a.tenant_id = $1 AND a.incident_id = $2`, [tx.tenantId, id]);
  const lead = [...alerts].sort((a, b) => (DEPTH[a.kind as EntityKind] ?? 4) - (DEPTH[b.kind as EntityKind] ?? 4) || SEVERITY[a.severity as Severity] - SEVERITY[b.severity as Severity] || +a.started_at - +b.started_at)[0]!;
  const severity = [...alerts].sort((a, b) => SEVERITY[a.severity as Severity] - SEVERITY[b.severity as Severity])[0]!.severity;
  const [inc] = await tx.query('SELECT state, severity FROM incidents WHERE id = $1 AND tenant_id = $2', [id, tx.tenantId]);
  const firing = alerts.some((a) => a.state === 'firing');
  let state = inc!.state as IncidentState;
  if (!firing && (state === 'open' || state === 'acknowledged')) {
    state = 'mitigated';
    await event(tx, id, now, 'state', 'All alerts cleared. The incident stays open for review until an operator resolves it.');
  } else if (firing && state === 'mitigated') {
    state = 'open';
    await event(tx, id, now, 'state', 'Alerts are firing again. The incident was reopened.');
  }
  const name = (await tx.query('SELECT name FROM entities WHERE id = $1', [lead.entity_id]))[0]!.name;
  await tx.query(
    `UPDATE incidents SET title = $3, severity = $4, primary_entity_id = $5, started_at = $6, updated_at = $7, state = $8, mitigated_at = CASE WHEN $8 = 'mitigated' THEN coalesce(mitigated_at, $7) ELSE NULL END WHERE tenant_id = $1 AND id = $2`,
    [tx.tenantId, id, `${lead.rule_name}: ${name}`, severity, lead.entity_id, iso(Math.min(...alerts.map((a) => +a.started_at))), iso(now), state]);
  const was = inc!.state as IncidentState;
  const news = isNew ? 'incident.opened' : state !== was ? (state === 'mitigated' ? 'incident.mitigated' : 'incident.reopened') : SEVERITY[severity as Severity] < SEVERITY[inc!.severity as Severity] ? 'incident.escalated' : null;
  if (news) await queueNotifications(tx, id, news, now);
}

export async function evaluateAlerts(db: Db, tenantId: string, backend: MetricsBackend | null, now = new Date()): Promise<{ fired: number; resolved: number }> {
  const rules = (await db.tenant(tenantId, listRules)).filter((r) => r.enabled);
  const outcomes: Outcome[] = [];
  for (const r of rules) outcomes.push(...(await evaluateRule(db, tenantId, backend, r, now)));
  // Infrastructure first, so symptoms attach to the incident of their likely origin.
  outcomes.sort((a, b) => (DEPTH[a.kind] ?? 4) - (DEPTH[b.kind] ?? 4));
  return db.tenant(tenantId, async (tx) => {
    const firing = await tx.query(`SELECT * FROM alerts WHERE tenant_id = $1 AND state = 'firing'`, [tenantId]);
    const byKey = new Map(firing.map((a) => [`${a.rule_id}|${a.entity_id}`, a]));
    const touched = new Set<string>();
    let fired = 0;
    let resolved = 0;
    const created = new Set<string>();
    const evaluated = new Set<string>();
    for (const o of outcomes) {
      const key = `${o.rule.id}|${o.entityId}`;
      evaluated.add(key);
      const current = byKey.get(key);
      if (current) {
        if (o.state === 'ok') {
          resolved++;
          await tx.query(`UPDATE alerts SET state = 'resolved', resolved_at = $3, last_evaluated_at = $3, no_data = false WHERE tenant_id = $1 AND id = $2`, [tenantId, current.id, iso(now)]);
          if (current.incident_id) { await event(tx, current.incident_id, now, 'alert_resolved', `${o.rule.name} cleared on ${o.entityName}`); touched.add(current.incident_id); }
        } else {
          await tx.query(`UPDATE alerts SET last_evaluated_at = $3, no_data = $4, value = CASE WHEN $4 THEN value ELSE greatest(value, $5) END WHERE tenant_id = $1 AND id = $2`, [tenantId, current.id, iso(now), o.state === 'no_data', o.value]);
        }
        continue;
      }
      if (o.state !== 'breach') continue;
      let incident = await findRelatedIncident(tx, o, now);
      if (!incident) {
        incident = newId('inc');
        created.add(incident);
        const [n] = await tx.query('SELECT coalesce(max(number), 0) + 1 AS n FROM incidents WHERE tenant_id = $1', [tenantId]);
        await tx.query(`INSERT INTO incidents (id, tenant_id, number, title, severity, state, primary_entity_id, started_at, updated_at) VALUES ($1,$2,$3,$4,$5,'open',$6,$7,$8)`,
          [incident, tenantId, n!.n, `${o.rule.name}: ${o.entityName}`, o.rule.severity, o.entityId, iso(o.since), iso(now)]);
      }
      await tx.query(
        `INSERT INTO alerts (id, tenant_id, rule_id, rule_name, severity, entity_id, incident_id, state, started_at, last_evaluated_at, value, threshold, unit, summary, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,'firing',$8,$9,$10,$11,$12,$13,$14)`,
        [newId('alt'), tenantId, o.rule.id, o.rule.name, o.rule.severity, o.entityId, incident, iso(o.since), iso(now), o.value, o.threshold, o.unit, o.summary, JSON.stringify(o.evidence)]);
      await event(tx, incident, now, 'alert_fired', o.summary);
      touched.add(incident);
      fired++;
    }
    // The subject no longer exists (a replaced pod, for instance), so its alert has nothing left to watch.
    for (const [key, a] of byKey) {
      if (evaluated.has(key)) continue;
      const [e] = await tx.query('SELECT status, name FROM entities WHERE id = $1', [a.entity_id]);
      if (e?.status !== 'terminated') continue;
      resolved++;
      await tx.query(`UPDATE alerts SET state = 'resolved', resolved_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, a.id, iso(now)]);
      if (a.incident_id) { await event(tx, a.incident_id, now, 'alert_resolved', `${a.rule_name} ended: ${e.name} no longer exists`); touched.add(a.incident_id); }
    }
    for (const id of touched) await refreshIncident(tx, id, now, created.has(id));
    if (touched.size) await tx.query("INSERT INTO outbox (tenant_id, topic) VALUES ($1, 'incidents')", [tenantId]);
    return { fired, resolved };
  });
}

const toIncident = (r: Row) => ({
  id: r.id as string, number: r.number as number, title: r.title as string, severity: r.severity as Severity, state: r.state as IncidentState,
  primary_entity: { id: r.primary_entity_id as string, name: r.entity_name as string, kind: r.entity_kind as EntityKind },
  started_at: iso(r.started_at), updated_at: iso(r.updated_at), mitigated_at: isoOrNull(r.mitigated_at), resolved_at: isoOrNull(r.resolved_at), alerts: Number(r.alerts), firing: Number(r.firing),
});
/** Incidents whose alerts are all on another project's agents are hidden from project-scoped members. */
const INCIDENT_SELECT = `SELECT i.*, e.name AS entity_name, e.kind AS entity_kind, (SELECT count(*) FROM alerts a WHERE a.incident_id = i.id) AS alerts, (SELECT count(*) FROM alerts a WHERE a.incident_id = i.id AND a.state = 'firing') AS firing
  FROM incidents i JOIN entities e ON e.id = i.primary_entity_id WHERE i.tenant_id = $1 AND ($2::text[] IS NULL OR e.project_id IS NULL OR e.project_id = ANY($2))`;

export async function listIncidents(tx: TenantTx, projects: ProjectScope, o: { state?: string; limit: number }) {
  return (await tx.query(`${INCIDENT_SELECT} AND ($3::text[] IS NULL OR i.state = ANY($3)) ORDER BY array_position(ARRAY['open','acknowledged','mitigated','resolved'], i.state), i.started_at DESC LIMIT $4`, [tx.tenantId, projects, o.state ? o.state.split(',') : null, o.limit])).map(toIncident);
}
export async function getIncident(tx: TenantTx, id: string, projects: ProjectScope) {
  const [r] = await tx.query(`${INCIDENT_SELECT} AND i.id = $3`, [tx.tenantId, projects, id]);
  if (!r) throw notFound('Incident');
  return toIncident(r);
}
export const incidentAlerts = async (tx: TenantTx, id: string, projects: ProjectScope) => (await tx.query(
  `SELECT a.*, e.name AS entity_name, e.kind AS entity_kind FROM alerts a JOIN entities e ON e.id = a.entity_id WHERE a.tenant_id = $1 AND a.incident_id = $2 AND ($3::text[] IS NULL OR e.project_id IS NULL OR e.project_id = ANY($3)) ORDER BY a.started_at`, [tx.tenantId, id, projects]))
  .map((a) => ({ id: a.id as string, rule_id: a.rule_id as string, rule_name: a.rule_name as string, severity: a.severity as Severity, state: a.state as 'firing' | 'resolved', entity: { id: a.entity_id as string, name: a.entity_name as string, kind: a.entity_kind as EntityKind },
    started_at: iso(a.started_at), resolved_at: isoOrNull(a.resolved_at), no_data: a.no_data as boolean, value: a.value as number | null, threshold: a.threshold as number | null, unit: a.unit as string | null, summary: a.summary as string, evidence: a.evidence as Record<string, any> }));

export type IncidentView = Awaited<ReturnType<typeof getIncident>>;
export const incidentWindow = (i: Pick<IncidentView, 'started_at' | 'mitigated_at' | 'resolved_at'>, now: Date) => ({ from: new Date(i.started_at), to: new Date(i.mitigated_at ?? i.resolved_at ?? +now) });

export async function incidentTimeline(tx: TenantTx, id: string, w: { from: Date; to: Date }, related: string[]) {
  const events = await tx.query('SELECT at, type, message, actor, link FROM incident_events WHERE tenant_id = $1 AND incident_id = $2 ORDER BY at, id', [tx.tenantId, id]);
  const changes = await listChanges(tx, { from: new Date(+w.from - 30 * 60_000), to: w.to }, related, 30);
  return [
    ...events.map((e) => ({ at: iso(e.at), type: e.type as string, message: e.message as string, actor: e.actor as string | null, link: e.link as string | null })),
    ...changes.map((c) => ({ at: c.at, type: `change_${c.type}`, message: c.message, actor: null, link: `/infrastructure/${c.entity_id}` })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}

const TRANSITIONS: Record<IncidentState, IncidentState[]> = { open: ['acknowledged', 'resolved'], acknowledged: ['resolved'], mitigated: ['resolved', 'acknowledged'], resolved: [] };

export async function setIncidentState(tx: TenantTx, access: Access, id: string, to: IncidentState, note: string | null, now = new Date()) {
  const i = await getIncident(tx, id, access.projects('incidents:write'));
  const [scope] = await tx.query('SELECT project_id FROM entities WHERE id = $1', [i.primary_entity.id]);
  access.require('incidents:write', scope?.project_id ?? null);
  if (!TRANSITIONS[i.state].includes(to)) throw new AppError(409, 'invalid_transition', `An incident cannot go from ${i.state} to ${to}`);
  await tx.query(`UPDATE incidents SET state = $3, updated_at = $4, resolved_at = CASE WHEN $3 = 'resolved' THEN $4::timestamptz END WHERE tenant_id = $1 AND id = $2`, [tx.tenantId, id, to, iso(now)]);
  await event(tx, id, now, 'state', `${to === 'resolved' ? 'Resolved' : 'Acknowledged'}${note ? `: ${note}` : ''}`, access.principal.name);
  if (to === 'resolved') await queueNotifications(tx, id, 'incident.resolved', now);
  await audit(tx, { actor: access.principal.subject, action: `incident.${to}`, target: id, outcome: 'success', detail: { from: i.state, note }, at: now });
  return getIncident(tx, id, access.projects('incidents:read'));
}
export { event as addIncidentEvent };
