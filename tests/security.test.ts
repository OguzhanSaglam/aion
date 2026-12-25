import { gzipSync } from 'node:zlib';
import { decodeTraces } from '@toagis/adapter-opentelemetry';
import { applySnapshot, audit, decide, type Db, ingestTraces, verifyAudit } from '@toagis/core';
import { ACTION_CATALOG, findAction } from '@toagis/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../apps/api/src/config.ts';
import { buf, freshDb, otlp, server, twoTenants } from './helpers.ts';

let db: Db;
let s: Awaited<ReturnType<typeof twoTenants>>;
let api: Awaited<ReturnType<typeof server>>;
let as: Record<'admin' | 'operator' | 'approver' | 'viewer' | 'auditor' | 'beta-only' | 'outsider', Awaited<ReturnType<typeof api.login>>>;
const now = Date.now();
const run = (id: string, agent: string, trace: string) => otlp([{ id: '1', trace, name: 'agent.run', start: now - 5000, end: now - 1000, attrs: { 'toagis.run.id': id, 'toagis.agent.id': agent, 'toagis.agent.name': agent }, error: 'x' }], { 'k8s.pod.uid': `pod-${id}`, 'k8s.pod.name': `pod-${id}` });
let ids: { workload: string; node: string; alphaRun: string };

beforeAll(async () => {
  db = await freshDb();
  s = await twoTenants(db);
  api = await server(db);
  as = Object.fromEntries(await Promise.all((['admin', 'operator', 'approver', 'viewer', 'auditor', 'beta-only', 'outsider'] as const).map(async (u) => [u, await api.login(u)]))) as typeof as;
  await ingestTraces(db, s.alpha.scope, decodeTraces(buf(run('secret-alpha', 'alpha-agent', 'a'.repeat(32))), 'application/json'));
  await ingestTraces(db, s.beta.scope, decodeTraces(buf(run('open-beta', 'beta-agent', 'b'.repeat(32))), 'application/json'));
  await db.tenant('acme', (tx) => applySnapshot(tx, 'k', { observed_at: new Date(), edges: [], changes: [], complete_kinds: [], scope: 'k', entities: [{ kind: 'workload', natural_key: 'w', name: 'acme-workload', status: 'healthy' }, { kind: 'node', natural_key: 'n', name: 'acme-node', status: 'critical' }] }));
  const e = await db.system((tx) => tx.query(`SELECT id, kind, name FROM entities WHERE tenant_id = 'acme'`));
  ids = { workload: e.find((x) => x.kind === 'workload')!.id, node: e.find((x) => x.kind === 'node')!.id, alphaRun: e.find((x) => x.name === 'secret-alpha')!.id };
});
afterAll(async () => { await api.app.close(); await db.close(); });

const GETS = () => ['/context', '/overview', '/topology', '/runs', '/runs/facets', '/runs/secret-alpha', '/runs/secret-alpha/timeline', '/runs/secret-alpha/metrics', '/agents', '/agents/alpha-agent/runs', '/entities', `/entities/${ids.workload}`, `/entities/${ids.workload}/relationships`, `/entities/${ids.workload}/impact`,
  `/entities/${ids.workload}/impact/export`, `/entities/${ids.workload}/metrics`, '/gpus', '/model-serving', '/incidents', '/incidents/x', '/investigations', '/investigations/x', '/alert-rules', '/policies', '/actions/catalog', '/approvals', '/integrations', '/ingest-tokens', '/audit', '/audit/verify', '/search?q=secret', '/stream', '/settings/members', '/settings/pricing', '/connections', '/channels'];

