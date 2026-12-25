import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Db, prepareSetup } from '@toagis/core';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { freshDb, server } from './helpers.ts';

/** A small identity provider: discovery, keys and a token endpoint that checks PKCE. */
let idp: Server;
let issuer: string;
let db: Db;
let api: Awaited<ReturnType<typeof server>>;
let sign: (claims: Record<string, unknown>, o?: { iss?: string; aud?: string }) => Promise<string>;
let nextNonce = '';
const seen: URLSearchParams[] = [];
beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  sign = (claims, o = {}) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(o.iss ?? issuer).setAudience(o.aud ?? 'toagis').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  idp = createServer(async (req, res) => {
    const json = (v: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (req.url === '/.well-known/openid-configuration') return json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
    if (req.url === '/jwks') return json({ keys: [jwk] });
    let raw = '';
    for await (const c of req) raw += c;
    seen.push(new URLSearchParams(raw));
    return json({ id_token: await sign({ sub: 'u1', name: 'Olivia', email: 'olivia@example.com', nonce: nextNonce }) });
  });
  await new Promise<void>((r) => idp.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
  db = await freshDb();
  api = await server(db, undefined, { TOAGIS_AUTH_MODE: 'oidc', TOAGIS_OIDC_ISSUER: issuer, TOAGIS_OIDC_CLIENT_ID: 'toagis', TOAGIS_SECRET_KEY: 'x'.repeat(40) });
});
afterAll(async () => { await api.app.close(); idp.close(); await db.close(); });

async function login(o: { nonce?: string; state?: string } = {}) {
  const start = await api.app.inject({ url: '/auth/login' });
  const to = new URL(start.headers.location as string);
  nextNonce = o.nonce ?? to.searchParams.get('nonce')!;
  const flow = start.cookies.find((c) => c.name === 'toagis_login')!;
  return { to, res: await api.app.inject({ url: `/auth/callback?code=abc&state=${o.state ?? to.searchParams.get('state')}`, cookies: { toagis_login: flow.value } }) };
}

it('signs in with the code flow and PKCE, and lets the first user set the server up', async () => {
  const { to, res } = await login();
  expect(to.searchParams.get('code_challenge_method')).toBe('S256');
  expect(seen.at(-1)!.get('code_verifier')).toHaveLength(43);
  expect(res.statusCode).toBe(302);
  const session = res.cookies.find((c) => c.name === 'toagis_session')!;
  expect(session).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
  const token = (await prepareSetup(db, undefined))!;
  const call = (cookies: Record<string, string>) => api.app.inject({ method: 'POST', url: '/auth/setup', cookies, headers: { 'x-toagis-request': '1' }, payload: { setup_token: token, organization: 'Acme', project: 'P', environment: 'prod' } });
  expect((await call({})).statusCode).toBe(401);
  expect((await call({ toagis_session: session.value })).json()).toEqual({ tenant_id: 'acme' });
  expect((await api.app.inject({ url: '/api/v1/me', cookies: { toagis_session: session.value } })).json()).toMatchObject({ user: { name: 'Olivia', subject: `${issuer}|u1` }, tenants: [{ id: 'acme' }] });
});
it('refuses a wrong state, a replayed nonce and a missing flow cookie', async () => {
  expect((await login({ state: 'forged' })).res.statusCode).toBe(400);
  expect((await login({ nonce: 'old' })).res.statusCode).toBe(400);
  expect((await api.app.inject({ url: '/auth/callback?code=abc&state=x' })).statusCode).toBe(400);
});
it('accepts access tokens for API clients only from this issuer and audience', async () => {
  const me = async (t: string) => (await api.app.inject({ url: '/api/v1/me', headers: { authorization: `Bearer ${t}` } })).statusCode;
  expect(await me(await sign({ sub: 'u1' }))).toBe(200);
  expect(await me(await sign({ sub: 'u1' }, { aud: 'other' }))).toBe(401);
  expect(await me(await sign({ sub: 'u1' }, { iss: 'https://evil.example' }))).toBe(401);
  expect(await me('garbage')).toBe(401);
});
it('does not offer password sign-in', async () => { expect((await api.app.inject({ method: 'POST', url: '/auth/login', headers: { 'x-toagis-request': '1' }, payload: { email: 'a@b.c', password: 'x' } })).statusCode).toBe(404); });
