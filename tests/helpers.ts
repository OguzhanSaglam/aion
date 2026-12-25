import { type AdapterInstance, addMember, connect, type Db, issueToken, migrate, resolveIngestToken, Runtime, SecretBox, setupTenant } from '@toagis/core';
import { loadConfig } from '../apps/api/src/config.ts';
import { buildServer } from '../apps/api/src/server.ts';

/** TEST_DATABASE_URL runs the same tests against a PostgreSQL server; each call gets an empty schema. */
export async function freshDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { const db = await connect('pglite:'); await migrate(db); return db; }
  const admin = await connect(url);
  const name = `t_${Math.random().toString(36).slice(2)}`;
  await admin.system((tx) => tx.query(`CREATE SCHEMA ${name}`));
  await admin.close();
  const u = new URL(url);
  u.searchParams.set('options', `-c search_path=${name}`);
  const db = await connect(u.toString());
  await migrate(db);
  return db;
}

export async function twoTenants(db: Db) {
  await setupTenant(db, { id: 'acme', name: 'Acme', pricing: { 'p/m1': { input_per_million: 1, output_per_million: 2, currency: 'USD' } }, projects: [{ id: 'alpha', name: 'Alpha', environments: [{ id: 'alpha-prod', name: 'prod' }] }, { id: 'beta', name: 'Beta', environments: [{ id: 'beta-prod', name: 'prod' }] }] });
  await setupTenant(db, { id: 'umbrella', name: 'Umbrella', projects: [{ id: 'alpha', name: 'Alpha', environments: [{ id: 'alpha-prod', name: 'prod' }] }] });
  const users = { admin: 'admin', operator: 'operator', approver: 'approver', viewer: 'viewer', auditor: 'auditor' } as const;
  for (const role of Object.values(users)) await addMember(db, 'acme', { subject: `dev|${role}`, name: role }, role);
  await addMember(db, 'acme', { subject: 'dev|beta-only', name: 'beta-only' }, 'operator', 'beta');
  await addMember(db, 'umbrella', { subject: 'dev|outsider', name: 'outsider' }, 'admin');
  const token = async (tenantId: string, projectId: string) => { const t = await issueToken(db, { tenantId, projectId, environmentId: `${projectId}-prod` }, 'test'); return { token: t, scope: (await resolveIngestToken(db, t))! }; };
  return { alpha: await token('acme', 'alpha'), beta: await token('acme', 'beta'), foreign: await token('umbrella', 'alpha') };
}

export async function server(db: Db, runtime = new Runtime({ box: new SecretBox('test-secret-key-test-secret-key-00') }), env: Record<string, string> = {}) {
  const config = loadConfig({ TOAGIS_DATABASE_URL: 'unused', TOAGIS_AUTH_MODE: 'dev', ...env });
  const app = await buildServer({ db, runtime, config, logger: false });
  const login = async (user: string) => {
    const res = await app.inject({ method: 'POST', url: '/auth/dev/login', headers: { 'x-toagis-request': '1' }, payload: { subject: `dev|${user}` } });
    if (res.statusCode !== 200) throw new Error(`login failed for ${user}`);
    const cookie = res.cookies.find((c) => c.name === 'toagis_session')!.value;
    return (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, o: { tenant?: string; body?: object; headers?: Record<string, string> } = {}) =>
      app.inject({ method, url, cookies: { toagis_session: cookie }, headers: { 'x-toagis-tenant': o.tenant ?? 'acme', 'x-toagis-request': '1', ...o.headers }, ...(o.body ? { payload: o.body } : {}) });
  };
  return { app, login };
}

type Attr = string | number | boolean;
const kv = (o: Record<string, Attr>) => Object.entries(o).map(([key, v]) => ({ key, value: typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { boolValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } }));
export interface TestSpan { id: string; parent?: string; name: string; start: number; end: number; attrs?: Record<string, Attr>; error?: string; trace?: string }
export const TRACE = 'a'.repeat(32);
const ns = (ms: number) => `${Math.round(ms)}000000`;
/** Short ids such as "1" are padded to valid span ids. */
export const otlp = (spans: TestSpan[], resource: Record<string, Attr> = {}) => ({ resourceSpans: [{ resource: { attributes: kv(resource) }, scopeSpans: [{ spans: spans.map((s) => ({
  traceId: s.trace ?? TRACE, spanId: s.id.padStart(16, '0'), ...(s.parent ? { parentSpanId: s.parent.padStart(16, '0') } : {}), name: s.name, startTimeUnixNano: ns(s.start), endTimeUnixNano: ns(s.end), attributes: kv(s.attrs ?? {}), status: s.error ? { code: 2, message: s.error } : { code: 0 } })) }] }] });
export const buf = (v: unknown) => Buffer.from(JSON.stringify(v));
export const noAdapters: AdapterInstance[] = [];
