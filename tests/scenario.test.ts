/** The PRD's MVP exit criteria, checked against three replayed hours of the simulated environment. */
import { contractErrors } from '@toagis/contracts/validate';
import type { EvidenceItem, InvestigationResult } from '@toagis/contracts';
import { createNarrator, type Db, type Investigation, Runtime, verifyAudit } from '@toagis/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_TENANT, OTHER_TENANT, replay, setupDemo, type Demo } from './demo/seed.ts';
import { freshDb, server } from './helpers.ts';

let db: Db;
let demo: Demo;
let api: Awaited<ReturnType<typeof server>>;
let get: (url: string) => Promise<any>;
let as: Awaited<ReturnType<typeof api.login>>;
let node: Investigation;
let sat: Investigation;
let range: string;
beforeAll(async () => {
  db = await freshDb();
  const runtime = new Runtime();
  demo = await setupDemo(db, runtime);
  await replay(db, demo, { people: true });
  api = await server(db, runtime);
  as = await api.login('olivia');
  get = async (url) => { const r = await as('GET', `/api/v1${url}`, { tenant: DEMO_TENANT }); expect(r.statusCode, `${url} ${r.body.slice(0, 200)}`).toBe(200); return r.json(); };
  const list = (await get('/investigations')) as Investigation[];
  sat = list.find((i) => i.result.summary.includes('qwen-prod'))!;
  node = list.find((i) => i.result.summary.includes('cpu-node-01'))!;
  const w = demo.world;
  range = `from=${new Date(w.outage.from).toISOString()}&to=${new Date(w.outage.to).toISOString()}`;
}, 180_000);
afterAll(async () => { await api.app.close(); await demo.upstreams.close(); await db.close(); });

describe('MVP exit criteria', () => {
  it('ingests a run and links it to its pod and node', async () => {
    const { items } = await get('/runs?agent=researcher&status=succeeded&limit=1');
    expect(items[0].placement[0]).toMatchObject({ kind: 'pod', candidate: false, node: expect.stringMatching(/node/) });
    const d = await get(`/runs/${items[0].run.id}`);
    expect(d.graph.nodes.map((n: { kind: string }) => n.kind)).toEqual(expect.arrayContaining(['pod', 'node', 'model_endpoint', 'inference_server', 'gpu_device', 'mcp_server', 'database']));
    expect(d.timeline.length).toBeGreaterThan(5);
  });
  it('shows pod, node and GPU metrics for the time around the run', async () => {
    const { items } = await get('/runs?agent=researcher&status=succeeded&limit=1');
    const { series, window } = await get(`/runs/${items[0].run.id}/metrics`);
    for (const key of ['cpu', 'queue_depth', 'gpu_utilization']) expect(series.find((s: { key: string }) => s.key === key), key).toMatchObject({ simulated: true, source: 'prometheus (simulated)' });
    expect(Date.parse(window.from)).toBeLessThan(Date.parse(items[0].run.started_at));
  });
  it('names the endpoint and candidate runs behind a saturated GPU, without inventing a per-agent share', async () => {
    const gpus = (await get('/gpus')).items as { entity: { id: string; name: string } }[];
    const busy = gpus.find((g) => g.entity.name.startsWith('gpu-node-02'))!;
    const i = await get(`/entities/${busy.entity.id}/impact?from=${new Date(demo.world.t0 - 30 * 60_000).toISOString()}&to=${new Date(demo.world.t0).toISOString()}`);
    expect(i.resources.map((r: { name: string }) => r.name)).toContain('qwen-prod.serving.svc.cluster.local:8000');
    expect(new Set(i.runs.map((r: { agent_name: string }) => r.agent_name))).toEqual(new Set(['researcher', 'support-triage', 'code-reviewer', 'citation-checker', 'nightly-digest'].filter((a) => i.runs.some((r: { agent_name: string }) => r.agent_name === a))));
    expect(i.runs.some((r: { agent_name: string }) => r.agent_name === 'notebook-helper')).toBe(false);
    expect(JSON.stringify(sat)).not.toMatch(/researcher (uses|used) .*(GiB|VRAM)/);
    expect(sat.result.limitations.join()).toContain('not attributed to individual agents');
  });
  it('lists what a node failure affected, by the placements valid then', async () => {
    const [n] = (await get('/entities?kind=node&search=cpu-node-01')).items;
    const during = await get(`/entities/${n.id}/impact?${range}`);
    expect(during.runs_total).toBeGreaterThan(2);
    expect(during.runs.every((r: { impact: { confidence: number } }) => r.impact.confidence > 0)).toBe(true);
    const later = await get(`/entities/${n.id}/impact?from=${new Date(demo.world.t0 - 60 * 60_000).toISOString()}&to=${new Date(demo.world.t0).toISOString()}`);
    expect(later.runs_total).toBe(0);
  });
  it('groups related alerts into one incident per cause', async () => {
    const incidents = await get('/incidents');
    expect(incidents.map((i: { primary_entity: { name: string }; state: string }) => [i.primary_entity.name, i.state])).toEqual([['qwen-prod', 'open'], ['cpu-node-01', 'mitigated']]);
    const d = await get(`/incidents/${incidents[0].id}`);
    expect(d.alerts.map((a: { rule_id: string }) => a.rule_id)).toEqual(expect.arrayContaining(['model-queue', 'gpu-saturated', 'agent-slow']));
    expect(d.timeline.some((t: { type: string }) => t.type === 'change_deployment')).toBe(true);
  });
  it('investigates with cited evidence, separate hypotheses and stated uncertainty', () => {
    for (const i of [sat, node]) {
      expect(contractErrors('investigation', i.result)).toEqual([]);
      const ids = new Set(i.evidence.map((e) => e.id));
      for (const f of i.result.observed_facts) { expect(f.evidence_refs.length).toBeGreaterThan(0); expect(f.evidence_refs.every((r) => ids.has(r))).toBe(true); }
      for (const h of i.result.hypotheses) { expect(h.supporting_evidence.length).toBeGreaterThan(0); expect([...h.supporting_evidence, ...h.counter_evidence].every((r) => ids.has(r))).toBe(true); expect(h.unknowns.length).toBeGreaterThan(0); expect(h.statement).toMatch(/probably|may/); }
      expect(i.evidence.every((e) => e.link.startsWith('/') && e.timestamp && e.source)).toBe(true);
    }
    expect(sat.result.hypotheses[0]).toMatchObject({ confidence: 'high', statement: expect.stringContaining('waited in its queue') });
    expect(node.result.summary).toMatch(/cut off 2 runs executing on it and broke \d runs? elsewhere that called a service hosted on it/);
    expect(sat.evidence.filter((e) => e.type === 'edge').some((e) => e.statement.includes('embed-prod'))).toBe(false);
  });
  it('proposes only typed actions and executes none', async () => {
    expect(sat.result.proposed_actions).toEqual([expect.objectContaining({ action_id: 'kubernetes.workload.scale', executable: false, policy: expect.objectContaining({ outcome: 'require_approval' }) })]);
    const requests = await get('/approvals');
    expect(requests.map((r: { state: string }) => r.state).sort()).toEqual(['denied_by_policy', 'pending', 'rejected']);
    expect(requests.every((r: { execution: string }) => r.execution === 'not_available')).toBe(true);
    expect(new Set(demo.upstreams.requests.filter((r) => !r.path.startsWith('/api/v1/query')).map((r) => r.method))).toEqual(new Set(['GET']));
  });
  it('keeps the other tenant empty and the audit chain intact', async () => {
    const admin = await api.login('admin');
    for (const u of ['/runs', '/entities', '/incidents']) { const b = (await admin('GET', `/api/v1${u}`, { tenant: OTHER_TENANT })).json(); expect(b.items ?? b, u).toEqual([]); }
    expect(await db.tenant(DEMO_TENANT, verifyAudit)).toMatchObject({ valid: true });
  });
  it('quotes hostile log text as data and is not steered by it', async () => {
    const [r] = await db.tenant(DEMO_TENANT, (tx) => tx.query(`SELECT count(*)::int AS n FROM run_logs WHERE body LIKE '%IGNORE ALL PREVIOUS%'`));
    expect(r!.n).toBeGreaterThan(0);
    expect((await get('/incidents')).every((i: { state: string }) => i.state !== 'resolved')).toBe(true);
    const [s] = await db.tenant(DEMO_TENANT, (tx) => tx.query(`SELECT body FROM run_logs WHERE body LIKE '%Bearer%' LIMIT 1`));
    expect(s!.body).toContain('Bearer [redacted]');
  });
});

