import { createHash, randomBytes } from 'node:crypto';
import { AppError, type Db, findOrCreateUser, loadPrincipal, type Principal } from '@aion/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose';
import type { Config } from './config.ts';

const SESSION = 'aion_session';
const FLOW = 'aion_login';
const SESSION_HOURS = 8;

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; end_session_endpoint?: string }

export class Auth {
  readonly #db: Db;
  readonly #c: Config;
  #discovery: Promise<{ d: Discovery; keys: ReturnType<typeof createRemoteJWKSet> }> | null = null;
  constructor(db: Db, c: Config) { this.#db = db; this.#c = c; }

  #provider() {
    this.#discovery ??= (async () => {
      const issuer = this.#c.oidc!.issuer;
      const res = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`OIDC discovery returned ${res.status}`);
      const d = (await res.json()) as Discovery;
      if (d.issuer.replace(/\/$/, '') !== issuer) throw new Error('OIDC issuer mismatch');
      return { d, keys: createRemoteJWKSet(new URL(d.jwks_uri)) };
    })().catch((e) => { this.#discovery = null; throw e; });
    return this.#discovery;
  }

  get #cookie() {
    return { httpOnly: true, sameSite: 'lax' as const, path: '/', secure: this.#c.publicUrl.startsWith('https:') };
  }

  async #startSession(reply: FastifyReply, userId: string) {
    const jwt = await new SignJWT({ typ: 'session' }).setProtectedHeader({ alg: 'HS256' }).setSubject(userId).setIssuedAt().setExpirationTime(`${SESSION_HOURS}h`).sign(this.#c.sessionSecret);
    reply.setCookie(SESSION, jwt, { ...this.#cookie, maxAge: SESSION_HOURS * 3600 });
  }

  /** Browsers use the session cookie. API clients send an access token from the same identity provider. */
  async authenticate(req: FastifyRequest): Promise<Principal> {
    const unauthorized = new AppError(401, 'unauthorized', 'Sign in to continue');
    const header = req.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      if (this.#c.authMode !== 'oidc') throw unauthorized;
      const { d, keys } = await this.#provider();
      try {
        const { payload } = await jwtVerify(header.slice(7), keys, { issuer: d.issuer, audience: this.#c.oidc!.audience, algorithms: ['RS256', 'PS256', 'ES256', 'EdDSA'], requiredClaims: ['sub', 'exp'] });
        return await this.#db.system((tx) => findOrCreateUser(tx, `${d.issuer}|${payload.sub}`, String(payload.name ?? payload.preferred_username ?? payload.sub), typeof payload.email === 'string' ? payload.email : null));
      } catch { throw unauthorized; }
    }
    const cookie = req.cookies[SESSION];
    if (!cookie) throw unauthorized;
    // A cross-site form cannot set this header, and the API sends no CORS headers that would let a script do it.
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-aion-request'] !== '1') throw new AppError(403, 'csrf', 'Missing X-Aion-Request header');
    let userId: string;
    try {
      const { payload } = await jwtVerify(cookie, this.#c.sessionSecret, { algorithms: ['HS256'] });
      if (payload.typ !== 'session' || !payload.sub) throw unauthorized;
      userId = payload.sub;
    } catch { throw unauthorized; }
    const p = await loadPrincipal(this.#db, userId);
    if (!p) throw unauthorized;
    return p;
  }

  routes(app: FastifyInstance): void {
    app.post('/auth/logout', async (_req, reply) => reply.clearCookie(SESSION, this.#cookie).send({ ok: true }));
    if (this.#c.authMode === 'dev') {
      app.get('/auth/dev/users', () => this.#db.system((tx) => tx.query(
        `SELECT u.subject, u.name, jsonb_agg(jsonb_build_object('tenant', t.name, 'role', m.role, 'project', m.project_id) ORDER BY t.name, m.role) AS memberships FROM users u JOIN memberships m ON m.user_id = u.id JOIN tenants t ON t.id = m.tenant_id WHERE u.subject LIKE 'dev|%' GROUP BY u.id ORDER BY u.name`)));
      app.post<{ Body: { subject: string } }>('/auth/dev/login', { schema: { body: { type: 'object', properties: { subject: { type: 'string', pattern: '^dev\\|' } }, required: ['subject'] } } }, async (req, reply) => {
        const [u] = await this.#db.system((tx) => tx.query('SELECT id FROM users WHERE subject = $1', [req.body.subject]));
        if (!u) throw new AppError(404, 'not_found', 'No such development user');
        await this.#startSession(reply, u.id);
        return { ok: true };
      });
      return;
    }
    const oidc = this.#c.oidc!;
    const redirectUri = `${this.#c.publicUrl}/auth/callback`;
    app.get('/auth/login', async (_req, reply) => {
      const { d } = await this.#provider();
      const [state, nonce, verifier] = [0, 1, 2].map(() => randomBytes(32).toString('base64url')) as [string, string, string];
      const flow = await new SignJWT({ typ: 'login', state, nonce, verifier }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('10m').sign(this.#c.sessionSecret);
      reply.setCookie(FLOW, flow, { ...this.#cookie, path: '/auth', maxAge: 600 });
      const url = new URL(d.authorization_endpoint);
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: oidc.clientId, redirect_uri: redirectUri, scope: oidc.scopes, state, nonce, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) url.searchParams.set(k, v);
      return reply.redirect(url.toString());
    });
    app.get<{ Querystring: { code?: string; state?: string } }>('/auth/callback', async (req, reply) => {
      const failed = new AppError(400, 'login_failed', 'Sign-in could not be completed. Start again.');
      reply.clearCookie(FLOW, { ...this.#cookie, path: '/auth' });
      let flow: Record<string, unknown>;
      try { flow = (await jwtVerify(req.cookies[FLOW] ?? '', this.#c.sessionSecret, { algorithms: ['HS256'] })).payload; } catch { throw failed; }
      if (flow.typ !== 'login' || !req.query.code || req.query.state !== flow.state) throw failed;
      const { d, keys } = await this.#provider();
      const body = new URLSearchParams({ grant_type: 'authorization_code', code: req.query.code, redirect_uri: redirectUri, client_id: oidc.clientId, code_verifier: flow.verifier as string });
      if (oidc.clientSecret) body.set('client_secret', oidc.clientSecret);
      const res = await fetch(d.token_endpoint, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      const token = (await res.json().catch(() => ({}))) as { id_token?: string };
      if (!res.ok || !token.id_token) throw failed;
      let claims: Record<string, unknown>;
      try { claims = (await jwtVerify(token.id_token, keys, { issuer: d.issuer, audience: oidc.clientId, algorithms: ['RS256', 'PS256', 'ES256', 'EdDSA'], requiredClaims: ['sub', 'exp'] })).payload; } catch { throw failed; }
      if (claims.nonce !== flow.nonce) throw failed;
      const user = await this.#db.system((tx) => findOrCreateUser(tx, `${d.issuer}|${claims.sub}`, String(claims.name ?? claims.preferred_username ?? claims.sub), typeof claims.email === 'string' ? claims.email : null));
      await this.#startSession(reply, user.userId);
      return reply.redirect('/');
    });
  }
}
