import type { Relationship, RelationshipType } from '@toagis/contracts';
import { traverse } from '@toagis/graph';
import { describe, expect, it } from 'vitest';

const at = (m: number) => Date.UTC(2026, 0, 1, 10, m);
const edge = (from: string, type: RelationshipType, to: string, start: number, end: number | null, o: Partial<Relationship> = {}): Relationship => ({
  id: `${from}-${type}-${to}-${start}`, tenant_id: 't', from_entity_id: from, to_entity_id: to, relationship_type: type, valid_from: new Date(at(start)).toISOString(), valid_to: end === null ? null : new Date(at(end)).toISOString(),
  observed_at: new Date(at(start)).toISOString(), source: 'test', confidence: 1, resolution_method: 'direct', evidence_refs: [], attributes: {}, ...o });
const run = (edges: Relationship[], start: string, direction: 'dependencies' | 'dependents', from: number, to: number, o: { maxDepth?: number; maxEntities?: number } = {}) =>
  traverse({ start, direction, window: { from: at(from), to: at(to) }, ...o, loadEdges: async (ids) => edges.filter((e) => ids.includes(e.from_entity_id) || ids.includes(e.to_entity_id)) });
const names = (r: Awaited<ReturnType<typeof run>>) => r.reached.map((x) => x.entity_id).sort();

describe('temporal traversal', () => {
  // The pod ran on node A until 10:20 and on node B from 10:20.
  const moved = [edge('early', 'RUNS_AS', 'pod', 0, 5), edge('late', 'RUNS_AS', 'pod', 30, 35), edge('pod', 'SCHEDULED_ON', 'nodeA', 0, 20), edge('pod', 'SCHEDULED_ON', 'nodeB', 20, null)];

  it('follows only edges that were valid in the window', async () => {
    expect(names(await run(moved, 'nodeA', 'dependents', 0, 10))).toEqual(['early', 'pod']);
    expect(names(await run(moved, 'nodeB', 'dependents', 0, 10))).toEqual([]);
  });
  it('intersects validity along the path, not edge by edge', async () => {
    // Every edge overlaps 10:00-11:00, yet "late" never ran while the pod was on node A.
    expect(names(await run(moved, 'nodeA', 'dependents', 0, 60))).toEqual(['early', 'pod']);
    expect(names(await run(moved, 'nodeB', 'dependents', 0, 60))).toEqual(['late', 'pod']);
  });
  it('treats containment as the contained resource depending on its container', async () => {
    const e = [edge('node', 'CONTAINS', 'gpu', 0, null), edge('pod', 'USES_DEVICE', 'gpu', 0, null)];
    expect(names(await run(e, 'node', 'dependents', 0, 10))).toEqual(['gpu', 'pod']);
    expect(names(await run(e, 'gpu', 'dependencies', 0, 10))).toEqual(['node']);
  });
  it('reports the weakest confidence on the path and keeps candidates marked', async () => {
    const e = [edge('run', 'RUNS_AS', 'podA', 0, 9, { confidence: 0.25, resolution_method: 'heuristic', attributes: { candidate: true } }), edge('podA', 'SCHEDULED_ON', 'node', 0, null)];
    expect((await run(e, 'run', 'dependencies', 0, 10)).reached.find((x) => x.entity_id === 'node')).toMatchObject({ confidence: 0.25, candidate: true, depth: 2 });
  });
  it('survives cycles, and says when a limit cut the result', async () => {
    const e = [edge('a', 'DEPENDS_ON', 'b', 0, null), edge('b', 'DEPENDS_ON', 'c', 0, null), edge('c', 'DEPENDS_ON', 'a', 0, null)];
    expect(await run(e, 'a', 'dependencies', 0, 10)).toMatchObject({ truncated: false });
    expect(await run(e, 'a', 'dependencies', 0, 10, { maxDepth: 1 })).toMatchObject({ truncated: true });
    expect(await run(e, 'a', 'dependencies', 0, 10, { maxDepth: 2 })).toMatchObject({ truncated: false });
    expect(await run(e, 'a', 'dependencies', 0, 10, { maxEntities: 2 })).toMatchObject({ truncated: true });
  });
  it('does not treat monitoring as a dependency', async () => {
    expect(names(await run([edge('pod', 'OBSERVED_BY', 'collector', 0, null)], 'collector', 'dependents', 0, 10))).toEqual([]);
  });
});
