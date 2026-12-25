import { decodeLogs, decodeTraces } from '@toagis/adapter-opentelemetry';
import { contractErrors } from '@toagis/contracts/validate';
import { applyRetention, applySnapshot, type Db, getRunDetail, graphQuery, type IngestScope, ingestLogs, ingestTraces, listEntities, listRuns, markQuietRuns, RateLimiter, retryPlacement } from '@toagis/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buf, freshDb, otlp, type TestSpan, TRACE, twoTenants } from './helpers.ts';

const T = Date.UTC(2026, 5, 1, 12);
const now = new Date(T + 60_000);
const window = { from: new Date(T - 3_600_000), to: new Date(T + 3_600_000) };
let db: Db;
let s: Awaited<ReturnType<typeof twoTenants>>;
beforeAll(async () => { db = await freshDb(); s = await twoTenants(db); });
beforeEach(async () => { await db.system(async (tx) => { await tx.query('DELETE FROM entities'); await tx.query('DELETE FROM spans'); await tx.query('DELETE FROM dead_letters'); await tx.query('DELETE FROM run_logs'); }); });
afterAll(() => db.close());

const send = (scope: IngestScope, spans: TestSpan[], resource: Record<string, string> = {}, at = now) => ingestTraces(db, scope, decodeTraces(buf(otlp(spans, resource)), 'application/json'), at);
const detail = (id: string, projects: string[] | null = null) => db.tenant('acme', (tx) => getRunDetail(tx, id, projects, now));
const RUN = { 'toagis.run.id': 'r1', 'toagis.agent.id': 'a1', 'toagis.agent.name': 'Agent One' };
const CALL = { ...RUN, 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'p', 'gen_ai.request.model': 'm1', 'server.address': 'llm.svc', 'server.port': 80 };
const basic: TestSpan[] = [
  { id: '1', name: 'agent.run', start: T, end: T + 5000, attrs: { ...RUN, 'toagis.outcome': 'success' } },
  { id: '2', parent: '1', name: 'gen_ai.request', start: T + 100, end: T + 2100, attrs: { ...CALL, 'gen_ai.usage.input_tokens': 1000, 'gen_ai.usage.output_tokens': 500 } },
  { id: '3', parent: '1', name: 'agent.tool.call', start: T + 2200, end: T + 2700, attrs: { 'gen_ai.tool.name': 'search' } },
];

describe('run projection', () => {
  it('builds a run with tokens, cost and calls, and matches the published contracts', async () => {
    await send(s.alpha.scope, basic, { 'k8s.pod.uid': 'pod-1', 'k8s.pod.name': 'agent-0' });
    const d = await detail('r1');
    expect(d).toMatchObject({ duration_ms: 5000, model_calls: 1, tool_calls: 1, run: { status: 'succeeded', input_tokens: 1000, output_tokens: 500, estimated_cost: 0.002, cost_currency: 'USD', trace_id: TRACE } });
    expect(d.timeline.every((t) => t.trace_id === TRACE && t.span_id)).toBe(true);
    expect(contractErrors('agentRun', d.run)).toEqual([]);
    for (const e of d.graph.edges) expect(contractErrors('relationship', e)).toEqual([]);
    const { items } = await db.tenant('acme', (tx) => listEntities(tx, { projects: null, limit: 50, offset: 0 }));
    for (const e of items) expect(contractErrors('entity', e)).toEqual([]);
  });
  it('gives the same result for resent, reversed and split batches', async () => {
    await send(s.alpha.scope, basic);
    const a = await detail('r1');
    await db.system((tx) => tx.query('DELETE FROM entities').then(() => tx.query('DELETE FROM spans')));
    for (const span of [...basic].reverse()) { await send(s.alpha.scope, [span]); await send(s.alpha.scope, [span]); }
    const b = await detail('r1');
    expect(b.run).toEqual(a.run);
    expect(b.timeline).toEqual(a.timeline);
  });
  it('leaves tokens and cost unknown when a call did not report them', async () => {
    await send(s.alpha.scope, [basic[0]!, basic[1]!, { ...basic[1]!, id: '4', attrs: CALL }]);
    const d = await detail('r1');
    expect(d.run).toMatchObject({ input_tokens: 1000, estimated_cost: null, cost_currency: null });
    expect(d.missing).toContain('Token counts for 1 of 2 model calls');
  });
  it('shows an unfinished run as running, then unknown once it goes quiet', async () => {
    await send(s.alpha.scope, [{ id: '9', parent: '1', name: 'agent.run.started', start: T, end: T, attrs: { ...RUN, 'toagis.run.status': 'waiting_model' } }]);
    expect((await detail('r1')).run).toMatchObject({ status: 'waiting_model', ended_at: null, input_tokens: null });
    await db.tenant('acme', (tx) => markQuietRuns(tx, new Date(T + 1_000_000)));
    expect((await detail('r1')).run.status).toBe('waiting_model');
    await db.tenant('acme', (tx) => markQuietRuns(tx, new Date(T + 2_000_000)));
    expect((await detail('r1')).run.status).toBe('unknown');
    await send(s.alpha.scope, basic);
    expect((await detail('r1')).run.status).toBe('succeeded');
  });
  it('understands plain GenAI conventions and links nested agents', async () => {
    await send(s.alpha.scope, [
      { id: 'a', name: 'invoke_agent boss', start: T, end: T + 900, attrs: { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'boss' } },
      { id: 'b', parent: 'a', name: 'invoke_agent helper', start: T + 100, end: T + 800, attrs: { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'helper' }, error: 'boom' },
      { id: 'c', parent: 'b', name: 'chat m1', start: T + 200, end: T + 700, attrs: { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'p', 'gen_ai.request.model': 'm1' } },
    ]);
    const { items } = await db.tenant('acme', (tx) => listRuns(tx, { window, projects: null, limit: 10 }));
    const boss = items.find((i) => i.agent_name === 'boss')!;
    const helper = items.find((i) => i.agent_name === 'helper')!;
    expect(helper).toMatchObject({ model_calls: 1, run: { status: 'failed', parent_run_id: boss.run.id } });
    expect((await detail(boss.run.id)).children.map((c) => c.run.id)).toEqual([helper.run.id]);
  });
});

