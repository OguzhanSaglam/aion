import { type EvidenceItem, findAction, type InvestigationResult, type MetricSeries, type MetricsBackend, type ProposedAction } from '@toagis/contracts';
import type { Db, Row, TenantTx } from '../db.ts';
import { iso, newId, notFound, quantile, type Window } from '../util.ts';
import { addIncidentEvent, getIncident, incidentAlerts, incidentWindow } from './alerting.ts';
import { audit } from './audit.ts';
import { type GraphNode, graphQuery } from './correlation.ts';
import type { Access } from './identity.ts';
import { getEntities, listChanges, type ProjectScope } from './inventory.ts';
import { formatValue, metricDefinition, pooled, runMetric, selectorFor } from './metrics.ts';
import { decide, listPolicies } from './policy.ts';
import { getRunRow } from './runs.ts';

/** Text written by an optional language model. It can reword and reorder; see narrator.ts for what is enforced. */
export interface Narrator {
  readonly name: string;
  narrate(input: { draft: InvestigationResult; evidence: EvidenceItem[] }): Promise<InvestigationResult>;
}

interface Signal { rising: boolean; peak: number; baseline: number | null; at: number; evidence: string; entity: GraphNode; key: string }

const median = (v: number[]) => quantile(v, 0.5);
const inWindow = (s: MetricSeries, from: number, to: number) => s.points.filter((p) => p.v !== null && p.t >= from && p.t <= to) as { t: number; v: number }[];
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What counts as abnormal. Fixed floors keep a change from 0 to 1 from looking like an outage. */
const WATCH: Record<string, { keys: string[] }> = {
  gpu_device: { keys: ['gpu_utilization', 'gpu_memory', 'gpu_temperature'] },
  inference_server: { keys: ['queue_depth', 'kv_cache', 'ttft_p95'] },
  node: { keys: ['cpu', 'memory'] },
};
const ABNORMAL: Record<string, (peak: number, base: number | null) => boolean> = {
  gpu_utilization: (p) => p >= 95, gpu_memory: (p) => p >= 95, gpu_temperature: (p) => p >= 88, kv_cache: (p) => p >= 95,
  queue_depth: (p, b) => p >= 5 && p >= 3 * (b ?? 0), ttft_p95: (p, b) => b !== null && p >= 2 * b && p >= 0.5, cpu: (p) => p >= 90, memory: (p) => p >= 92,
};

interface Subject { type: 'incident' | 'run'; id: string; start: string[]; window: Window; title: string; alerts: Awaited<ReturnType<typeof incidentAlerts>>; run: Row | null }

async function loadSubject(tx: TenantTx, type: 'incident' | 'run', id: string, projects: ProjectScope, now: Date): Promise<Subject> {
  if (type === 'run') {
    const run = await getRunRow(tx, id, projects);
    return { type, id, run, alerts: [], start: [run.entity_id], title: `Run ${id} of ${run.agent_name}`, window: { from: run.started_at, to: new Date(Math.max(+(run.ended_at ?? run.last_signal_at), +run.started_at + 1000)) } };
  }
  const i = await getIncident(tx, id, projects);
  const alerts = await incidentAlerts(tx, id, projects);
  const w = incidentWindow(i, now);
  return { type, id, run: null, alerts, start: [...new Set([i.primary_entity.id, ...alerts.flatMap((a) => (a.evidence.anchors as string[] | undefined) ?? [a.entity.id])])].slice(0, 12), title: i.title, window: { from: w.from, to: new Date(Math.max(+w.to, +w.from + 1000)) } };
}

/**
 * Read-only and rule-based. Every step below collects evidence first and only then states something
 * about it. Text from telemetry is quoted as data; nothing in it can change what this function does.
 */
