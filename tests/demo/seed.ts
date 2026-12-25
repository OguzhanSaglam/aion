import { KubernetesAdapter } from '@toagis/adapter-kubernetes';
import { LinuxAdapter } from '@toagis/adapter-linux';
import { decodeLogs, decodeTraces } from '@toagis/adapter-opentelemetry';
import { DcgmGpuAdapter, PrometheusClient } from '@toagis/adapter-prometheus';
import {
  type Access, addMember, type Db, decideAction, ingestLogs, ingestTraces, investigate, issueToken, listIncidents, loadAccess, migrate, requestAction, resolveIngestToken, type Runtime, setIncidentState, setupTenant, type TenantRuntime, tick, type TickState,
} from '@toagis/core';
import { CLUSTER, type Emission, MIN, startUpstreams, toOtlpLogs, toOtlpTraces, traffic, type Upstreams, World } from '@toagis/simulator';

export const DEMO_TENANT = 'northwind-demo';
export const OTHER_TENANT = 'contoso-demo';
export const DEMO_USERS = [
  { subject: 'dev|olivia', name: 'Olivia (operator)', role: 'operator', project: null }, { subject: 'dev|arda', name: 'Arda (approver)', role: 'approver', project: null },
  { subject: 'dev|admin', name: 'Admin', role: 'admin', project: null }, { subject: 'dev|vera', name: 'Vera (viewer)', role: 'viewer', project: null },
  { subject: 'dev|sam', name: 'Sam (support project only)', role: 'developer', project: 'support' }, { subject: 'dev|audrey', name: 'Audrey (auditor)', role: 'auditor', project: null },
] as const;

export interface Demo { world: World; upstreams: Upstreams; tokens: Record<string, string>; scopes: Record<string, NonNullable<Awaited<ReturnType<typeof resolveIngestToken>>>>; runtime: TenantRuntime; state: TickState }

export function simulatedRuntime(url: string): TenantRuntime {
  const metrics = new PrometheusClient({ url, simulated: true, source: 'prometheus (simulated)' });
  return { metrics, narrator: null, adapters: [
    { id: `kubernetes:${CLUSTER}`, simulated: true, adapter: new KubernetesAdapter({ cluster: CLUSTER, apiServer: url }) },
    { id: 'linux', simulated: true, adapter: new LinuxAdapter(metrics, { cluster: CLUSTER }) },
    { id: 'nvidia-dcgm', simulated: true, adapter: new DcgmGpuAdapter(metrics, { cluster: CLUSTER }) },
  ] };
}

const encode = (v: unknown) => Buffer.from(JSON.stringify(v));
export async function deliver(db: Db, scope: Demo['scopes'][string], e: Emission, now: Date): Promise<void> {
  await ingestTraces(db, scope, decodeTraces(encode(toOtlpTraces(e)), 'application/json'), now);
  if (e.logs.length) await ingestLogs(db, scope, decodeLogs(encode(toOtlpLogs(e)), 'application/json'), now);
}
/** One batch per project and step, like a collector would send. */
const merge = (list: Emission[]) => [...Map.groupBy(list, (e) => `${e.project}|${JSON.stringify(e.resource)}`).values()].map((g) => ({ ...g[0]!, spans: g.flatMap((e) => e.spans), logs: g.flatMap((e) => e.logs) }));

export async function setupDemo(db: Db, runtime: Runtime, t0 = Date.now()): Promise<Demo> {
  await migrate(db);
  await setupTenant(db, { id: DEMO_TENANT, name: 'Northwind (demo)', pricing: { 'self-hosted/qwen-prod': { input_per_million: 0.2, output_per_million: 0.6, currency: 'USD' }, 'self-hosted/embed-prod': { input_per_million: 0.02, output_per_million: 0, currency: 'USD' } },
    projects: [{ id: 'research', name: 'Research', environments: [{ id: 'research-prod', name: 'production' }] }, { id: 'support', name: 'Support', environments: [{ id: 'support-prod', name: 'production' }] }] });
  await setupTenant(db, { id: OTHER_TENANT, name: 'Contoso (demo)', projects: [{ id: 'billing', name: 'Billing', environments: [{ id: 'billing-prod', name: 'production' }] }] });
  for (const u of DEMO_USERS) await addMember(db, DEMO_TENANT, u, u.role, u.project);
  await addMember(db, OTHER_TENANT, { subject: 'dev|admin', name: 'Admin' }, 'admin');
  const tokens = {
    research: await issueToken(db, { tenantId: DEMO_TENANT, projectId: 'research', environmentId: 'research-prod' }, 'research collector'), support: await issueToken(db, { tenantId: DEMO_TENANT, projectId: 'support', environmentId: 'support-prod' }, 'support collector'),
    billing: await issueToken(db, { tenantId: OTHER_TENANT, projectId: 'billing', environmentId: 'billing-prod' }, 'billing collector'),
  };
  const scopes: Demo['scopes'] = {};
  for (const [k, t] of Object.entries(tokens)) scopes[k] = (await resolveIngestToken(db, t))!;
  const world = new World(t0);
  const upstreams = await startUpstreams(world);
  const rt = simulatedRuntime(upstreams.url);
  runtime.set(DEMO_TENANT, rt);
  return { world, upstreams, tokens, scopes, runtime: rt, state: { lastSync: new Map() } };
}

