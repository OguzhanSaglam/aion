import { applySnapshot, type Db, evaluateAlerts } from '@toagis/core';
import type { MetricsBackend } from '@toagis/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { freshDb, server, twoTenants } from './helpers.ts';

const T = Date.UTC(2026, 0, 1, 10);
let db: Db;
let api: Awaited<ReturnType<Awaited<ReturnType<typeof server>>['login']>>;
let viewer: typeof api;
let close: () => Promise<void>;
let level = 100;
const backend: MetricsBackend = { source: 'test', simulated: false, queryRange: async (_q, from, to, step) => { const points = []; for (let t = +from; t <= +to; t += step * 1000) points.push({ t, v: level }); return [{ labels: {}, points }]; } } as MetricsBackend;
const nodes = (status: 'healthy' | 'critical', at = T) => db.tenant('acme', (tx) => applySnapshot(tx, 'k', { observed_at: new Date(at), edges: [], changes: [], complete_kinds: ['node'], scope: 'k', entities: ['db-1', 'web-1'].map((name) => ({ kind: 'node' as const, natural_key: name, name, status })) }));
const gpus = () => db.tenant('acme', (tx) => applySnapshot(tx, 'g', { observed_at: new Date(T), edges: [], changes: [], complete_kinds: [], scope: 'g', entities: [{ kind: 'gpu_device', natural_key: 'GPU-1', name: 'db-1 / GPU 0', status: 'healthy', external_ids: { gpu_uuid: 'GPU-1' } }] }));
const alerts = () => db.tenant('acme', (tx) => tx.query(`SELECT rule_name, state, value, summary FROM alerts WHERE tenant_id = 'acme' ORDER BY started_at, rule_name`));

beforeAll(async () => { db = await freshDb(); await twoTenants(db); const s = await server(db); api = await s.login('admin'); viewer = await s.login('viewer'); close = async () => { await s.app.close(); await db.close(); }; for (const r of (await api('GET', '/api/v1/alert-rules')).json()) await api('PATCH', `/api/v1/alert-rules/${r.id}`, { body: { enabled: false } }); });
afterAll(() => close());

const create = (body: object) => api('POST', '/api/v1/alert-rules', { body: { severity: 'warning', for_seconds: 0, ...body } });

it('offers only what can be evaluated, and refuses the rest', async () => {
  const o = (await api('GET', '/api/v1/alert-rules/options')).json();
  expect(o.metrics).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'gpu_device', key: 'gpu_power', unit: 'watts' })]));
  for (const bad of [{ name: ' ', type: 'entity_status', kind: 'node' }, { name: 'x', type: 'metric', kind: 'gpu_device', metric: 'nope', op: '>', threshold: 1 }, { name: 'x', type: 'metric', kind: 'gpu_device', metric: 'gpu_power', threshold: 1 }, { name: 'x', type: 'metric', kind: 'gpu_device', metric: 'gpu_power', op: '<' }, { name: 'x', type: 'entity_status', kind: 'agent' }, { name: 'x', type: 'run_failure_rate', threshold: 130 }, { name: 'x', type: 'run_latency', threshold: 1 }, { name: 'x', type: 'run_latency', threshold: 2, window_minutes: 600 }])
    expect([bad, (await create(bad)).statusCode]).toEqual([bad, 400]);
  expect((await viewer('POST', '/api/v1/alert-rules', { body: { name: 'x', severity: 'info', for_seconds: 0, type: 'entity_status', kind: 'node' } })).statusCode).toBe(403);
});
it('watches only the names the rule asks for, and ends the alert when the rule is deleted', async () => {
  const rule = (await create({ name: 'Database node down', type: 'entity_status', kind: 'node', name_contains: 'DB-' })).json();
  expect(rule).toMatchObject({ custom: true, enabled: true, description: expect.stringContaining('DB-') });
  await nodes('critical');
  await evaluateAlerts(db, 'acme', null, new Date(T));
  expect((await alerts()).map((a) => [a.rule_name, a.state, a.summary])).toEqual([['Database node down', 'firing', 'db-1: critical']]);
  expect((await api('DELETE', '/api/v1/alert-rules/node-not-ready')).statusCode).toBe(404);
  expect((await api('DELETE', `/api/v1/alert-rules/${rule.id}`)).statusCode).toBe(200);
  await evaluateAlerts(db, 'acme', null, new Date(T + 1000));
  expect((await alerts())[0]!.state).toBe('resolved');
  expect((await api('GET', '/api/v1/incidents')).json()[0].state).toBe('mitigated');
});
it('ends the alert when a rule is turned off, and does not touch other organizations', async () => {
  await api('PATCH', '/api/v1/alert-rules/node-not-ready', { body: { enabled: true } });
  await evaluateAlerts(db, 'acme', null, new Date(T + 2000));
  expect((await alerts()).filter((a) => a.state === 'firing')).toHaveLength(2);
  await api('PATCH', '/api/v1/alert-rules/node-not-ready', { body: { enabled: false } });
  await evaluateAlerts(db, 'acme', null, new Date(T + 3000));
  expect((await alerts()).filter((a) => a.state === 'firing')).toHaveLength(0);
  expect(await db.tenant('umbrella', (tx) => tx.query('SELECT 1 FROM alert_rules WHERE custom'))).toEqual([]);
});
it('keeps the lowest value of a rule that watches for a low one', async () => {
  await gpus();
  await create({ name: 'GPU idle', type: 'metric', kind: 'gpu_device', metric: 'gpu_utilization', op: '<', threshold: 10 });
  const at = async (v: number, s: number) => { level = v; await evaluateAlerts(db, 'acme', backend, new Date(T + s * 1000)); return (await alerts()).find((a) => a.rule_name === 'GPU idle'); };
  expect(await at(50, 100)).toBeUndefined();
  expect(await at(5, 200)).toMatchObject({ state: 'firing', value: 5 });
  expect(await at(2, 300)).toMatchObject({ value: 2 });
  expect(await at(7, 400)).toMatchObject({ value: 2 });
  expect(await at(60, 700)).toMatchObject({ state: 'resolved' });
});