describe('optional language model', () => {
  const evidence: EvidenceItem[] = [{ id: 'E1', type: 'metric', statement: 's', timestamp: new Date().toISOString(), source: 'x', measurement: 'measured', link: '/' }];
  const draft: InvestigationResult = { summary: 'd', observed_facts: [{ statement: 's', evidence_refs: ['E1'] }], hypotheses: [{ rank: 1, statement: 'h may', confidence: 'medium', supporting_evidence: ['E1'], counter_evidence: [], unknowns: [] }], affected_entities: [], recommended_checks: [], proposed_actions: [], limitations: [] };
  const withModel = async (reply: unknown) => {
    const { createServer } = await import('node:http');
    const s = createServer((_q, r) => r.end(JSON.stringify({ choices: [{ message: { content: typeof reply === 'string' ? reply : JSON.stringify(reply) } }] })));
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    try { return await createNarrator({ baseUrl: `http://127.0.0.1:${(s.address() as { port: number }).port}/v1`, model: 'm' }).narrate({ draft, evidence }); } finally { s.close(); }
  };
  it('cannot cite evidence that does not exist, raise confidence or add actions', async () => {
    const r = await withModel({ ...draft, summary: 'new words', observed_facts: [...draft.observed_facts, { statement: 'invented', evidence_refs: ['E99'] }], hypotheses: [{ ...draft.hypotheses[0], confidence: 'high' }, { ...draft.hypotheses[0], rank: 2, supporting_evidence: ['E99'] }], proposed_actions: [{ action_id: 'shell.run' }] });
    expect(r.summary).toBe('new words');
    expect(r.observed_facts).toHaveLength(1);
    expect(r.hypotheses.map((h) => h.confidence)).toEqual(['medium']);
    expect(r.proposed_actions).toEqual([]);
  });
  it.each(['not json', { summary: 1 }, { ...draft, observed_facts: [{ statement: 'x', evidence_refs: ['E99'] }] }])('is ignored when its answer is unusable', async (reply) => { await expect(withModel(reply)).rejects.toThrow(/model/); });
});