describe('authentication', () => {
  it('refuses every API route without a session', async () => {
    for (const url of GETS()) expect((await api.app.inject({ url: `/api/v1${url}`, headers: { 'x-toagis-tenant': 'acme' } })).statusCode, url).toBe(401);
  });
  it('refuses a forged session', async () => { expect((await api.app.inject({ url: '/api/v1/me', cookies: { toagis_session: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4IiwidHlwIjoic2Vzc2lvbiJ9.' } })).statusCode).toBe(401); });
  it('needs the anti-CSRF header for writes', async () => { expect((await as.admin('PUT', '/api/v1/settings/read-only', { body: { enabled: false }, headers: { 'x-toagis-request': '0' } })).json()).toMatchObject({ error: { code: 'csrf' } }); });
  it('will not start with unsafe settings in production', () => {
    expect(() => loadConfig({ TOAGIS_DATABASE_URL: 'x', TOAGIS_AUTH_MODE: 'dev', NODE_ENV: 'production' })).toThrow('refused');
    expect(() => loadConfig({ TOAGIS_DATABASE_URL: 'x' })).toThrow('TOAGIS_SECRET_KEY');
    expect(() => loadConfig({ TOAGIS_DATABASE_URL: 'x', TOAGIS_SECRET_KEY: 'short' })).toThrow('32 characters');
    expect(() => loadConfig({ TOAGIS_DATABASE_URL: 'x', TOAGIS_SECRET_KEY: 'k'.repeat(32), NODE_ENV: 'production', TOAGIS_PUBLIC_URL: 'http://toagis.example.com' })).toThrow('must be https');
  });
  it('sends defensive headers', async () => { expect((await api.app.inject({ url: '/healthz' })).headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'content-security-policy': expect.stringContaining("frame-ancestors 'none'") }); });
});

describe('tenant isolation', () => {
  it('refuses every route for a tenant the user does not belong to', async () => {
    for (const url of GETS()) {
      const r = await as.outsider('GET', `/api/v1${url}`, { tenant: 'acme' });
      expect(r.statusCode, url).toBe(403);
      expect(r.body).not.toContain('secret-alpha');
    }
  });
  it('hides foreign ids even inside the user\'s own tenant', async () => {
    for (const url of ['/runs/secret-alpha', `/entities/${ids.workload}`, `/entities/${ids.workload}/impact`, `/entities/${ids.alphaRun}/relationships`]) expect((await as.outsider('GET', `/api/v1${url}`, { tenant: 'umbrella' })).statusCode, url).toBe(404);
    expect((await as.outsider('GET', '/api/v1/search?q=secret', { tenant: 'umbrella' })).json()).toEqual({ entities: [], runs: [] });
    expect((await as.outsider('POST', '/api/v1/investigations', { tenant: 'umbrella', body: { subject_type: 'run', subject_id: 'secret-alpha' } })).statusCode).toBe(404);
  });
  it('is enforced by the database when a query forgets the tenant filter', async () => {
    const [mine] = await db.tenant('umbrella', (tx) => tx.query('SELECT count(*)::int AS n FROM entities'));
    expect(mine!.n).toBe(0);
    await expect(db.tenant('umbrella', (tx) => tx.query(`INSERT INTO outbox (tenant_id, topic) VALUES ('acme', 'x')`))).rejects.toThrow('row-level security');
    expect(await db.tenant('umbrella', (tx) => tx.query(`UPDATE entities SET name = 'owned' RETURNING id`))).toEqual([]);
    await expect(db.tenant('acme', (tx) => tx.query('SELECT token_hash FROM ingest_tokens'))).rejects.toThrow('permission denied');
  });
  it('covers every table that has a tenant column', async () => {
    const rows = await db.system((tx) => tx.query(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND n.nspname = current_schema() AND NOT c.relrowsecurity`));
    expect(rows).toEqual([]);
  });
});

describe('project scope', () => {
  it('limits runs, agents and graph to the member\'s project', async () => {
    const runs = (await as['beta-only']('GET', '/api/v1/runs')).json();
    expect(runs.items.map((r: { run: { id: string } }) => r.run.id)).toEqual(['open-beta']);
    for (const url of ['/runs/secret-alpha', `/entities/${ids.alphaRun}`]) expect((await as['beta-only']('GET', `/api/v1${url}`)).statusCode, url).toBe(404);
    for (const url of ['/agents', '/topology', '/search?q=alpha', '/entities?limit=500', '/overview']) expect((await as['beta-only']('GET', `/api/v1${url}`)).body, url).not.toContain('alpha-agent');
    expect((await as['beta-only']('GET', '/api/v1/context')).json().projects.map((p: { id: string }) => p.id)).toEqual(['beta']);
  });
  it('does not let a project grant act on shared infrastructure', async () => {
    const r = await as['beta-only']('POST', '/api/v1/actions', { body: { action_id: 'kubernetes.workload.scale', target_entity_id: ids.workload, params: { replicas: 2, reason: 'x' }, idempotency_key: 'beta-0001' } });
    expect(r.statusCode).toBe(403);
  });
});

describe('roles', () => {
  const cases = [
    ['viewer', 'PUT', '/settings/read-only', { enabled: false }], ['operator', 'PUT', '/settings/read-only', { enabled: false }], ['viewer', 'PATCH', '/policies/approve-medium-high', { enabled: false }], ['approver', 'POST', '/investigations', { subject_type: 'run', subject_id: 'secret-alpha' }],
    ['viewer', 'POST', '/actions', { action_id: 'incident.annotate', target_entity_id: 'x', params: {}, idempotency_key: '12345678' }], ['operator', 'POST', '/approvals/x/decision', { decision: 'approve' }], ['admin', 'POST', '/approvals/x/decision', { decision: 'approve' }], ['operator', 'POST', '/ingest-tokens', { project_id: 'alpha', environment_id: 'alpha-prod', name: 'x' }],
  ] as const;
  it.each(cases)('%s may not %s %s', async (user, method, url, payload) => { expect((await as[user](method, `/api/v1${url}`, { body: payload })).statusCode).toBe(403); });
  it('keeps the audit trail to auditors, and telemetry away from them', async () => {
    expect((await as.admin('GET', '/api/v1/audit')).statusCode).toBe(403);
    expect((await as.auditor('GET', '/api/v1/audit')).statusCode).toBe(200);
    expect((await as.auditor('GET', '/api/v1/runs')).statusCode).toBe(403);
  });
});

describe('actions and approvals', () => {
  const ask = (user: keyof typeof as, key: string, o: object = {}) => as[user]('POST', '/api/v1/actions', { body: { action_id: 'kubernetes.workload.scale', target_entity_id: ids.workload, params: { replicas: 3, reason: 'queue' }, idempotency_key: key, ...o } });
  const decideOn = (user: keyof typeof as, id: string, decision = 'approve') => as[user]('POST', `/api/v1/approvals/${id}/decision`, { body: { decision } });

  it('has a complete definition for every action and nothing that takes a command', () => {
    for (const a of ACTION_CATALOG) {
      expect(a.dry_run && a.rollback && a.timeout_seconds > 0 && a.required_role && a.input_schema.additionalProperties === false, a.id).toBeTruthy();
      expect(Object.keys(a.input_schema.properties).join()).not.toMatch(/command|script|shell|exec/);
    }
  });
  it('needs approval, records it, and executes nothing', async () => {
    const r = (await ask('operator', 'key-approve')).json();
    expect(r).toMatchObject({ state: 'pending', execution: 'not_available', policy: { outcome: 'require_approval', required_role: 'approver' } });
    expect((await decideOn('approver', r.id)).json()).toMatchObject({ state: 'approved', decided_by: 'dev|approver', execution: 'not_available' });
    expect((await decideOn('approver', r.id, 'reject')).statusCode).toBe(409);
  });
  it('returns the same request for a replayed key and refuses a changed one', async () => {
    const a = (await ask('operator', 'key-replay')).json();
    expect((await ask('operator', 'key-replay')).json().id).toBe(a.id);
    expect((await ask('operator', 'key-replay', { action_id: 'kubernetes.workload.restart', params: { reason: 'x' } })).statusCode).toBe(409);
  });
  it('blocks deciding on your own request, even with both roles, and audits the attempt', async () => {
    await db.system((tx) => tx.query(`INSERT INTO memberships (tenant_id, user_id, role) SELECT 'acme', id, 'approver' FROM users WHERE subject = 'dev|admin'`));
    const r = (await ask('admin', 'key-self')).json();
    expect((await decideOn('admin', r.id)).json()).toMatchObject({ error: { code: 'self_approval' } });
    const log = (await as.auditor('GET', '/api/v1/audit')).json();
    expect(log[0]).toMatchObject({ actor: 'dev|admin', action: 'action.approve', target: r.id, outcome: 'denied' });
    await db.system((tx) => tx.query(`DELETE FROM memberships WHERE role = 'approver' AND user_id = (SELECT id FROM users WHERE subject = 'dev|admin')`));
  });
  it('refuses an expired request', async () => {
    const r = (await ask('operator', 'key-expired')).json();
    await db.system((tx) => tx.query(`UPDATE action_requests SET expires_at = now() - interval '1 minute' WHERE id = $1`, [r.id]));
    expect((await decideOn('approver', r.id)).json()).toMatchObject({ error: { code: 'expired' } });
  });
  it.each([[{ params: { replicas: 3, reason: 'x', command: 'rm -rf /' } }], [{ params: { replicas: 5000, reason: 'x' } }], [{ params: { replicas: '3', reason: 'x' } }], [{ action_id: 'shell.run', params: { command: 'ls' } }]])('refuses invalid input %j', async (o) => { expect((await ask('operator', 'key-invalid', o)).statusCode).toBe(400); });
  it('denies by policy, and medium or high risk needs approval even with every policy off', async () => {
    expect((await ask('operator', 'key-node', { action_id: 'kubernetes.node.cordon', target_entity_id: ids.node, params: { reason: 'x' } })).json()).toMatchObject({ state: 'denied_by_policy' });
    expect(decide(findAction('kubernetes.workload.restart')!, 'workload', []).outcome).toBe('require_approval');
    expect(decide(findAction('kubernetes.workload.restart')!, 'node', []).outcome).toBe('deny');
  });
});

describe('audit trail', () => {
  it('cannot be changed by the application, and shows tampering by anyone else', async () => {
    await db.tenant('acme', (tx) => audit(tx, { actor: 'a', action: 'x', target: 'y', outcome: 'success', detail: { b: 1, a: [2] } }));
    expect(await db.tenant('acme', verifyAudit)).toMatchObject({ valid: true });
    await expect(db.tenant('acme', (tx) => tx.query(`UPDATE audit_events SET actor = 'z'`))).rejects.toThrow('permission denied');
    await expect(db.system((tx) => tx.query('DELETE FROM audit_events'))).rejects.toThrow('append-only');
    await db.system(async (tx) => { await tx.query('ALTER TABLE audit_events DISABLE TRIGGER audit_no_change'); await tx.query(`UPDATE audit_events SET actor = 'z' WHERE tenant_id = 'acme' AND seq = 2`); await tx.query('ALTER TABLE audit_events ENABLE TRIGGER audit_no_change'); });
    expect(await db.tenant('acme', verifyAudit)).toMatchObject({ valid: false, broken_at: 2 });
  });
});

describe('OTLP endpoint', () => {
  const post = (payload: Buffer | string, headers: Record<string, string>) => api.app.inject({ method: 'POST', url: '/v1/traces', payload, headers: { 'content-type': 'application/json', authorization: `Bearer ${s.alpha.token}`, ...headers } });
  it('accepts a valid batch and reports rejects as partial success', async () => {
    const r = await post(JSON.stringify(otlp([{ id: 'zz', name: 'x', start: now, end: now }])), {});
    expect(r.statusCode).toBe(200);
    expect(r.json().partialSuccess.rejectedSpans).toBe('1');
  });
  it.each([['no token', { authorization: '' }], ['a wrong token', { authorization: 'Bearer toagis_ingest_nope' }]])('refuses %s', async (_n, h) => { expect((await post('{}', h)).statusCode).toBe(401); });
  it('stops working when a token is revoked', async () => {
    await db.system((tx) => tx.query(`UPDATE ingest_tokens SET revoked_at = now() WHERE id = $1`, [s.beta.scope.tokenId]));
    expect((await post('{}', { authorization: `Bearer ${s.beta.token}` })).statusCode).toBe(401);
  });
  it('limits the inflated size, not just the compressed one', async () => { expect((await post(gzipSync(Buffer.alloc(20_000_000, 32)), { 'content-encoding': 'gzip' })).statusCode).toBe(413); });
  it('refuses broken bodies and unknown encodings', async () => {
    expect((await post('{', {})).statusCode).toBe(400);
    expect((await post('x', { 'content-encoding': 'gzip' })).statusCode).toBe(400);
    expect((await post('x', { 'content-encoding': 'br' })).statusCode).toBe(415);
  });
  it('does not accept a console session', async () => { expect((await as.admin('POST', '/v1/traces', { body: {} })).statusCode).toBe(401); });
});

it('rejects hostile query input without a server error', async () => {
  for (const url of ['/runs?from=x', '/runs?limit=abc', '/runs?cursor=%00', '/runs?from=2020-01-01&to=2026-01-01', '/audit?before=x', `/entities/${ids.workload}/metrics?keys=nope`]) expect((await as[url.startsWith('/audit') ? 'auditor' : 'admin']('GET', `/api/v1${url}`)).statusCode, url).toBe(400);
  for (const url of ["/runs?search=%27%3B%20DROP%20TABLE%20spans--", '/entities?search=%25_%5C', "/runs?agent=' OR 1=1"]) expect((await as.admin('GET', `/api/v1${encodeURI(decodeURI(url))}`)).statusCode, url).toBe(200);
});