describe('placement', () => {
  const pod = (uid: string, name: string, namespace: string, at = T - 1000) => ({ kind: 'pod' as const, natural_key: uid, name, status: 'healthy' as const, external_ids: { pod_uid: uid, pod_name: name, namespace }, first_seen_at: new Date(at) });
  const sync = (entities: ReturnType<typeof pod>[]) => db.tenant('acme', (tx) => applySnapshot(tx, 'k', { observed_at: now, entities, edges: [], changes: [], complete_kinds: ['pod'], scope: 'k' }));

  it('uses the pod UID when the trace has one', async () => {
    await send(s.alpha.scope, basic, { 'k8s.pod.uid': 'u1' });
    const e = (await detail('r1')).graph.edges.find((x) => x.relationship_type === 'RUNS_AS')!;
    expect(e).toMatchObject({ confidence: 1, resolution_method: 'direct', valid_from: new Date(T).toISOString(), valid_to: new Date(T + 5000).toISOString() });
    expect(e.evidence_refs).toContain('resource:k8s.pod.uid=u1');
  });
  it('lists every match as a candidate when a pod name is ambiguous', async () => {
    await sync([pod('u1', 'worker-0', 'a'), pod('u2', 'worker-0', 'b')]);
    await send(s.alpha.scope, basic, { 'k8s.pod.name': 'worker-0' });
    const d = await detail('r1');
    expect(d.run.resource_context.resolution).toBe('candidates');
    expect(d.placement.map((p) => p.candidate)).toEqual([true, true]);
    expect(d.graph.edges.filter((e) => e.relationship_type === 'RUNS_AS').map((e) => [e.confidence, e.resolution_method])).toEqual([[0.25, 'heuristic'], [0.25, 'heuristic']]);
  });
  it('resolves a unique name, and retries once the pod becomes known', async () => {
    await send(s.alpha.scope, basic, { 'k8s.pod.name': 'worker-0', 'k8s.namespace.name': 'a' });
    expect((await detail('r1')).run.resource_context.resolution).toBe('unresolved');
    await sync([pod('u1', 'worker-0', 'a'), pod('u2', 'worker-0', 'b')]);
    await db.tenant('acme', (tx) => retryPlacement(tx, now));
    expect((await detail('r1')).run.resource_context.resolution).toBe('resolved');
  });
  it('says so when there is nothing to go on', async () => {
    await send(s.alpha.scope, basic);
    expect(await detail('r1')).toMatchObject({ placement: [], run: { resource_context: { resolution: 'unavailable' } }, missing: expect.arrayContaining(['Pod, container and host identity']) });
  });
  it('closes placements that disappear, but not when the source returns nothing at all', async () => {
    const node = { kind: 'node' as const, natural_key: 'n1', name: 'n1', status: 'healthy' as const };
    const snap = (at: number, pods: ReturnType<typeof pod>[], withNode = true) => db.tenant('acme', (tx) => applySnapshot(tx, 'k', { observed_at: new Date(at), entities: [...(withNode ? [node] : []), ...pods], changes: [], complete_kinds: ['pod', 'node'], scope: 'k',
      edges: pods.map((p) => ({ from: { kind: 'pod' as const, natural_key: p.natural_key }, to: { kind: 'node' as const, natural_key: 'n1' }, type: 'SCHEDULED_ON' as const, valid_from: new Date(T), confidence: 1, resolution_method: 'direct' as const, evidence_refs: [] })) }));
    const open = async () => (await db.tenant('acme', (tx) => tx.query('SELECT valid_to FROM relationships'))).filter((r) => r.valid_to === null).length;
    await snap(T + 1000, [pod('u1', 'p1', 'a')]);
    expect(await open()).toBe(1);
    await snap(T + 2000, [], false);
    expect(await open()).toBe(1);
    await snap(T + 3000, []);
    expect(await open()).toBe(0);
    const { items } = await db.tenant('acme', (tx) => listEntities(tx, { kinds: ['pod'], projects: null, limit: 5, offset: 0, includeTerminated: true }));
    expect(items[0]!.status).toBe('terminated');
  });
});

