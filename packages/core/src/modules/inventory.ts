import type { EdgeObservation, Entity, EntityKey, EntityKind, EntityObservation, InventorySnapshot, Relationship } from '@toagis/contracts';
import type { Row, TenantTx } from '../db.ts';
import { iso, isoOrNull, newId, notFound, sha256, type Window } from '../util.ts';

export const entityId = (tenantId: string, kind: EntityKind, naturalKey: string) => `ent_${sha256(`${tenantId}\n${kind}\n${naturalKey}`).slice(0, 24)}`;

export const toEntity = (r: Row): Entity => ({
  id: r.id, tenant_id: r.tenant_id, kind: r.kind, name: r.name, external_ids: r.external_ids, labels: r.labels, status: r.status,
  first_seen_at: iso(r.first_seen_at), last_seen_at: iso(r.last_seen_at), source_refs: r.source_refs,
  attributes: { ...r.attributes, ...(r.source_status ? { source_status: r.source_status } : {}), ...(r.project_id ? { project_id: r.project_id } : {}) },
});
export const toRelationship = (r: Row): Relationship => ({
  id: r.id, tenant_id: r.tenant_id, from_entity_id: r.from_entity_id, to_entity_id: r.to_entity_id, relationship_type: r.relationship_type,
  valid_from: iso(r.valid_from), valid_to: isoOrNull(r.valid_to), observed_at: iso(r.observed_at), source: r.source, confidence: r.confidence,
  resolution_method: r.resolution_method, evidence_refs: r.evidence_refs, attributes: r.attributes,
});

/**
 * One writer per tenant for entities, runs and links. Batches of one trace often arrive at the same time
 * over several connections; without this, each would rebuild the run without the other's spans.
 */
export const lockGraph = (tx: TenantTx) => tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`graph:${tx.tenantId}`]);

/**
 * `authoritative` sources (an orchestrator API) may set status. Traces mention a pod without knowing
 * its health, so they create it as unknown and never overwrite what the orchestrator said.
 */
