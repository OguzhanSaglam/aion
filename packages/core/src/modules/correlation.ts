import type { Entity, EntityKind, Relationship, RelationshipType } from '@toagis/contracts';
import { type Direction, type ReachedPath, traverse } from '@toagis/graph';
import type { TenantTx } from '../db.ts';
import { iso, type Window } from '../util.ts';
import { getEntities, loadEdges, type ProjectScope } from './inventory.ts';

export interface GraphNode extends Entity {
  depth: number;
  confidence: number;
  candidate: boolean;
  overlap_from: string;
  overlap_to: string;
  path: string[];
  via: RelationshipType[];
}
export interface GraphResult { nodes: GraphNode[]; edges: Relationship[]; truncated: boolean }

const EDGE_LIMIT = 10_000;

export async function walk(tx: TenantTx, start: string, w: Window, direction: Direction, projects: ProjectScope, o: { maxDepth?: number; maxEntities?: number } = {}): Promise<{ reached: ReachedPath[]; edges: Relationship[]; truncated: boolean }> {
  let capped = false;
  const r = await traverse({
    start, direction, window: { from: +w.from, to: +w.to }, ...o,
    loadEdges: async (ids, win) => {
      const edges = await loadEdges(tx, ids, win, projects, EDGE_LIMIT, direction);
      if (edges.length >= EDGE_LIMIT) capped = true;
      return edges;
    },
  });
  return { ...r, truncated: r.truncated || capped };
}

export async function graphQuery(tx: TenantTx, start: string, w: Window, direction: Direction, projects: ProjectScope, o: { maxDepth?: number; maxEntities?: number; kinds?: EntityKind[] } = {}): Promise<GraphResult> {
  const r = await walk(tx, start, w, direction, projects, o);
  const entities = await getEntities(tx, r.reached.map((x) => x.entity_id), projects);
  const nodes = r.reached.flatMap((x) => {
    const e = entities.get(x.entity_id);
    if (!e || (o.kinds && !o.kinds.includes(e.kind))) return [];
    return [{ ...e, depth: x.depth, confidence: x.confidence, candidate: x.candidate, path: x.path, via: x.via,
      overlap_from: iso(Math.max(x.interval.from, +w.from)), overlap_to: iso(Math.min(x.interval.to, +w.to)) }];
  });
  return { nodes, edges: r.edges, truncated: r.truncated };
}

/** Pods that backed a server, workload or endpoint at some point in the window. */
export async function backingPods(tx: TenantTx, id: string, w: Window): Promise<{ id: string; namespace: string; name: string }[]> {
  const rows = await tx.query(
    `WITH RECURSIVE down AS (
       SELECT $2::text AS id, 0 AS depth
       UNION SELECT r.to_entity_id, d.depth + 1 FROM down d JOIN relationships r ON r.tenant_id = $1 AND r.from_entity_id = d.id
         AND r.relationship_type IN ('SERVED_BY','DEPLOYED_AS') AND r.valid_from <= $4 AND (r.valid_to IS NULL OR r.valid_to >= $3) WHERE d.depth < 4)
     SELECT DISTINCT e.id, e.external_ids->>'namespace' AS namespace, e.external_ids->>'pod_name' AS name FROM down JOIN entities e ON e.id = down.id WHERE e.kind = 'pod' ORDER BY name`,
    [tx.tenantId, id, iso(w.from), iso(w.to)]);
  return rows.filter((r) => r.namespace && r.name) as { id: string; namespace: string; name: string }[];
}
