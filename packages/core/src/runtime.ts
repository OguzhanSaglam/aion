import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { KubernetesAdapter } from '@toagis/adapter-kubernetes';
import { LinuxAdapter } from '@toagis/adapter-linux';
import { DcgmGpuAdapter, PrometheusClient } from '@toagis/adapter-prometheus';
import type { InventoryAdapter, MetricsBackend } from '@toagis/contracts';
import type { Db } from './db.ts';
import { evaluateAlerts } from './modules/alerting.ts';
import type { Narrator } from './modules/investigation.ts';
import { applySnapshot, lockGraph, markStale } from './modules/inventory.ts';
import { type ConnectionConfig, loadConnections, type StoredConnection } from './modules/connections.ts';
import { createNarrator } from './modules/narrator.ts';
import { markQuietRuns, retryPlacement } from './modules/runs.ts';
import { deliverNotifications } from './modules/notifications.ts';
import type { SecretBox } from './secrets.ts';
import { AppError, iso } from './util.ts';

export interface AdapterInstance { id: string; adapter: InventoryAdapter; simulated: boolean }
export interface TenantRuntime { metrics: MetricsBackend | null; adapters: AdapterInstance[]; narrator: Narrator | null }

/** Optional file for operators who manage connections as code. It replaces the console settings for that organization. */
interface FileConfig {
  tenants?: Record<string, {
    prometheus?: { url: string; bearer_token_file?: string; org_id?: string };
    kubernetes?: { cluster: string; api_server: string; token_file?: string; ca_file?: string; cluster_domain?: string }[];
    linux?: { cluster?: string } | false;
    nvidia_gpu?: { cluster: string } | false;
    investigator?: { base_url: string; model: string; api_key_env?: string };
  }>;
}