export async function upsertEntities(tx: TenantTx, list: EntityObservation[], o: { source: string; at: Date; scope?: string; authoritative: boolean }): Promise<void> {
  const unique = new Map(list.map((e) => [`${e.kind}\n${e.natural_key}`, e]));
  const rows = [...unique.values()].map((e) => ({
    id: entityId(tx.tenantId, e.kind, e.natural_key), kind: e.kind, natural_key: e.natural_key.slice(0, 512), name: e.name.slice(0, 256), status: e.status,
    source_status: e.source_status ?? null, external_ids: e.external_ids ?? {}, labels: e.labels ?? {}, attributes: e.attributes ?? {},
    source_refs: [{ source: o.source, external_id: e.natural_key.slice(0, 512), observed_at: iso(o.at) }],
    first_seen_at: iso(e.first_seen_at && e.first_seen_at < o.at ? e.first_seen_at : o.at), project_id: e.project_id ?? null,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    await tx.query(
      `INSERT INTO entities AS e (id, tenant_id, project_id, kind, natural_key, name, status, source_status, external_ids, labels, attributes, source_refs, scope, first_seen_at, last_seen_at)
       SELECT x.id, $1, x.project_id, x.kind, x.natural_key, x.name, x.status, x.source_status, x.external_ids, x.labels, x.attributes, x.source_refs, $3, x.first_seen_at, $4
       FROM jsonb_to_recordset($2::jsonb) AS x(id text, project_id text, kind text, natural_key text, name text, status text, source_status text,
         external_ids jsonb, labels jsonb, attributes jsonb, source_refs jsonb, first_seen_at timestamptz)
       ORDER BY x.id
       ON CONFLICT (tenant_id, kind, natural_key) DO UPDATE SET
         name = CASE WHEN $5 THEN excluded.name ELSE e.name END,
         status = CASE WHEN $5 AND excluded.last_seen_at >= e.last_seen_at THEN excluded.status ELSE e.status END,
         source_status = CASE WHEN $5 AND excluded.last_seen_at >= e.last_seen_at THEN excluded.source_status ELSE e.source_status END,
         external_ids = CASE WHEN $5 THEN e.external_ids || excluded.external_ids ELSE excluded.external_ids || e.external_ids END,
         labels = CASE WHEN $5 THEN e.labels || excluded.labels ELSE excluded.labels || e.labels END,
         attributes = CASE WHEN $5 THEN e.attributes || excluded.attributes ELSE excluded.attributes || e.attributes END,
         source_refs = (SELECT coalesce(jsonb_agg(s), '[]') FROM jsonb_array_elements(e.source_refs) s WHERE s->>'source' <> $6) || excluded.source_refs,
         scope = coalesce(excluded.scope, e.scope),
         first_seen_at = least(e.first_seen_at, excluded.first_seen_at), last_seen_at = greatest(e.last_seen_at, excluded.last_seen_at)`,
      [tx.tenantId, JSON.stringify(rows.slice(i, i + 500)), o.scope ?? null, iso(o.at), o.authoritative, o.source]);
  }
}

export interface ResolvedEdge extends Omit<EdgeObservation, 'from' | 'to'> { from: string; to: string }

/** Turns keys into ids. Anything missing or ambiguous is dropped and counted, never guessed. */
export async function resolveEdges(tx: TenantTx, edges: EdgeObservation[], at: Date): Promise<{ resolved: ResolvedEdge[]; unresolved: number }> {
  const cache = new Map<string, string | null>();
  const resolve = async (k: EntityKey): Promise<string | null> => {
    const key = JSON.stringify(k);
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let id: string | null = null;
    if ('natural_key' in k) {
      const candidate = entityId(tx.tenantId, k.kind, k.natural_key);
      const [r] = await tx.query('SELECT id FROM entities WHERE tenant_id = $1 AND id = $2', [tx.tenantId, candidate]);
      id = r?.id ?? null;
    } else {
      const rows = await tx.query(
        `SELECT id FROM entities WHERE tenant_id = $1 AND kind = $2 AND external_ids @> $3::jsonb AND status <> 'terminated' AND first_seen_at <= $4 LIMIT 2`,
        [tx.tenantId, k.kind, JSON.stringify(k.match), iso(at)]);
      id = rows.length === 1 ? rows[0]!.id : null;
    }
    cache.set(key, id);
    return id;
  };
  const resolved: ResolvedEdge[] = [];
  let unresolved = 0;
  for (const e of edges) {
    const from = await resolve(e.from);
    const to = await resolve(e.to);
    if (from && to && from !== to) resolved.push({ ...e, from, to }); else unresolved++;
  }
  return { resolved, unresolved };
}

export async function insertEdges(tx: TenantTx, edges: (ResolvedEdge & { id?: string })[], o: { source: string; at: Date }): Promise<void> {
  if (!edges.length) return;
  const rows = edges.map((e) => ({
    id: e.id ?? newId('rel'), f: e.from, t: e.to, type: e.type, vf: iso(e.valid_from), vt: isoOrNull(e.valid_to), c: e.confidence, m: e.resolution_method,
    ev: e.evidence_refs.slice(0, 20), a: e.attributes ?? {},
  }));
  await tx.query(
    `INSERT INTO relationships (id, tenant_id, from_entity_id, to_entity_id, relationship_type, valid_from, valid_to, observed_at, source, confidence, resolution_method, evidence_refs, attributes)
     SELECT x.id, $1, x.f, x.t, x.type, x.vf, x.vt, $3, $4, x.c, x.m, x.ev, x.a
     FROM jsonb_to_recordset($2::jsonb) AS x(id text, f text, t text, type text, vf timestamptz, vt timestamptz, c float8, m text, ev jsonb, a jsonb)
     ON CONFLICT (id) DO UPDATE SET valid_from = excluded.valid_from, valid_to = excluded.valid_to, observed_at = excluded.observed_at,
       confidence = excluded.confidence, resolution_method = excluded.resolution_method, evidence_refs = excluded.evidence_refs, attributes = excluded.attributes`,
    [tx.tenantId, JSON.stringify(rows), iso(o.at), o.source]);
}

export interface SyncResult { entities: number; edges: number; unresolved: number }

/** Applies one adapter listing: refresh what is still there, open what is new, close what is gone. */
export async function applySnapshot(tx: TenantTx, source: string, snap: InventorySnapshot): Promise<SyncResult> {
  const at = snap.observed_at;
  await upsertEntities(tx, snap.entities, { source, at, scope: snap.scope, authoritative: true });
  const { resolved, unresolved } = await resolveEdges(tx, snap.edges, at);
  const active = await tx.query(
    `SELECT id, from_entity_id f, to_entity_id t, relationship_type type, valid_from FROM relationships WHERE tenant_id = $1 AND source = $2 AND valid_to IS NULL`, [tx.tenantId, source]);
  const byKey = new Map(active.map((r) => [`${r.f}|${r.t}|${r.type}`, r]));
  const still: string[] = [];
  const fresh: ResolvedEdge[] = [];
  const seen = new Set<string>();
  for (const e of resolved) {
    const k = `${e.from}|${e.to}|${e.type}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const known = byKey.get(k);
    if (known) still.push(known.id); else fresh.push(e);
  }
  if (still.length) await tx.query('UPDATE relationships SET observed_at = $3 WHERE tenant_id = $1 AND id = ANY($2)', [tx.tenantId, still, iso(at)]);
  await insertEdges(tx, fresh, { source, at });

  // An empty listing is more likely a broken source than an empty world, so nothing is closed on it.
  if (snap.complete_kinds.length && snap.entities.length) {
    const gone = active.filter((r) => !seen.has(`${r.f}|${r.t}|${r.type}`)).map((r) => r.id);
    if (gone.length) {
      await tx.query(`UPDATE relationships SET valid_to = greatest(valid_from, $3), attributes = attributes || '{"closed_by":"absent from source listing"}' WHERE tenant_id = $1 AND id = ANY($2)`, [tx.tenantId, gone, iso(at)]);
    }
    await tx.query(
      `UPDATE entities SET status = 'terminated', source_status = 'Absent from source listing' WHERE tenant_id = $1 AND scope = $2 AND kind = ANY($3) AND last_seen_at < $4 AND status <> 'terminated'`,
      [tx.tenantId, snap.scope, snap.complete_kinds, iso(at)]);
  }

  for (const c of snap.changes) {
    const r = await resolveOne(tx, c.entity);
    if (r) await tx.query(`INSERT INTO changes (tenant_id, key, at, type, entity_id, message, source) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [tx.tenantId, c.key, iso(c.at), c.type, r, c.message.slice(0, 500), source]);
  }
  for (const s of snap.services ?? []) {
    const id = await resolveOne(tx, s.workload);
    if (!id) continue;
    await tx.query(
      `INSERT INTO service_targets (tenant_id, address, workload_entity_id, source, evidence_ref, first_seen_at, last_seen_at)
       SELECT $1, a, $3, $4, $5, $6, $7 FROM unnest($2::text[]) a
       ON CONFLICT (tenant_id, address, workload_entity_id) DO UPDATE SET last_seen_at = excluded.last_seen_at, evidence_ref = excluded.evidence_ref`,
      [tx.tenantId, s.addresses.map((a) => a.toLowerCase()), id, source, s.evidence_ref, iso(s.since < at ? s.since : at), iso(at)]);
  }
  await resolveServices(tx, at);
  return { entities: snap.entities.length, edges: resolved.length, unresolved };
}

async function resolveOne(tx: TenantTx, k: EntityKey): Promise<string | null> {
  if (!('natural_key' in k)) return null;
  const id = entityId(tx.tenantId, k.kind, k.natural_key);
  return (await tx.query('SELECT 1 FROM entities WHERE tenant_id = $1 AND id = $2', [tx.tenantId, id])).length ? id : null;
}

/**
 * Ties addresses seen in traces to the workloads behind them, by exact service DNS name.
 * Model endpoints additionally get an inference server entity, which is what serving metrics attach to.
 */
export async function resolveServices(tx: TenantTx, at: Date): Promise<void> {
  const rows = await tx.query(
    `SELECT e.id, e.kind, e.name, s.workload_entity_id w, w.natural_key wkey, w.name wname, w.status wstatus, w.external_ids wext, s.evidence_ref, s.first_seen_at
     FROM entities e JOIN service_targets s ON s.tenant_id = e.tenant_id AND s.address = e.natural_key JOIN entities w ON w.id = s.workload_entity_id
     WHERE e.tenant_id = $1 AND e.kind IN ('model_endpoint','mcp_server','database','cache','message_broker')`, [tx.tenantId]);
  if (!rows.length) return;
  const base = { confidence: 0.95, resolution_method: 'deterministic' as const };
  const stable = (f: string, t: string, type: string) => `rel_${sha256(`${f}|${t}|${type}|service`).slice(0, 24)}`;
  const servers: EntityObservation[] = [];
  const edges: (ResolvedEdge & { id: string })[] = [];
  for (const r of rows) {
    const common = { ...base, valid_from: new Date(r.first_seen_at), evidence_refs: [r.evidence_ref] };
    if (r.kind === 'model_endpoint') {
      servers.push({ kind: 'inference_server', natural_key: r.wkey, name: r.wname, status: r.wstatus, external_ids: { workload_name: r.wext.workload_name, namespace: r.wext.namespace } });
      const sid = entityId(tx.tenantId, 'inference_server', r.wkey);
      edges.push({ ...common, id: stable(r.id, sid, 'SERVED_BY'), from: r.id, to: sid, type: 'SERVED_BY' });
      edges.push({ ...common, id: stable(sid, r.w, 'DEPLOYED_AS'), from: sid, to: r.w, type: 'DEPLOYED_AS' });
    } else {
      edges.push({ ...common, id: stable(r.id, r.w, 'DEPLOYED_AS'), from: r.id, to: r.w, type: 'DEPLOYED_AS' });
    }
  }
  if (servers.length) await upsertEntities(tx, servers, { source: 'service-resolution', at, authoritative: true });
  await insertEdges(tx, [...new Map(edges.map((e) => [e.id, e])).values()], { source: 'service-resolution', at });
}

/** Infrastructure that no adapter has reported lately is stale: its last known state may no longer hold. */
export async function markStale(tx: TenantTx, now: Date, afterSeconds = 600): Promise<void> {
  await tx.query(
    `UPDATE entities SET status = 'stale', source_status = 'No observation since ' || to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"')
     WHERE tenant_id = $1 AND kind IN ('kubernetes_cluster','node','host','pod','workload','gpu_device','inference_server') AND status NOT IN ('stale','terminated','unknown') AND last_seen_at < $2`,
    [tx.tenantId, iso(+now - afterSeconds * 1000)]);
}

/** The project filter every read uses: shared infrastructure plus the caller's own projects. */
export type ProjectScope = string[] | null;
const visible = (alias: string, param: string) => `(${param}::text[] IS NULL OR ${alias}.project_id IS NULL OR ${alias}.project_id = ANY(${param}))`;

export async function getEntity(tx: TenantTx, id: string, projects: ProjectScope): Promise<Entity> {
  const [r] = await tx.query(`SELECT e.* FROM entities e WHERE e.tenant_id = $1 AND e.id = $2 AND ${visible('e', '$3')}`, [tx.tenantId, id, projects]);
  if (!r) throw notFound('Entity');
  return toEntity(r);
}
export async function getEntities(tx: TenantTx, ids: string[], projects: ProjectScope): Promise<Map<string, Entity>> {
  const rows = ids.length ? await tx.query(`SELECT e.* FROM entities e WHERE e.tenant_id = $1 AND e.id = ANY($2) AND ${visible('e', '$3')}`, [tx.tenantId, ids, projects]) : [];
  return new Map(rows.map((r) => [r.id, toEntity(r)]));
}

export async function listEntities(tx: TenantTx, o: { kinds?: string[]; status?: string; search?: string; projects: ProjectScope; limit: number; offset: number; includeTerminated?: boolean }) {
  const rows = await tx.query(
    `SELECT e.*, count(*) OVER () AS total FROM entities e
     WHERE e.tenant_id = $1 AND ${visible('e', '$2')} AND ($3::text[] IS NULL OR e.kind = ANY($3)) AND ($4::text IS NULL OR e.status = $4)
       AND ($5::text IS NULL OR e.name ILIKE $5 OR e.natural_key ILIKE $5) AND ($6 OR $4::text = 'terminated' OR e.status <> 'terminated')
     ORDER BY array_position(ARRAY['critical','unreachable','degraded','stale','unknown','healthy','terminated'], e.status), e.kind, e.name, e.id LIMIT $7 OFFSET $8`,
    [tx.tenantId, o.projects, o.kinds?.length ? o.kinds : null, o.status ?? null, o.search ? `%${o.search.replace(/[%_\\]/g, '\\$&')}%` : null, o.includeTerminated ?? false, o.limit, o.offset]);
  return { items: rows.map(toEntity), total: Number(rows[0]?.total ?? 0) };
}

export async function loadEdges(tx: TenantTx, ids: string[], w: { from: number; to: number }, projects: ProjectScope, limit = 5000, direction?: 'dependencies' | 'dependents'): Promise<Relationship[]> {
  const to = Number.isFinite(w.to) ? w.to : Date.now() + 86_400_000;
  // A traversal only needs edges that lead onward. Containment points the other way (see @toagis/graph).
  const [out, back] = direction === 'dependencies' ? ["AND relationship_type <> 'CONTAINS'", "AND relationship_type = 'CONTAINS'"] : direction === 'dependents' ? ["AND relationship_type = 'CONTAINS'", "AND relationship_type <> 'CONTAINS'"] : ['', ''];
  // Two index scans instead of one OR; both ends must be visible to the caller.
  const rows = await tx.query(
    `SELECT DISTINCT r.* FROM (
       SELECT * FROM relationships WHERE tenant_id = $1 AND from_entity_id = ANY($2) AND valid_from <= $4 AND (valid_to IS NULL OR valid_to >= $3) ${out}
       UNION SELECT * FROM relationships WHERE tenant_id = $1 AND to_entity_id = ANY($2) AND valid_from <= $4 AND (valid_to IS NULL OR valid_to >= $3) ${back}
     ) r JOIN entities a ON a.id = r.from_entity_id JOIN entities b ON b.id = r.to_entity_id
     WHERE ${visible('a', '$5')} AND ${visible('b', '$5')} ORDER BY r.valid_from DESC LIMIT $6`,
    [tx.tenantId, ids, iso(w.from), iso(to), projects, limit]);
  return rows.map(toRelationship);
}

export const listChanges = async (tx: TenantTx, w: Window, entityIds: string[] | null, limit = 50) =>
  (await tx.query(
    `SELECT c.key, c.at, c.type, c.entity_id, c.message, c.source, e.name AS entity_name, e.kind AS entity_kind FROM changes c JOIN entities e ON e.id = c.entity_id
     WHERE c.tenant_id = $1 AND c.at BETWEEN $2 AND $3 AND ($4::text[] IS NULL OR c.entity_id = ANY($4)) ORDER BY c.at DESC LIMIT $5`,
    [tx.tenantId, iso(w.from), iso(w.to), entityIds, limit])).map((r) => ({ key: r.key, at: iso(r.at), type: r.type, entity_id: r.entity_id, entity_name: r.entity_name, entity_kind: r.entity_kind, message: r.message, source: r.source }));
