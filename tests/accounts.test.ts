import { completeSetup, connect, type Db, hashPassword, migrate, prepareSetup, Runtime, SecretBox, verifyAudit, verifyPassword } from '@toagis/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../apps/api/src/config.ts';
import { buildServer } from '../apps/api/src/server.ts';
import { freshDb } from './helpers.ts';

const PASSWORD = 'correct horse battery';
let db: Db;
let app: Awaited<ReturnType<typeof buildServer>>;
let setupToken: string;
type Client = { cookie: string; call: (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: object) => Promise<{ status: number; body: any }> };
let ip = 0;
const client = (cookie = ''): Client => {
  const remoteAddress = `10.0.0.${++ip}`;
  const c: Client = { cookie, call: async (method, url, body) => {
    const r = await app.inject({ method, url, remoteAddress, headers: { 'x-toagis-tenant': 'ornek-as', 'x-toagis-request': '1' }, ...(c.cookie ? { cookies: { toagis_session: c.cookie } } : {}), ...(body ? { payload: body } : {}) });
    const set = r.cookies.find((x) => x.name === 'toagis_session');
    if (set) c.cookie = set.value;
    return { status: r.statusCode, body: r.body ? r.json() : null };
  } };
  return c;
};
const owner = client();

beforeAll(async () => {
  db = await freshDb();
  setupToken = (await prepareSetup(db, undefined))!;
  app = await buildServer({ db, runtime: new Runtime({ box: new SecretBox('k'.repeat(40)) }), logger: false, config: loadConfig({ TOAGIS_DATABASE_URL: 'unused', TOAGIS_SECRET_KEY: 'k'.repeat(40) }) });
});
afterAll(async () => { await app.close(); await db.close(); });
const setup = (o: object = {}) => ({ setup_token: setupToken, organization: 'Örnek A.Ş.', project: 'Asistan', environment: 'production', name: 'Ada', email: 'Ada@Example.com', password: PASSWORD, ...o });

describe('first run', () => {
  it('cannot be claimed without the setup token, or with a weak password', async () => {
    expect((await client().call('GET', '/auth/state')).body).toMatchObject({ mode: 'local', needs_setup: true, user: null });
    expect((await client().call('POST', '/auth/setup', setup({ setup_token: 'guess' }))).status).toBe(403);
    expect((await client().call('POST', '/auth/setup', setup({ password: 'short' }))).status).toBe(400);
    expect((await client().call('POST', '/auth/setup', setup({ password: 'aaaaaaaaaaaaaaa' }))).status).toBe(400);
  });
  it('creates the organization and signs the owner in', async () => {
    expect((await owner.call('POST', '/auth/setup', setup())).body).toEqual({ tenant_id: 'ornek-a-s' });
  });
  it('can only happen once', async () => {
    expect((await client().call('POST', '/auth/setup', setup({ email: 'b@example.com' }))).status).toBe(409);
    expect(await prepareSetup(db, undefined)).toBeNull();
    await expect(completeSetup(db, setup() as never, null)).rejects.toThrow('already set up');
  });
});

describe('signing in', () => {
  it('stores no plain password and takes the same path for unknown accounts', async () => {
    const [u] = await db.system((tx) => tx.query(`SELECT password_hash FROM users WHERE email = 'ada@example.com'`));
    expect(u!.password_hash).toMatch(/^scrypt\$65536\$/);
    const hash = await hashPassword('x');
    expect([await verifyPassword('x', hash), await verifyPassword('y', hash), await verifyPassword('', null)]).toEqual([true, false, false]);
    const a = await client().call('POST', '/auth/login', { email: 'ada@example.com', password: 'wrong' });
    const b = await client().call('POST', '/auth/login', { email: 'nobody@example.com', password: 'wrong' });
    expect([a.status, a.body]).toEqual([b.status, b.body]);
  });
  it('ends the session on the server when signing out', async () => {
    const c = client();
    expect((await c.call('POST', '/auth/login', { email: ' ADA@example.com', password: PASSWORD })).status).toBe(200);
    const stolen = c.cookie;
    expect((await c.call('GET', '/api/v1/me')).body.user.name).toBe('Ada');
    await c.call('POST', '/auth/logout');
    expect((await client(stolen).call('GET', '/api/v1/me')).status).toBe(401);
  });
  it('signs other devices out when the password changes', async () => {
    const [a, b] = [client(), client()];
    for (const c of [a, b]) await c.call('POST', '/auth/login', { email: 'ada@example.com', password: PASSWORD });
    expect((await a.call('POST', '/auth/password', { current: 'nope', next: 'a brand new password' })).status).toBe(403);
    expect((await a.call('POST', '/auth/password', { current: PASSWORD, next: 'a brand new password' })).status).toBe(200);
    expect((await a.call('GET', '/api/v1/me')).status).toBe(200);
    expect((await b.call('GET', '/api/v1/me')).status).toBe(401);
    await a.call('POST', '/auth/password', { current: 'a brand new password', next: PASSWORD });
    owner.cookie = a.cookie;
  });
  it('locks an account after repeated failures and throttles one address', async () => {
    for (let i = 0; i < 8; i++) await client().call('POST', '/auth/login', { email: 'ada@example.com', password: 'wrong' });
    expect((await client().call('POST', '/auth/login', { email: 'ada@example.com', password: PASSWORD })).status).toBe(429);
    await db.system((tx) => tx.query('UPDATE users SET locked_until = NULL, failed_logins = 0'));
    const noisy = client();
    const codes: number[] = [];
    for (let i = 0; i < 25; i++) codes.push((await noisy.call('POST', '/auth/invite', { token: 'x' })).status);
    expect(codes.at(-1)).toBe(429);
  });
});