describe('ingestion boundaries', () => {
  it('refuses a payload that claims another tenant, and records why', async () => {
    const r = await send(s.alpha.scope, [{ ...basic[0]!, attrs: { ...RUN, 'toagis.tenant_id': 'umbrella' } }]);
    expect(r).toMatchObject({ accepted: 0, rejected: 1, message: 'toagis.tenant_id does not match the token (1)' });
    expect(await db.tenant('acme', (tx) => tx.query('SELECT reason FROM dead_letters'))).toHaveLength(1);
  });
  it('does not let one project take over or read another project\'s run', async () => {
    await send(s.alpha.scope, basic);
    await send(s.beta.scope, [{ id: '7', name: 'agent.run', start: T, end: T + 1, attrs: { ...RUN, 'toagis.agent.name': 'Hijack' } }]);
    await send(s.beta.scope, [{ ...basic[0]!, attrs: { ...RUN, 'toagis.agent.name': 'Hijack' } }]);
    expect((await detail('r1')).agent_name).toBe('Agent One');
    await expect(detail('r1', ['beta'])).rejects.toThrow('Run not found');
  });
  it('keeps the same run id in two tenants apart', async () => {
    await send(s.alpha.scope, basic);
    await send(s.foreign.scope, [{ ...basic[0]!, attrs: { ...RUN, 'toagis.agent.name': 'Theirs' } }]);
    expect((await detail('r1')).agent_name).toBe('Agent One');
    expect((await db.tenant('umbrella', (tx) => getRunDetail(tx, 'r1', null, now))).agent_name).toBe('Theirs');
  });
  it('stores no payloads or secrets', async () => {
    await send(s.alpha.scope, [{ ...basic[1]!, attrs: { ...CALL, 'gen_ai.input.messages': 'TOPSECRET', 'gen_ai.output.messages': 'TOPSECRET', 'app.api_key': 'TOPSECRET' }, error: 'failed with password=TOPSECRET' }], { 'service.name': 'x', 'cloud.secret': 'TOPSECRET' });
    await ingestLogs(db, s.alpha.scope, decodeLogs(buf({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: `${T}000000`, traceId: TRACE, body: { stringValue: 'Authorization: Bearer TOPSECRETTOPSECRET' } }, { timeUnixNano: `${T}000000`, body: { stringValue: 'no trace' } }] }] }] }), 'application/json'), now);
    const dump = await db.system(async (tx) => JSON.stringify([await tx.query('SELECT * FROM spans'), await tx.query('SELECT * FROM run_logs'), await tx.query('SELECT * FROM entities'), await tx.query('SELECT * FROM agent_runs')]));
    expect(dump).toContain('[redacted]');
    expect(dump).not.toContain('TOPSECRET');
    expect(dump).not.toContain('no trace');
  });
  it('rejects spans from the future', async () => { expect(await send(s.alpha.scope, [{ ...basic[0]!, start: T + 9e6, end: T + 9e6 }])).toMatchObject({ rejected: 1 }); });
  it('limits one tenant without slowing another', () => {
    const l = new RateLimiter(10, 100);
    expect(l.take('a', 100, 0)).toBe(0);
    expect(l.take('a', 50, 0)).toBeGreaterThan(0);
    expect(l.take('b', 50, 0)).toBe(0);
    expect(l.take('a', 50, 10_000)).toBe(0);
  });
});

it('pages through runs without gaps or repeats', async () => {
  await send(s.alpha.scope, Array.from({ length: 7 }, (_, i) => ({ id: `${i + 1}`, name: 'agent.run', trace: `${i + 1}`.repeat(32), start: T + (i % 3), end: T + 100, attrs: { ...RUN, 'toagis.run.id': `p${i}` } })));
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await db.tenant('acme', (tx) => listRuns(tx, { window, projects: null, limit: 3, ...(cursor ? { cursor } : {}) }));
    seen.push(...page.items.map((i) => i.run.id));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  expect(seen.sort()).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
});

it('connects delegated runs so that impact crosses them', async () => {
  await send(s.alpha.scope, [...basic, { id: '5', parent: '1', name: 'agent.run', start: T + 3000, end: T + 4000, attrs: { 'toagis.run.id': 'child', 'toagis.agent.id': 'a2', 'toagis.agent.name': 'Child', 'toagis.parent_run.id': 'r1' } }]);
  const child = (await detail('child')).entity_id;
  const g = await db.tenant('acme', (tx) => graphQuery(tx, child, window, 'dependents', null));
  expect(g.nodes.map((n) => n.external_ids.run_id)).toEqual(['r1']);
});

it('deletes telemetry past its retention and keeps recent data', async () => {
  await send(s.alpha.scope, basic);
  await applyRetention(db, new Date(T + 10 * 86_400_000));
  expect((await detail('r1')).timeline).toHaveLength(3);
  await applyRetention(db, new Date(T + 20 * 86_400_000));
  expect((await detail('r1')).timeline).toHaveLength(0);
  await applyRetention(db, new Date(T + 100 * 86_400_000));
  await expect(detail('r1')).rejects.toThrow('Run not found');
});
