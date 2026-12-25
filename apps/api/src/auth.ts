import { createHash, randomBytes } from 'node:crypto';
import {
  acceptInvite, AppError, changePassword, completeSetup, createSession, describePasswordReset, endOtherSessions, redeemPasswordReset, type Db, describeInvite, endSession, findOrCreateUser, needsSetup, passwordLogin, type Principal, RateLimiter, type SecretBox, sessionPrincipal, type SetupInput, tooMany,
} from '@toagis/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose';
import type { Config } from './config.ts';

const FLOW = 'toagis_login';
const text = (maxLength: number) => ({ type: 'string', maxLength }) as const;
const body = (properties: Record<string, unknown>, required: string[]) => ({ schema: { body: { type: 'object', properties, required, additionalProperties: false } } });

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; end_session_endpoint?: string }

export class Auth {
  readonly #db: Db;
  readonly #c: Config;
  #discovery: Promise<{ d: Discovery; keys: ReturnType<typeof createRemoteJWKSet> }> | null = null;
  readonly #flowKey: Uint8Array;
  /** Per client address. Slows guessing across many accounts; each account also locks on its own. */
  readonly #attempts = new RateLimiter(20 / 60, 20);
  constructor(db: Db, c: Config, box: SecretBox) { this.#db = db; this.#c = c; this.#flowKey = box.derive('toagis/login-flow/v1'); }

  #throttle(req: FastifyRequest) { if (this.#attempts.take(req.ip, 1)) throw tooMany(); }
  /** The __Host- prefix makes browsers refuse the cookie unless it is Secure and bound to this exact host. */
  get cookieName() { return this.#c.publicUrl.startsWith('https:') ? '__Host-toagis_session' : 'toagis_session'; }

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
    const { token, maxAgeSeconds } = await createSession(this.#db, userId);
    reply.setCookie(this.cookieName, token, { ...this.#cookie, maxAge: maxAgeSeconds });
  }

  /** The signed-in user, or null. For routes that also work before anyone has signed in. */
  async #current(req: FastifyRequest): Promise<Principal | null> {
    const cookie = req.cookies[this.cookieName];
    return cookie ? sessionPrincipal(this.#db, cookie) : null;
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
    const cookie = req.cookies[this.cookieName];
    if (!cookie) throw unauthorized;
    this.#requireSameSite(req);
    const p = await sessionPrincipal(this.#db, cookie);
    if (!p) throw unauthorized;
    return p;
  }

  /** A cross-site form cannot set this header, and the API sends no CORS headers that would let a script do it. */
  #requireSameSite(req: FastifyRequest) {
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-toagis-request'] !== '1') throw new AppError(403, 'csrf', 'Missing X-Toagis-Request header');
  }

  routes(app: FastifyInstance): void {
    app.addHook('onRequest', async (req) => { if (req.url.startsWith('/auth/')) this.#requireSameSite(req); });
    app.get('/auth/state', async (req) => {
      const user = await this.#current(req);
      return { mode: this.#c.authMode, needs_setup: await needsSetup(this.#db), user: user && { name: user.name, subject: user.subject } };
    });
    app.post('/auth/logout', async (req, reply) => {
      const cookie = req.cookies[this.cookieName];
      if (cookie) await endSession(this.#db, cookie);
      return reply.clearCookie(this.cookieName, this.#cookie).send({ ok: true });
    });
    app.post<{ Body: SetupInput }>('/auth/setup', body({ setup_token: text(200), organization: text(100), project: text(100), environment: text(100), name: text(100), email: text(255), password: text(200) }, ['setup_token', 'organization', 'project', 'environment']), async (req, reply) => {
      this.#throttle(req);
      const user = await this.#current(req);
      if (!user && this.#c.authMode === 'oidc') throw new AppError(401, 'unauthorized', 'Sign in with your identity provider first');
      const r = await completeSetup(this.#db, req.body, user);
      if (!user) await this.#startSession(reply, r.userId);
      return { tenant_id: r.tenantId };
    });
    // The token travels in a request body, never in a URL the server would log.
    app.post<{ Body: { token: string } }>('/auth/invite', body({ token: text(200) }, ['token']), async (req) => { this.#throttle(req); return describeInvite(this.#db, req.body.token); });
    app.post<{ Body: { token: string; name?: string; password?: string } }>('/auth/invite/accept', body({ token: text(200), name: text(100), password: text(200) }, ['token']), async (req, reply) => {
      this.#throttle(req);
      const user = await this.#current(req);
      if (!user && this.#c.authMode === 'oidc') throw new AppError(401, 'unauthorized', 'Sign in with your identity provider first');
      const id = await acceptInvite(this.#db, req.body.token, user, req.body.password ? { name: req.body.name ?? '', password: req.body.password } : null);
      if (!user) await this.#startSession(reply, id);
      return { ok: true };
    });
    app.post('/auth/sessions/end-others', async (req) => ({ ended: await endOtherSessions(this.#db, (await this.authenticate(req)).userId, req.cookies[this.cookieName] ?? '') }));
    if (this.#c.authMode === 'local') {
      app.post<{ Body: { token: string } }>('/auth/reset', body({ token: text(200) }, ['token']), async (req) => { this.#throttle(req); return describePasswordReset(this.#db, req.body.token); });
      app.post<{ Body: { token: string; password: string } }>('/auth/reset/complete', body({ token: text(200), password: text(200) }, ['token', 'password']), async (req, reply) => {
        this.#throttle(req);
        await this.#startSession(reply, await redeemPasswordReset(this.#db, req.body.token, req.body.password));
        return { ok: true };
      });
      app.post<{ Body: { email: string; password: string } }>('/auth/login', body({ email: text(255), password: text(200) }, ['email', 'password']), async (req, reply) => {
        this.#throttle(req);
        await this.#startSession(reply, await passwordLogin(this.#db, req.body.email, req.body.password));
        return { ok: true };
      });
      app.post<{ Body: { current: string; next: string } }>('/auth/password', body({ current: text(200), next: text(200) }, ['current', 'next']), async (req) => {
        this.#throttle(req);
        await changePassword(this.#db, await this.authenticate(req), req.body.current, req.body.next, req.cookies[this.cookieName] ?? '');
        return { ok: true };
      });
      return;
    }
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
      const flow = await new SignJWT({ typ: 'login', state, nonce, verifier }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('10m').sign(this.#flowKey);
      reply.setCookie(FLOW, flow, { ...this.#cookie, path: '/auth', maxAge: 600 });
      const url = new URL(d.authorization_endpoint);
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: oidc.clientId, redirect_uri: redirectUri, scope: oidc.scopes, state, nonce, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) url.searchParams.set(k, v);
      return reply.redirect(url.toString());
    });
    app.get<{ Querystring: { code?: string; state?: string } }>('/auth/callback', async (req, reply) => {
      const failed = new AppError(400, 'login_failed', 'Sign-in could not be completed. Start again.');
      reply.clearCookie(FLOW, { ...this.#cookie, path: '/auth' });
      let flow: Record<string, unknown>;
      try { flow = (await jwtVerify(req.cookies[FLOW] ?? '', this.#flowKey, { algorithms: ['HS256'] })).payload; } catch { throw failed; }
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