export async function investigate(db: Db, access: Access, o: { type: 'incident' | 'run'; id: string; backend: MetricsBackend | null; narrator?: Narrator | null; now?: Date }) {
  access.require('investigations:run');
  const t0 = performance.now();
  const now = o.now ?? new Date();
  const projects = access.projects('telemetry:read');
  const evidence: EvidenceItem[] = [];
  const add = (e: Omit<EvidenceItem, 'id'>) => { const id = `E${evidence.length + 1}`; evidence.push({ id, ...e }); return id; };
  const limitations: string[] = [];

  const ctx = await db.tenant(access.tenantId, async (tx) => {
    const subject = await loadSubject(tx, o.type, o.id, projects, now);
    const w = subject.window;
    const nodes = new Map<string, GraphNode & { direction: 'dependencies' | 'dependents' | 'start' }>();
    const edges = new Map<string, Awaited<ReturnType<typeof graphQuery>>['edges'][number]>();
    /** For each run, how it reached a starting resource: by running on it or by calling something on it. */
    const reach = new Map<string, Map<string, 'ran' | 'called'>>();
    let truncated = false;
    const visit = async (id: string, direction: 'dependencies' | 'dependents') => {
      const g = await graphQuery(tx, id, w, direction, projects, { maxDepth: 7, maxEntities: 1000 });
      truncated ||= g.truncated;
      for (const n of g.nodes) {
        if (!nodes.has(n.id)) nodes.set(n.id, { ...n, direction });
        if (direction === 'dependents' && n.kind === 'agent_run') reach.set(id, (reach.get(id) ?? new Map()).set(n.id, n.via.includes('CALLS') ? 'called' : 'ran'));
      }
      for (const e of g.edges) edges.set(e.id, e);
    };
    const starts = await getEntities(tx, subject.start, projects);
    for (const e of starts.values()) nodes.set(e.id, { ...e, depth: 0, confidence: 1, candidate: false, overlap_from: iso(w.from), overlap_to: iso(w.to), path: [], via: [], direction: 'start' });
    for (const id of subject.start) { await visit(id, 'dependencies'); if (subject.type === 'incident') await visit(id, 'dependents'); }
    const infra = [...nodes.values()].filter((n) => n.kind !== 'agent_run' && n.kind !== 'agent');
    const changes = await listChanges(tx, { from: new Date(+w.from - 45 * 60_000), to: w.to }, infra.map((n) => n.id), 20);
    const runEntities = [...nodes.values()].filter((n) => n.kind === 'agent_run').map((n) => n.id);
    const runs = runEntities.length ? await tx.query(
      `SELECT id, agent_id, agent_name, status, error_type, started_at, ended_at, entity_id, trace_id, project_id FROM agent_runs WHERE tenant_id = $1 AND entity_id = ANY($2) ORDER BY started_at`, [tx.tenantId, runEntities]) : [];
    // Model and tool calls inside the window, and the same agents and targets in the hour before it.
    const calls = await tx.query(
      `SELECT s.category, coalesce(s.normalized->>'endpoint', s.normalized->>'toolName') AS target, s.trace_id, s.span_id, s.run_id, s.started_at, s.ended_at, s.status, s.normalized->>'errorType' AS error_type,
         (s.normalized->>'queueWaitMs')::float8 AS queue_ms, s.started_at < $3 AS before
       FROM spans s WHERE s.tenant_id = $1 AND s.category IN ('model','tool','mcp') AND s.started_at BETWEEN $2 AND $4 AND ($5::text[] IS NULL OR s.project_id = ANY($5))
         AND coalesce(s.normalized->>'endpoint', s.normalized->>'toolName') = ANY($6) ORDER BY s.started_at LIMIT 20000`,
      [tx.tenantId, iso(+w.from - 3_600_000), iso(w.from), iso(w.to), projects, [...nodes.values()].filter((n) => ['model_endpoint', 'mcp_server', 'tool'].includes(n.kind)).map((n) => String(n.external_ids.address ?? n.external_ids.tool_name))]);
    const logs = runs.length ? await tx.query(
      `SELECT l.at, l.severity, l.body, s.run_id FROM run_logs l JOIN spans s ON s.tenant_id = l.tenant_id AND s.trace_id = l.trace_id AND s.span_id = l.span_id
       WHERE l.tenant_id = $1 AND l.severity_number >= 17 AND l.at BETWEEN $2 AND $3 AND s.run_id = ANY($4) ORDER BY l.at LIMIT 3`, [tx.tenantId, iso(w.from), iso(w.to), runs.map((r) => r.id)]) : [];
    const watched = [...nodes.values()].filter((n) => WATCH[n.kind]).slice(0, 14);
    const baselineFrom = new Date(+w.from - 45 * 60_000);
    const selectors = new Map<string, Awaited<ReturnType<typeof selectorFor>>>();
    for (const n of watched) selectors.set(n.id, await selectorFor(tx, n, { from: baselineFrom, to: w.to }));
    return { subject, nodes, reach, edges: [...edges.values()], truncated, changes, runs, calls, logs, watched, baselineFrom, selectors, policies: await listPolicies(tx) };
  });
  const { subject, nodes, changes, calls } = ctx;
  // Failed runs that raised an agent alert start the search. They count as affected only if they also depended on
  // the infrastructure in question; otherwise they stay what they are, the content of that alert.
  const dependent = new Set([...ctx.reach.values()].flatMap((m) => [...m.keys()]));
  const runs = subject.type === 'run' || !subject.alerts.some((a) => a.entity.kind !== 'agent') ? ctx.runs : ctx.runs.filter((r) => dependent.has(r.entity_id));
  const w = subject.window;
  if (ctx.truncated) limitations.push('The dependency graph was larger than the query limit, so some affected resources may be missing.');

  // 1. Alerts
  const alertRef = new Map<string, string>();
  for (const a of subject.alerts) {
    alertRef.set(a.id, add({ type: 'alert', statement: a.summary, timestamp: a.started_at, source: `rule:${a.rule_id}`, measurement: 'derived', link: `/incidents/${subject.id}`, ...(a.evidence.query ? { query: a.evidence.query as string } : {}), ...(a.evidence.simulated ? { simulated: true } : {}) }));
  }

  // 2. Metrics, compared with the 45 minutes before the window
  const signals: Signal[] = [];
  const gaps = new Set<string>();
  const series = await pooled(ctx.watched.flatMap((n) => WATCH[n.kind]!.keys.map((key) => ({ n, key }))), 8, async ({ n, key }) => ({
    n, key, s: await runMetric(o.backend, metricDefinition(n.kind, key)!, n.id, ctx.selectors.get(n.id)!, { from: ctx.baselineFrom, to: w.to }),
  }));
  for (const { n, key, s } of series) {
    const during = inWindow(s, +w.from - 60_000, +w.to);
    if (!during.length) { gaps.add(`${s.title} for ${n.name}`); continue; }
    const base = median(inWindow(s, +ctx.baselineFrom, +w.from - 120_000).map((p) => p.v));
    const top = during.reduce((a, b) => (b.v > a.v ? b : a));
    const rising = ABNORMAL[key]!(top.v, base);
    const first = rising ? during.find((p) => ABNORMAL[key]!(p.v, base)) ?? top : top;
    signals.push({ rising, peak: top.v, baseline: base, at: first.t, entity: n, key, evidence: add({
      type: 'metric', timestamp: iso(first.t), source: s.source, query: s.query, measurement: s.measurement, link: `/infrastructure/${n.id}`, ...(s.simulated ? { simulated: true } : {}),
      statement: base === null ? `${s.title} on ${n.name} peaked at ${formatValue(top.v, s.unit)}. No earlier samples to compare with.` : `${s.title} on ${n.name} peaked at ${formatValue(top.v, s.unit)}, against a median of ${formatValue(base, s.unit)} before.`,
    }) });
  }

  // 3. Changes
  const changeRefs = changes.map((c) => ({ c, ref: add({ type: 'change', statement: c.message, timestamp: c.at, source: c.source, measurement: 'measured', link: `/infrastructure/${c.entity_id}` }) }));

  // 4. Calls: latency, queue wait and errors per target
  interface CallShift { target: string; category: string; now: number; before: number | null; queueShare: number | null; errors: number; count: number; errorType: string | null; evidence: string; slow: boolean }
  const shifts: CallShift[] = [];
  for (const [target, list] of Map.groupBy(calls, (c) => c.target as string)) {
    const during = list.filter((c) => !c.before && (subject.type === 'incident' || c.run_id === subject.id));
    if (!during.length) continue;
    const ms = (c: Row) => +c.ended_at - +c.started_at;
    const cur = median(during.map(ms))!;
    const prior = list.filter((c) => c.before);
    const base = prior.length >= 3 ? median(prior.map(ms)) : null;
    const queued = during.filter((c) => c.queue_ms !== null);
    const share = queued.length ? queued.reduce((a, c) => a + c.queue_ms, 0) / queued.reduce((a, c) => a + ms(c), 0) : null;
    const failed = during.filter((c) => c.status === 'error');
    const slowest = during.reduce((a, b) => (ms(b) > ms(a) ? b : a));
    const slow = base !== null && cur >= 1.5 * base && cur - base > 200;
    const parts = [`Median call time to ${target} was ${secs(cur)} over ${plural(during.length, 'call')}`, base === null ? 'no earlier calls to compare with' : `against ${secs(base)} in the hour before`];
    if (share !== null && share >= 0.1) parts.push(`${Math.round(share * 100)}% of that time was reported as queue wait`);
    if (failed.length) parts.push(`${plural(failed.length, 'call')} failed`);
    shifts.push({ target, category: during[0]!.category, now: cur, before: base, queueShare: share, errors: failed.length, count: during.length, errorType: failed[0]?.error_type ?? null, slow,
      evidence: add({ type: 'span', statement: `${parts.join('; ')}.`, timestamp: iso(slowest.started_at), source: `trace:${slowest.trace_id}/${slowest.span_id}`, measurement: 'derived', link: `/runs/${encodeURIComponent(slowest.run_id)}?span=${slowest.span_id}` }) });
  }

  // 5. Runs that depended on the affected resources while the problem lasted
  const failedRuns = runs.filter((r) => r.status === 'failed');
  const silent = runs.filter((r) => !r.ended_at && +now - +r.started_at > 300_000).length;
  let runsRef: string | null = null;
  if (subject.type === 'incident' && runs.length) {
    const types = Map.groupBy(failedRuns, (r) => (r.error_type as string | null) ?? 'no error type');
    runsRef = add({ type: 'run', timestamp: iso((failedRuns[0] ?? runs[0]!).started_at), source: 'toagis:agent_runs', measurement: 'derived', link: `/incidents/${subject.id}`,
      statement: `${plural(runs.length, 'run')} of ${plural(new Set(runs.map((r) => r.agent_id)).size, 'agent')} depended on the affected resources; ${silent ? `${silent} never reported an end and ` : ''}${failedRuns.length} failed${failedRuns.length ? ` (${[...types].map(([t, l]) => `${t}: ${l.length}`).join(', ')})` : ''}.` });
  } else if (subject.run) {
    const r = subject.run;
    runsRef = add({ type: 'run', timestamp: iso(r.started_at), source: `trace:${r.trace_id}`, measurement: 'measured', link: `/runs/${encodeURIComponent(r.id)}`,
      statement: `The run ${r.ended_at ? `took ${secs(+r.ended_at - +r.started_at)} and ended as ${r.status}` : 'has no reported end'}${r.error_type ? ` with ${r.error_type}` : ''}.` });
  }
  const logRefs = ctx.logs.map((l) => add({ type: 'log', timestamp: iso(l.at), source: `log:${l.run_id}`, measurement: 'measured', link: `/runs/${encodeURIComponent(l.run_id)}`, statement: `Log text, quoted as data: "${String(l.body).replace(/\s+/g, ' ').slice(0, 160)}"` }));

  // 6. The path that ties the infrastructure to the runs
  const name = (id: string) => nodes.get(id)?.name ?? id;
  const follow = (ids: Iterable<string>, type: string) => ctx.edges.filter((e) => e.relationship_type === type && new Set(ids).has(e.from_entity_id));
  // Only the resources in question: the abnormal model server with its pods and GPUs, and any alerting node.
  const hot = new Set(signals.filter((s) => s.rising && s.entity.kind === 'inference_server').map((s) => s.entity.id));
  const hotPods = follow(follow(hot, 'DEPLOYED_AS').map((e) => e.to_entity_id), 'DEPLOYED_AS').map((e) => e.to_entity_id);
  const hotGpus = new Set(follow(hotPods, 'USES_DEVICE').map((e) => e.to_entity_id));
  const downNodes = new Set([...subject.alerts.filter((a) => a.entity.kind === 'node').map((a) => a.entity.id), ...changes.filter((c) => c.type === 'node_condition').map((c) => c.entity_id)]);
  const pathEdges = ctx.edges.filter((e) => (e.relationship_type === 'SERVED_BY' && hot.has(e.to_entity_id)) || (e.relationship_type === 'USES_DEVICE' && hotGpus.has(e.to_entity_id) && hotPods.includes(e.from_entity_id))
    || (e.relationship_type === 'SCHEDULED_ON' && downNodes.has(e.to_entity_id))).slice(0, 8);
  const edgeRef = new Map(pathEdges.map((e) => [e.id, add({ type: 'edge', timestamp: e.valid_from, source: e.source, measurement: e.resolution_method === 'heuristic' ? 'estimated' : 'derived', link: `/infrastructure/${e.to_entity_id}`,
    statement: `${name(e.from_entity_id)} ${e.relationship_type.toLowerCase().replace(/_/g, ' ')} ${name(e.to_entity_id)} (${e.resolution_method}, confidence ${e.confidence.toFixed(2)}).` })]));

  // Hypotheses. Each names what supports it, what speaks against it and what is not known.
  const up = (key: string) => signals.filter((s) => s.key === key && s.rising);
  const flat = (keys: string[]) => signals.filter((s) => keys.includes(s.key) && !s.rising);
  type Hypothesis = InvestigationResult['hypotheses'][number] & { score: number; action?: { id: string; target: string; why: string } };
  const hyps: Hypothesis[] = [];
  const slowModels = shifts.filter((s) => s.category === 'model' && s.slow);
  const queue = up('queue_depth');
  const gpus = up('gpu_utilization').filter((s) => !hotGpus.size || hotGpus.has(s.entity.id));
  const cache = up('kv_cache');

  const nodeDown = changeRefs.filter(({ c }) => c.type === 'node_condition' && c.message.includes('is not Ready') && Date.parse(c.at) >= +w.from - 600_000);
  const nodeAlerts = subject.alerts.filter((a) => a.rule_id === 'node-not-ready');
  if (nodeDown.length || nodeAlerts.length) {
    const entity = nodeAlerts[0]?.entity ?? { id: nodeDown[0]!.c.entity_id, name: nodeDown[0]!.c.entity_name };
    const placed = pathEdges.filter((e) => e.relationship_type === 'SCHEDULED_ON' && e.to_entity_id === entity.id).map((e) => edgeRef.get(e.id)!);
    const reached = ctx.reach.get(entity.id) ?? new Map<string, 'ran' | 'called'>();
    const hit = runs.filter((r) => reached.has(r.entity_id) && (r.status === 'failed' || r.status === 'unknown' || !r.ended_at));
    const ran = hit.filter((r) => reached.get(r.entity_id) === 'ran').length;
    const called = hit.length - ran;
    const lost = hit.length > 0;
    const effects = [...(ran ? [`cut off ${plural(ran, 'run')} executing on it`] : []), ...(called ? [`broke ${plural(called, 'run')} elsewhere that called a service hosted on it`] : [])];
    const support = [...nodeDown.map((x) => x.ref), ...nodeAlerts.map((a) => alertRef.get(a.id)!), ...placed, ...(lost && runsRef ? [runsRef] : [])];
    hyps.push({ rank: 0, score: 10 + support.length, confidence: lost && placed.length ? 'high' : 'medium', supporting_evidence: support,
      statement: `The loss of node ${entity.name} probably ${effects.length ? effects.join(' and ') : 'had no recorded effect on agent runs'}.`,
      counter_evidence: lost ? [] : runsRef ? [runsRef] : [],
      unknowns: ['Why the node stopped being ready. Kubelet and kernel logs are not collected.', ...(lost ? ['Whether each of these runs was lost to the node or to its own error.'] : ['No run is recorded as failed, so the effect on agents is unproven.'])],
      action: { id: 'kubernetes.node.cordon', target: entity.id, why: 'Keeps new pods off the node while its cause is checked.' } });
  }

  if (queue.length || (gpus.length && slowModels.length)) {
    const waited = slowModels.find((s) => (s.queueShare ?? 0) >= 0.3);
    const lead = queue[0] ?? gpus[0]!;
    const server = queue[0]?.entity ?? [...nodes.values()].find((n) => n.kind === 'inference_server');
    const kinds = [queue.length, gpus.length + cache.length, slowModels.length, waited ? 1 : 0].filter(Boolean).length;
    const support = [...queue, ...gpus, ...cache].map((s) => s.evidence).concat(slowModels.map((s) => s.evidence), pathEdges.filter((e) => e.relationship_type !== 'SCHEDULED_ON').map((e) => edgeRef.get(e.id)!));
    const calm = flat(['cpu', 'memory']).filter((s) => s.entity.kind === 'node');
    hyps.push({ rank: 0, score: 5 + kinds, confidence: kinds >= 3 ? 'high' : kinds === 2 ? 'medium' : 'low', supporting_evidence: [...new Set(support)],
      statement: `${server ? `${server.name} probably received` : 'The model server probably received'} more work than it could process, so requests ${waited ? 'waited in its queue' : 'queued'} and the agents calling it slowed down.`,
      // Resource pressure elsewhere would compete with this explanation. When there is none, that is stated as a fact, not as support.
      counter_evidence: [...(slowModels.length ? [] : shifts.filter((s) => s.category === 'model').map((s) => s.evidence)), ...calm.filter((s) => s.entity.id === lead.entity.id).map((s) => s.evidence)],
      unknowns: ['Which GPU served which request. The exporter reports use per device, not per request.', ...(waited ? [] : ['How long requests waited. The callers did not report queue wait.']), 'Whether demand rose or serving capacity fell. Compare request rate with throughput.'],
      ...(server ? { action: { id: 'kubernetes.workload.scale', target: server.id, why: 'More replicas shorten the queue if a free GPU is available.' } } : {}) });
  }

  const deploys = changeRefs.filter(({ c }) => c.type === 'deployment' && Date.parse(c.at) <= +w.from + 300_000);
  for (const { c, ref } of deploys.slice(0, 2)) {
    const minutes = Math.max(0, Math.round((+w.from - Date.parse(c.at)) / 60_000));
    const onPath = queue.some((s) => s.entity.name === c.entity_name);
    hyps.push({ rank: 0, score: onPath ? 6 : 3, confidence: onPath && minutes <= 15 ? 'medium' : 'low', supporting_evidence: [ref, ...(onPath ? queue.map((s) => s.evidence) : [])],
      statement: `The rollout of ${c.entity_name}, ${minutes} minutes before the first symptom, may have reduced its capacity or changed its behavior.`,
      counter_evidence: [], unknowns: ['Timing alone does not show cause. Compare the two revisions or their configuration.'] });
  }

  const slowTools = shifts.filter((s) => s.category !== 'model' && (s.slow || s.errors / s.count >= 0.3));
  for (const s of slowTools.slice(0, 2)) {
    hyps.push({ rank: 0, score: 4, confidence: s.slow && s.errors ? 'medium' : 'low', supporting_evidence: [s.evidence], counter_evidence: queue.length ? queue.map((q) => q.evidence) : [],
      statement: `Calls to ${s.target} ${s.slow ? 'took longer than usual' : 'failed often'} and may have contributed.`, unknowns: [`What ${s.target} was waiting for. It has no serving metrics here.`] });
  }
  if (!hyps.length && failedRuns.length && runsRef) {
    hyps.push({ rank: 0, score: 1, confidence: 'low', supporting_evidence: [runsRef, ...logRefs], counter_evidence: signals.filter((s) => !s.rising).slice(0, 3).map((s) => s.evidence),
      statement: 'The failures may come from the agent or its input, since no infrastructure signal changed with them.', unknowns: ['The agent\'s own reasoning and payloads are not collected.'] });
  }
  hyps.sort((a, b) => b.score - a.score);

  // Checks and actions. Actions are proposals only: a person has to submit one, and policy decides then.
  const checks: InvestigationResult['recommended_checks'] = [];
  if (queue.length || gpus.length) checks.push({ check: 'Compare request rate and token throughput of the model server before and after the start.', reason: 'Separates rising demand from falling capacity.', risk: 'low' });
  if (deploys.length) checks.push({ check: `Diff the current and previous revision of ${deploys[0]!.c.entity_name}.`, reason: 'A rollout happened shortly before the first symptom.', risk: 'low' });
  if (nodeDown.length || nodeAlerts.length) checks.push({ check: 'Read the kubelet and kernel logs of the node from the time it stopped being ready.', reason: 'Toagis XV sees that contact was lost, not why.', risk: 'low' });
  for (const s of slowTools.slice(0, 1)) checks.push({ check: `Check the health and latency of ${s.target}.`, reason: 'Its calls were slow or failed.', risk: 'low' });
  if (!checks.length) checks.push({ check: 'Compare this window with a normal run of the same agent.', reason: 'No infrastructure signal stood out.', risk: 'low' });

  const actions: ProposedAction[] = [];
  for (const h of hyps) {
    if (!h.action || h.confidence === 'low') continue;
    const def = findAction(h.action.id)!;
    const target = nodes.get(h.action.target);
    if (!target) continue;
    actions.push({ action_id: def.id, action_version: def.version, target_entity_id: target.id, risk: def.risk, rationale: h.action.why, policy: decide(def, target.kind, ctx.policies as unknown as Parameters<typeof decide>[2]), executable: false });
  }

  if (gaps.size) limitations.push(`No samples for: ${[...gaps].slice(0, 6).join(', ')}${gaps.size > 6 ? ` and ${gaps.size - 6} more` : ''}.`);
  if (runs.some((r) => nodes.get(r.entity_id)?.candidate)) limitations.push('Some runs are linked through unresolved candidate placements and may not have been affected.');
  if (signals.some((s) => s.entity.kind === 'gpu_device')) limitations.push('GPU use is measured per device. It is not attributed to individual agents or runs.');
  if (evidence.some((e) => e.simulated)) limitations.push('Metrics in this investigation come from a simulated source.');
  limitations.push('Hypotheses are ranked by fixed rules over correlated signals. Correlation does not prove cause.');

  const facts = [
    ...(runsRef ? [runsRef] : []), ...subject.alerts.filter((a) => !signals.some((s) => s.rising && s.entity.id === a.entity.id && s.key === a.evidence.metric)).map((a) => alertRef.get(a.id)!), ...signals.filter((s) => s.rising).sort((a, b) => a.at - b.at).map((s) => s.evidence),
    ...shifts.filter((s) => s.slow || s.errors).map((s) => s.evidence), ...changeRefs.map((c) => c.ref), ...logRefs.slice(0, 1),
  ];
  const calmNodes = flat(['cpu', 'memory']).filter((s) => s.entity.kind === 'node').slice(0, 2).map((s) => s.evidence);
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const top = hyps[0];
  const draft: InvestigationResult = {
    summary: top ? `${top.statement} This is a hypothesis with ${top.confidence} confidence.${runsRef && subject.type === 'incident' ? ` ${byId.get(runsRef)!.statement}` : ''}` : `There is not enough evidence to explain "${subject.title}". ${runsRef ? byId.get(runsRef)!.statement : ''}`.trim(),
    observed_facts: [...new Set([...facts, ...calmNodes])].slice(0, 14).map((id) => { const e = byId.get(id)!; return { statement: e.statement, evidence_refs: [id], timestamp: e.timestamp }; }),
    hypotheses: hyps.slice(0, 4).map(({ score: _s, action: _a, ...h }, i) => ({ ...h, rank: i + 1 })),
    affected_entities: [...nodes.values()].filter((n) => n.direction !== 'dependencies' && n.kind !== 'agent').slice(0, 200).map((n) => ({ entity_id: n.id, relationship: n.direction === 'start' ? 'symptom observed here' : n.candidate ? 'possibly depended on it (candidate link)' : 'depended on it during the window' })),
    recommended_checks: checks, proposed_actions: actions, limitations,
  };

  let result = draft;
  let engine = 'rules-v1';
  if (o.narrator) {
    try { result = await o.narrator.narrate({ draft, evidence }); engine = `rules-v1+${o.narrator.name}`; }
    catch (e) { result = { ...draft, limitations: [...draft.limitations, `The configured language model was not used: ${(e as Error).message}`] }; }
  }
  const id = newId('inv');
  const record = { id, subject_type: subject.type, subject_id: subject.id, engine, window: { from: iso(w.from), to: iso(w.to) }, requested_by: access.principal.name, created_at: iso(now), duration_ms: Math.round(performance.now() - t0), result, evidence };
  await db.tenant(access.tenantId, async (tx) => {
    await tx.query(
      `INSERT INTO investigations (id, tenant_id, subject_type, subject_id, project_ids, engine, window_from, window_to, requested_by, created_at, duration_ms, result, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [id, tx.tenantId, subject.type, subject.id, projects ? JSON.stringify(projects) : null, engine, record.window.from, record.window.to, record.requested_by, record.created_at, record.duration_ms, JSON.stringify(result), JSON.stringify(evidence)]);
    if (subject.type === 'incident') await addIncidentEvent(tx, subject.id, now, 'investigation', `Investigation finished with ${plural(result.hypotheses.length, 'hypothesis', 'hypotheses')}`, access.principal.name, `/investigations/${id}`);
    await audit(tx, { actor: access.principal.subject, action: 'investigation.run', target: `${subject.type}:${subject.id}`, outcome: 'success', detail: { investigation: id, engine, evidence: evidence.length, external_model: Boolean(o.narrator) }, at: now });
  });
  return record;
}
export type Investigation = Awaited<ReturnType<typeof investigate>>;

const toRecord = (r: Row): Investigation => ({ id: r.id, subject_type: r.subject_type, subject_id: r.subject_id, engine: r.engine, window: { from: iso(r.window_from), to: iso(r.window_to) }, requested_by: r.requested_by, created_at: iso(r.created_at), duration_ms: r.duration_ms, result: r.result, evidence: r.evidence });
/** An investigation is readable only by someone whose scope covers what its author could see. */
const READABLE = `($2::text[] IS NULL OR (project_ids IS NOT NULL AND project_ids <@ to_jsonb($2::text[])))`;

export async function listInvestigations(tx: TenantTx, projects: ProjectScope, o: { type?: string; id?: string; limit: number }) {
  const rows = await tx.query(`SELECT * FROM investigations WHERE tenant_id = $1 AND ${READABLE} AND ($3::text IS NULL OR subject_type = $3) AND ($4::text IS NULL OR subject_id = $4) ORDER BY created_at DESC LIMIT $5`, [tx.tenantId, projects, o.type ?? null, o.id ?? null, o.limit]);
  return rows.map(toRecord);
}
export async function getInvestigation(tx: TenantTx, id: string, projects: ProjectScope): Promise<Investigation> {
  const [r] = await tx.query(`SELECT * FROM investigations WHERE tenant_id = $1 AND ${READABLE} AND id = $3`, [tx.tenantId, projects, id]);
  if (!r) throw notFound('Investigation');
  return toRecord(r);
}