/** Builds live clients from file settings and from connections saved in the console. File settings win. */
export class Runtime {
  readonly #fixed = new Map<string, TenantRuntime>();
  readonly #built = new Map<string, { version: string; at: number; runtime: TenantRuntime }>();
  readonly box: SecretBox | null;
  readonly publicUrl: string;
  constructor(o: { box?: SecretBox; publicUrl?: string } = {}) { this.box = o.box ?? null; this.publicUrl = o.publicUrl ?? 'http://localhost:8080'; }
  set(tenantId: string, r: TenantRuntime) { this.#fixed.set(tenantId, r); }
  isFileManaged(tenantId: string) { return this.#fixed.has(tenantId); }

  async for(db: Db, tenantId: string, maxAgeMs = 5000): Promise<TenantRuntime> {
    const fixed = this.#fixed.get(tenantId);
    if (fixed) return fixed;
    const cached = this.#built.get(tenantId);
    if (cached && Date.now() - cached.at < maxAgeMs) return cached.runtime;
    if (!this.box) return { metrics: null, adapters: [], narrator: null };
    const { version, list } = await loadConnections(db, tenantId, this.box);
    const runtime = cached?.version === version ? cached.runtime : build(list);
    this.#built.set(tenantId, { version, at: Date.now(), runtime });
    return runtime;
  }

  loadFile(path: string | undefined): this {
    if (!path) return this;
    const config = JSON.parse(readFileSync(path, 'utf8')) as FileConfig;
    for (const [tenant, c] of Object.entries(config.tenants ?? {})) {
      const read = (f: string | undefined) => (f ? async () => (await readFile(f, 'utf8')).trim() : undefined);
      const adapters: AdapterInstance[] = [];
      let metrics: MetricsBackend | null = null;
      if (c.prometheus) metrics = new PrometheusClient({ url: c.prometheus.url, ...(c.prometheus.org_id ? { orgId: c.prometheus.org_id } : {}), ...(c.prometheus.bearer_token_file ? { bearerToken: readFileSync(c.prometheus.bearer_token_file, 'utf8').trim() } : {}) });
      for (const k of c.kubernetes ?? []) adapters.push(kubernetes({ cluster: k.cluster, url: k.api_server, ...(k.cluster_domain ? { cluster_domain: k.cluster_domain } : {}), ...(k.ca_file ? { ca: readFileSync(k.ca_file, 'utf8') } : {}) }, read(k.token_file)));
      if (metrics && c.linux) adapters.push(linux(metrics, c.linux.cluster));
      if (metrics && c.nvidia_gpu) adapters.push(gpu(metrics, c.nvidia_gpu.cluster));
      const key = c.investigator?.api_key_env ? process.env[c.investigator.api_key_env] : undefined;
      this.set(tenant, { metrics, adapters, narrator: c.investigator ? createNarrator({ baseUrl: c.investigator.base_url, model: c.investigator.model, ...(key ? { apiKey: key } : {}) }) : null });
    }
    return this;
  }
}

const kubernetes = (c: ConnectionConfig, token: (() => Promise<string>) | undefined): AdapterInstance => ({ id: `kubernetes:${c.cluster}`, simulated: false, adapter: new KubernetesAdapter({ cluster: c.cluster!, apiServer: c.url, ...(c.cluster_domain ? { clusterDomain: c.cluster_domain } : {}), ...(c.ca ? { ca: c.ca } : {}), ...(token ? { token } : {}) }) });
const linux = (m: MetricsBackend, cluster: string | undefined): AdapterInstance => ({ id: 'linux', simulated: false, adapter: new LinuxAdapter(m, cluster ? { cluster } : {}) });
const gpu = (m: MetricsBackend, cluster: string): AdapterInstance => ({ id: 'nvidia-dcgm', simulated: false, adapter: new DcgmGpuAdapter(m, { cluster }) });

function build(list: StoredConnection[]): TenantRuntime {
  const p = list.find((c) => c.type === 'prometheus');
  const unusable = (problem: string): MetricsBackend => { const fail = async () => { throw new Error(problem); }; return { source: 'prometheus', simulated: false, queryRange: fail, queryInstant: fail }; };
  const metrics = p?.problem ? unusable(p.problem) : p ? new PrometheusClient({ url: p.config.url, ...(p.config.org_id ? { orgId: p.config.org_id } : {}), ...(p.token ? { bearerToken: p.token } : {}) }) : null;
  const adapters = list.filter((c) => c.type === 'kubernetes').map((c) => kubernetes(c.config, c.problem ? async () => { throw new Error(c.problem); } : c.token ? async () => c.token! : undefined));
  if (metrics && p!.config.linux) adapters.push(linux(metrics, p!.config.cluster));
  if (metrics && p!.config.nvidia_gpu) adapters.push(gpu(metrics, p!.config.cluster!));
  return { metrics, adapters, narrator: null };
}

/** Collects from one source. A failure is recorded and shown; it never stops the other sources. */
export async function syncAdapter(db: Db, tenantId: string, a: AdapterInstance, now: Date): Promise<boolean> {
  const t0 = performance.now();
  const save = (ok: boolean, error: string | null, r?: { entities: number; edges: number; unresolved: number }) => db.tenant(tenantId, (tx) => tx.query(
    `INSERT INTO adapter_status AS s (tenant_id, id, type, simulated, last_attempt_at, last_success_at, last_error, last_duration_ms, entities, edges, unresolved) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (tenant_id, id) DO UPDATE SET last_attempt_at = excluded.last_attempt_at, last_success_at = coalesce(excluded.last_success_at, s.last_success_at), last_error = excluded.last_error, last_duration_ms = excluded.last_duration_ms,
       entities = coalesce(excluded.entities, s.entities), edges = coalesce(excluded.edges, s.edges), unresolved = coalesce(excluded.unresolved, s.unresolved)`,
    [tenantId, a.id, a.adapter.manifest.type, a.simulated, iso(now), ok ? iso(now) : null, error, Math.round(performance.now() - t0), r?.entities ?? null, r?.edges ?? null, r?.unresolved ?? null]));
  try {
    const snap = await a.adapter.collect(now);
    const r = await db.tenant(tenantId, async (tx) => { await lockGraph(tx); return applySnapshot(tx, a.id, snap); });
    await save(true, null, r);
    return true;
  } catch (e) {
    await save(false, (e as Error).message.slice(0, 300));
    return false;
  }
}

export async function syncByIdNow(db: Db, tenantId: string, rt: TenantRuntime, id: string): Promise<boolean> {
  const a = rt.adapters.find((x) => x.id === id);
  if (!a) throw new AppError(404, 'not_found', 'Integration not found');
  return syncAdapter(db, tenantId, a, new Date());
}

export interface TickState { lastSync: Map<string, number> }

/** One worker cycle for one tenant. `now` is a parameter so the demo and tests can replay time. */
export async function tick(db: Db, tenantId: string, rt: TenantRuntime, state: TickState, now = new Date()): Promise<void> {
  const enabled = new Map((await db.tenant(tenantId, (tx) => tx.query('SELECT id, enabled FROM adapter_status WHERE tenant_id = $1', [tenantId]))).map((r) => [r.id, r.enabled]));
  let synced = false;
  for (const a of rt.adapters) {
    const key = `${tenantId}|${a.id}`;
    if (enabled.get(a.id) === false || +now - (state.lastSync.get(key) ?? 0) < a.adapter.intervalSeconds * 1000 - 500) continue;
    state.lastSync.set(key, +now);
    synced = (await syncAdapter(db, tenantId, a, now)) || synced;
  }
  await db.tenant(tenantId, async (tx) => {
    await lockGraph(tx);
    if (synced) await retryPlacement(tx, now);
    await markStale(tx, now);
    await markQuietRuns(tx, now);
    if (synced) await tx.query("INSERT INTO outbox (tenant_id, topic) VALUES ($1, 'inventory')", [tenantId]);
  });
  await evaluateAlerts(db, tenantId, rt.metrics, now);
}

/** Applies each tenant's retention. Records an incident or approval refers to are kept. Audit events are never deleted. */
export async function applyRetention(db: Db, now = new Date()): Promise<void> {
  const tenants = await db.system((tx) => tx.query('SELECT id, span_retention_days, entity_retention_days FROM tenants'));
  for (const t of tenants) {
    await db.tenant(t.id, async (tx) => {
      const spans = iso(+now - t.span_retention_days * 86_400_000);
      const entities = iso(+now - t.entity_retention_days * 86_400_000);
      await tx.query('DELETE FROM spans WHERE tenant_id = $1 AND started_at < $2', [t.id, spans]);
      await tx.query('DELETE FROM run_logs WHERE tenant_id = $1 AND at < $2', [t.id, spans]);
      await tx.query(
        `DELETE FROM entities e WHERE e.tenant_id = $1 AND e.last_seen_at < $2 AND (e.kind = 'agent_run' OR e.status IN ('terminated','stale'))
           AND NOT EXISTS (SELECT 1 FROM incidents i WHERE i.primary_entity_id = e.id) AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.entity_id = e.id) AND NOT EXISTS (SELECT 1 FROM action_requests q WHERE q.target_entity_id = e.id)`, [t.id, entities]);
      await tx.query('DELETE FROM outbox WHERE tenant_id = $1 AND at < $2', [t.id, iso(+now - 86_400_000)]);
      await tx.query('DELETE FROM ingest_stats WHERE tenant_id = $1 AND minute < $2', [t.id, iso(+now - 30 * 86_400_000)]);
      await tx.query('DELETE FROM dead_letters WHERE tenant_id = $1 AND at < $2', [t.id, iso(+now - 30 * 86_400_000)]);
      await tx.query(`DELETE FROM notification_deliveries WHERE tenant_id = $1 AND created_at < $2 AND state <> 'pending'`, [t.id, iso(+now - 30 * 86_400_000)]);
    });
  }
}

/** Runs until aborted. A lease makes sure only one worker is active; others wait as standby. */
export async function workerLoop(db: Db, rt: Runtime, signal: AbortSignal, log: (level: 'info' | 'error', msg: string, extra?: Record<string, unknown>) => void, everyMs = 15_000): Promise<void> {
  const state: TickState = { lastSync: new Map() };
  let retentionAt = 0;
  while (!signal.aborted) {
    const t0 = performance.now();
    try {
      const claimed = await claimLease(db);
      if (claimed) {
        for (const { id } of await db.system((tx) => tx.query<{ id: string }>('SELECT id FROM tenants ORDER BY id'))) {
          try { await tick(db, id, await rt.for(db, id, 0), state);
            if (rt.box) await deliverNotifications(db, id, { box: rt.box, publicUrl: rt.publicUrl }); } catch (e) { log('error', 'worker cycle failed', { tenant: id, error: (e as Error).message }); }
        }
        if (Date.now() - retentionAt > 3_600_000) { await applyRetention(db); retentionAt = Date.now(); }
      }
    } catch (e) {
      log('error', 'worker loop failed', { error: (e as Error).message });
    }
    await new Promise<void>((r) => {
      const t = setTimeout(r, Math.max(1000, everyMs - (performance.now() - t0)));
      signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
    });
  }
}

const workerId = `${process.pid}-${Math.random().toString(36).slice(2)}`;
/** A lease row instead of a session lock, so it works through connection pools and expires after a crash. */
async function claimLease(db: Db): Promise<boolean> {
  return db.system(async (tx) => {
    const rows = await tx.query(
      `INSERT INTO worker_lease AS l (id, holder, expires_at) VALUES (1, $1, now() + interval '60 seconds')
       ON CONFLICT (id) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at WHERE l.holder = $1 OR l.expires_at < now() RETURNING id`, [workerId]);
    return rows.length > 0;
  });
}
