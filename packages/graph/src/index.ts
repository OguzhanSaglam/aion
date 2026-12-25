/**
 * Temporal traversal over the entity graph.
 *
 * Two rules make historical answers correct:
 *  1. An edge is followed only while it was valid inside the requested window.
 *  2. Validity is intersected along the whole path. A run that ended at 10:05 is not affected by a
 *     node its pod moved to at 10:30, even though both edges overlap a 10:00-11:00 window.
 */
import type { Relationship, RelationshipType } from '@toagis/contracts';

export interface Interval { from: number; to: number }
export type Direction = 'dependencies' | 'dependents';

/** Edges read "from depends on to", except containment, where the contained thing depends on its container. */
const INVERTED: ReadonlySet<RelationshipType> = new Set(['CONTAINS']);
/** Not operational dependencies: following them would inflate a blast radius. */
const NOT_DEPENDENCY: ReadonlySet<RelationshipType> = new Set(['OBSERVED_BY', 'AFFECTED_BY']);

export function orient(e: Relationship): { dependent: string; dependency: string } | null {
  if (NOT_DEPENDENCY.has(e.relationship_type)) return null;
  return INVERTED.has(e.relationship_type)
    ? { dependent: e.to_entity_id, dependency: e.from_entity_id }
    : { dependent: e.from_entity_id, dependency: e.to_entity_id };
}

export function edgeInterval(e: Relationship): Interval {
  return { from: Date.parse(e.valid_from), to: e.valid_to === null ? Number.POSITIVE_INFINITY : Date.parse(e.valid_to) };
}

export function intersect(a: Interval, b: Interval): Interval | null {
  const from = Math.max(a.from, b.from);
  const to = Math.min(a.to, b.to);
  return from <= to ? { from, to } : null;
}

const covers = (a: Interval, b: Interval) => a.from <= b.from && a.to >= b.to;

export interface ReachedPath {
  entity_id: string;
  depth: number;
  /** Times at which the whole path was valid. */
  interval: Interval;
  /** Lowest confidence along the path: a chain is only as trustworthy as its weakest link. */
  confidence: number;
  /** Edge ids from the start entity to this one. */
  path: string[];
  via: RelationshipType[];
  /** True when any edge on the path is an unresolved candidate. */
  candidate: boolean;
}

export interface TraversalOptions {
  start: string;
  window: Interval;
  direction: Direction;
  maxDepth?: number;
  maxEntities?: number;
  /** Returns edges touching any of the ids. Must already be tenant- and permission-scoped. */
  loadEdges: (ids: string[], window: Interval) => Promise<Relationship[]>;
}

export interface TraversalResult {
  reached: ReachedPath[];
  edges: Relationship[];
  truncated: boolean;
}

export async function traverse(o: TraversalOptions): Promise<TraversalResult> {
  const maxDepth = o.maxDepth ?? 8;
  const maxEntities = o.maxEntities ?? 2000;
  const seen = new Map<string, ReachedPath[]>();
  const usedEdges = new Map<string, Relationship>();
  let truncated = false;
  let frontier: ReachedPath[] = [
    { entity_id: o.start, depth: 0, interval: o.window, confidence: 1, path: [], via: [], candidate: false },
  ];
  seen.set(o.start, [...frontier]);

  for (let depth = 0; frontier.length > 0; depth++) {
    const probing = depth >= maxDepth; // One look past the limit, to report a cut only when there was more to see.
    const ids = [...new Set(frontier.map((f) => f.entity_id))];
    const edges = await o.loadEdges(ids, o.window);
    const byAnchor = new Map<string, { edge: Relationship; next: string }[]>();
    for (const edge of edges) {
      const oriented = orient(edge);
      if (!oriented) continue;
      const [anchor, next] = o.direction === 'dependencies'
        ? [oriented.dependent, oriented.dependency]
        : [oriented.dependency, oriented.dependent];
      const list = byAnchor.get(anchor);
      if (list) list.push({ edge, next });
      else byAnchor.set(anchor, [{ edge, next }]);
    }
    const nextFrontier: ReachedPath[] = [];
    for (const f of frontier) {
      for (const { edge, next } of byAnchor.get(f.entity_id) ?? []) {
        const interval = intersect(f.interval, edgeInterval(edge));
        if (!interval) continue;
        // Kept even when the path adds nothing new, so callers can draw every valid link between the results.
        if (!probing) usedEdges.set(edge.id, edge);
        const known = seen.get(next);
        // A path adds nothing if we already reached the entity for a wider time span as confidently.
        const confidence = Math.min(f.confidence, edge.confidence);
        if (known?.some((k) => covers(k.interval, interval) && k.confidence >= confidence)) continue;
        if (probing) { if (!known) truncated = true; continue; }
        if (!known && seen.size >= maxEntities) { truncated = true; continue; }
        const reached: ReachedPath = {
          entity_id: next, depth: depth + 1, interval, confidence,
          path: [...f.path, edge.id], via: [...f.via, edge.relationship_type],
          candidate: f.candidate || edge.attributes.candidate === true,
        };
        if (known) known.push(reached); else seen.set(next, [reached]);
        nextFrontier.push(reached);
      }
    }
    if (probing) break;
    frontier = nextFrontier;
  }

  const reached: ReachedPath[] = [];
  for (const [id, paths] of seen) {
    if (id === o.start) continue;
    // One row per entity: strongest, then shortest path, spanning every interval found.
    const best = [...paths].sort((a, b) => b.confidence - a.confidence || a.depth - b.depth)[0]!;
    reached.push({
      ...best,
      interval: { from: Math.min(...paths.map((p) => p.interval.from)), to: Math.max(...paths.map((p) => p.interval.to)) },
      candidate: paths.every((p) => p.candidate),
    });
  }
  reached.sort((a, b) => a.depth - b.depth || a.entity_id.localeCompare(b.entity_id));
  const edges = [...usedEdges.values()].filter((e) => seen.has(e.from_entity_id) && seen.has(e.to_entity_id));
  return { reached, edges, truncated };
}