describe('members and invitations', () => {
  const api = (c: Client) => (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: object) => c.call(method, `/api/v1${url}${url.includes('?') ? '&' : '?'}`, body);
  const asTenant = async (c: Client, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const r = await app.inject({ method, url: `/api/v1${url}`, headers: { 'x-toagis-tenant': 'ornek-a-s', 'x-toagis-request': '1' }, cookies: { toagis_session: c.cookie }, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() as any };
  };
  it('lets an invited person join once, with exactly the invited role', async () => {
    void api;
    const { body } = await asTenant(owner, 'POST', '/settings/invites', { email: 'mert@example.com', role: 'viewer', project_id: null });
    const token = new URL(body.link).hash.slice(1);
    const mert = client();
    expect((await mert.call('POST', '/auth/invite', { token })).body).toMatchObject({ organization: 'Örnek A.Ş.', email: 'mert@example.com', role: 'viewer' });
    expect((await owner.call('POST', '/auth/invite/accept', { token })).body.error.code).toBe('wrong_account');
    expect((await mert.call('POST', '/auth/invite/accept', { token, name: 'Mert', password: 'another good secret' })).status).toBe(200);
    expect((await client().call('POST', '/auth/invite/accept', { token, name: 'X', password: 'another good secret' })).status).toBe(404);
    expect((await asTenant(mert, 'GET', '/runs')).status).toBe(200);
    expect((await asTenant(mert, 'GET', '/settings/members')).status).toBe(403);
    // Removal applies to the session that is already open.
    const { members } = (await asTenant(owner, 'GET', '/settings/members')).body;
    await asTenant(owner, 'PUT', `/settings/members/${members.find((m: { name: string }) => m.name === 'Mert').id}`, { grants: [] });
    expect((await asTenant(mert, 'GET', '/runs')).status).toBe(403);
  });
  it('always keeps one admin', async () => {
    const { members } = (await asTenant(owner, 'GET', '/settings/members')).body;
    expect((await asTenant(owner, 'PUT', `/settings/members/${members[0].id}`, { grants: [{ role: 'viewer', project_id: null }] })).body.error.code).toBe('last_admin');
    expect((await asTenant(owner, 'GET', '/settings/members')).status).toBe(200);
  });
  it('manages projects, tokens and rules, and audits all of it', async () => {
    expect((await asTenant(owner, 'POST', '/settings/projects', { name: 'Destek', environment: 'prod' })).body).toEqual({ id: 'destek' });
    expect((await asTenant(owner, 'POST', '/settings/projects', { name: 'Destek', environment: 'prod' })).status).toBe(409);
    expect((await asTenant(owner, 'POST', '/ingest-tokens', { name: 'collector', project_id: 'destek', environment_id: 'destek-prod' })).body.token).toMatch(/^toagis_ingest_/);
    const [t] = (await asTenant(owner, 'GET', '/ingest-tokens')).body;
    expect((await asTenant(owner, 'DELETE', `/ingest-tokens/${t.id}`)).status).toBe(200);
    expect((await asTenant(owner, 'PATCH', '/alert-rules/gpu-saturated', { threshold: 90, for_seconds: 600 })).body).toMatchObject({ for_seconds: 600, condition: { threshold: 90, metric: 'gpu_utilization' } });
    expect((await asTenant(owner, 'PATCH', '/alert-rules/node-not-ready', { threshold: 90 })).status).toBe(400);
    const log = (await asTenant(owner, 'GET', '/audit')).body.map((e: { action: string }) => e.action);
    expect(log).toEqual(expect.arrayContaining(['organization.create', 'member.invite', 'member.join', 'member.remove', 'project.create', 'ingest_token.create', 'ingest_token.revoke', 'alert_rule.update']));
    expect(await db.tenant('ornek-a-s', verifyAudit)).toMatchObject({ valid: true });
  });
});

describe('account recovery', () => {
  const as = async (c: Client, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => { const r = await app.inject({ method, url: `/api/v1${url}`, headers: { 'x-toagis-tenant': 'ornek-a-s', 'x-toagis-request': '1' }, cookies: { toagis_session: c.cookie }, ...(payload ? { payload } : {}) }); return { status: r.statusCode, body: r.json() as any }; };
  const member = client();
  let id: string;
  beforeAll(async () => {
    const token = new URL((await as(owner, 'POST', '/settings/invites', { email: 'deniz@example.com', role: 'operator', project_id: null })).body.link).hash.slice(1);
    await member.call('POST', '/auth/invite/accept', { token, name: 'Deniz', password: 'the first password' });
    id = (await as(owner, 'GET', '/settings/members')).body.members.find((m: { name: string }) => m.name === 'Deniz').id;
  });
  it('lets an admin issue a link that works once, only for its owner, and ends open sessions', async () => {
    expect((await as(member, 'POST', `/settings/members/${id}/reset-link`)).status).toBe(403);
    const old = new URL((await as(owner, 'POST', `/settings/members/${id}/reset-link`)).body.link).hash.slice(1);
    const link = new URL((await as(owner, 'POST', `/settings/members/${id}/reset-link`)).body.link);
    expect(link.pathname).toBe('/reset');
    const token = link.hash.slice(1);
    const c = client();
    expect((await c.call('POST', '/auth/reset', { token: old })).status).toBe(404);
    expect((await c.call('POST', '/auth/reset', { token })).body).toEqual({ email: 'deniz@example.com' });
    expect((await c.call('POST', '/auth/reset/complete', { token, password: 'short' })).status).toBe(400);
    expect((await c.call('POST', '/auth/reset/complete', { token, password: 'the second password' })).status).toBe(200);
    expect((await c.call('GET', '/api/v1/me')).body.user.name).toBe('Deniz');
    expect((await member.call('GET', '/api/v1/me')).status).toBe(401);
    expect((await client().call('POST', '/auth/reset/complete', { token, password: 'a third password' })).status).toBe(404);
    expect((await client().call('POST', '/auth/login', { email: 'deniz@example.com', password: 'the first password' })).status).toBe(401);
    member.cookie = c.cookie;
  });
  it('gives no organization a way into an account it shares with another', async () => {
    const { link } = (await as(owner, 'POST', `/settings/members/${id}/reset-link`)).body;
    await db.system((tx) => tx.query(`INSERT INTO tenants (id, name) VALUES ('other', 'Other')`));
    await db.system((tx) => tx.query(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ('other', $1, 'admin')`, [id]));
    expect((await as(owner, 'POST', `/settings/members/${id}/reset-link`)).body.error.code).toBe('shared_account');
    expect((await client().call('POST', '/auth/reset/complete', { token: new URL(link).hash.slice(1), password: 'a third password' })).status).toBe(404);
    expect((await as(owner, 'POST', '/settings/members/00000000-0000-0000-0000-000000000000/reset-link')).status).toBe(404);
  });
  it('signs out other devices and keeps this one', async () => {
    const [a, b] = [client(), client()];
    for (const c of [a, b]) await c.call('POST', '/auth/login', { email: 'deniz@example.com', password: 'the second password' });
    expect((await a.call('POST', '/auth/sessions/end-others')).body.ended).toBeGreaterThanOrEqual(1);
    expect([(await a.call('GET', '/api/v1/me')).status, (await b.call('GET', '/api/v1/me')).status]).toEqual([200, 401]);
    expect((await client().call('POST', '/auth/sessions/end-others')).status).toBe(401);
  });
  it('exports the audit log in order with hashes, to those who may read it', async () => {
    const get = (c: Client) => app.inject({ method: 'GET', url: '/api/v1/audit/export?tenant=ornek-a-s', cookies: { toagis_session: c.cookie } });
    const r = await get(owner);
    const lines = r.body.trim().split('\n').map((l) => JSON.parse(l) as { seq: number; hash: string; prev_hash: string; action: string });
    expect(lines.every((l, i) => l.seq === i + 1 && (i === 0 || l.prev_hash === lines[i - 1]!.hash))).toBe(true);
    expect(lines.at(-1)!.action).toBe('audit.export');
    member.cookie = (await (async () => { const c = client(); await c.call('POST', '/auth/login', { email: 'deniz@example.com', password: 'the second password' }); return c; })()).cookie;
    expect((await get(member)).statusCode).toBe(403);
  });
});

it('keeps data and applies migrations once across restarts', async () => {
  const mem = await connect('pglite:');
  expect(await migrate(mem)).toEqual(['001_init.sql', '002_accounts_connections.sql', '003_custom_rules_password_resets.sql']);
  expect(await migrate(mem)).toEqual([]);
  await mem.close();
});