const as = async (db: Db, subject: string): Promise<Access> => {
  const [u] = await db.system((tx) => tx.query('SELECT id, name FROM users WHERE subject = $1', [subject]));
  return loadAccess(db, { userId: u!.id, subject, name: u!.name }, DEMO_TENANT);
};

/** Replays three hours of the simulated world through the same ingestion, sync and alerting code as production. */
export async function replay(db: Db, d: Demo, o: { from?: number; to?: number; stepMs?: number; people?: boolean; onProgress?: (done: number) => void } = {}): Promise<void> {
  const from = o.from ?? d.world.start;
  const to = o.to ?? d.world.t0;
  // Quiet hours are replayed in coarser steps to start faster.
  const stepAt = (t: number) => o.stepMs ?? (t < d.world.outage.from - 5 * MIN || (t > d.world.outage.to + 20 * MIN && t < d.world.rollout - 5 * MIN) ? 2 * MIN : MIN);
  const queue = traffic(d.world, from, to);
  let i = 0;
  const did = new Set<string>();
  for (let t = from; t <= to; t += stepAt(t)) {
    d.upstreams.setClock(() => t);
    const batch: Emission[] = [];
    while (i < queue.length && queue[i]!.at <= t) batch.push(queue[i++]!);
    for (const e of merge(batch)) await deliver(db, d.scopes[e.project]!, e, new Date(t));
    await tick(db, DEMO_TENANT, d.runtime, d.state, new Date(t));
    if (o.people) await people(db, d, t, did);
    o.onProgress?.((t - from) / (to - from));
  }
  d.upstreams.setClock(() => Date.now());
}

/** What the demo's operators did during those hours. */
async function people(db: Db, d: Demo, t: number, did: Set<string>): Promise<void> {
  const once = async (key: string, at: number, fn: (now: Date) => Promise<unknown>) => { if (t >= at && !did.has(key)) { did.add(key); await fn(new Date(t)); } };
  const incidents = () => db.tenant(DEMO_TENANT, (tx) => listIncidents(tx, null, { limit: 10 }));
  const find = async (kind: string) => (await incidents()).find((i) => (kind === 'node' ? i.primary_entity.kind === 'node' : i.primary_entity.kind !== 'node'));
  const operator = await as(db, 'dev|olivia');
  const approver = await as(db, 'dev|arda');
  const { outage, t0 } = d.world;
  await once('ack-node', outage.from + 3 * MIN, async (now) => { const i = await find('node'); if (i) await db.tenant(DEMO_TENANT, (tx) => setIncidentState(tx, operator, i.id, 'acknowledged', 'Checking the host', now)); });
  await once('inv-node', outage.from + 9 * MIN, async (now) => { const i = await find('node'); if (i) await investigate(db, operator, { type: 'incident', id: i.id, backend: d.runtime.metrics, now }); });
  await once('inv-sat', t0 - 14 * MIN, async (now) => { const i = await find('gpu'); if (i) await investigate(db, operator, { type: 'incident', id: i.id, backend: d.runtime.metrics, now }); });
  await once('actions', t0 - 12 * MIN, async (now) => {
    const i = await find('gpu');
    const [server] = await db.tenant(DEMO_TENANT, (tx) => tx.query(`SELECT id FROM entities WHERE tenant_id = $1 AND kind = 'inference_server' AND name = 'qwen-prod'`, [DEMO_TENANT]));
    const [node] = await db.tenant(DEMO_TENANT, (tx) => tx.query(`SELECT id FROM entities WHERE tenant_id = $1 AND kind = 'node' AND name = 'gpu-node-02'`, [DEMO_TENANT]));
    if (!i || !server || !node) return;
    const ask = (action_id: string, target: string, params: Record<string, unknown>, key: string) => db.tenant(DEMO_TENANT, (tx) => requestAction(tx, operator, { action_id, target_entity_id: target, params, idempotency_key: key, incident_id: i.id }, now));
    const restart = await ask('kubernetes.workload.restart', server.id, { reason: 'See if a restart clears the queue' }, 'demo-restart-0001');
    await db.tenant(DEMO_TENANT, (tx) => decideAction(tx, approver, restart.id, 'reject', 'One replica only. A restart would drop every request in flight.', new Date(t + 120_000)));
    await ask('kubernetes.node.cordon', node.id, { reason: 'Stop new pods landing here' }, 'demo-cordon-0001');
  });
  await once('scale', t0 - 6 * MIN, async (now) => {
    const i = await find('gpu');
    const [server] = await db.tenant(DEMO_TENANT, (tx) => tx.query(`SELECT id FROM entities WHERE tenant_id = $1 AND kind = 'inference_server' AND name = 'qwen-prod'`, [DEMO_TENANT]));
    if (i && server) await db.tenant(DEMO_TENANT, (tx) => requestAction(tx, operator, { action_id: 'kubernetes.workload.scale', target_entity_id: server.id, params: { replicas: 2, reason: 'Queue has been above 15 for 20 minutes' }, idempotency_key: 'demo-scale-0001', incident_id: i.id }, now));
  });
}
