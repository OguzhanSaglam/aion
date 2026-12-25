import { existsSync } from 'node:fs';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { AppError, type Db, RateLimiter, type Runtime, SecretBox } from '@toagis/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { Auth } from './auth.ts';
import type { Config } from './config.ts';
import { otlpRoutes } from './otlp.ts';
import { apiRoutes } from './routes.ts';
import { observe } from './telemetry.ts';

export async function buildServer(o: { db: Db; config: Config; runtime: Runtime; logger?: boolean; limiter?: RateLimiter }): Promise<FastifyInstance> {
  const { db, config, runtime } = o;
  const app = Fastify({
    bodyLimit: 256 * 1024, trustProxy: config.trustProxy ?? false,
    logger: o.logger === false ? false : { level: process.env.TOAGIS_LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
  });
  await app.register(cookie);
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer').header('x-frame-options', 'DENY')
      .header('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (config.publicUrl.startsWith('https:')) reply.header('strict-transport-security', 'max-age=31536000');
  });
  app.addHook('onResponse', async (req, reply) => {
    if (req.routeOptions.url) observe('toagis_http_request_duration_seconds', { method: req.method, route: req.routeOptions.url, status: `${Math.floor(reply.statusCode / 100)}xx` }, reply.elapsedTime / 1000);
  });
  app.setErrorHandler((err, req, reply) => {
    const e = err as Error & { validation?: unknown; statusCode?: number };
    if (e instanceof AppError) {
      const { retryAfter } = err as { retryAfter?: number };
      if (retryAfter) reply.header('retry-after', String(retryAfter));
      return reply.code(e.status).send({ error: { code: e.code, message: e.message } });
    }
    if (e.validation || (e.statusCode && e.statusCode >= 400 && e.statusCode < 500)) return reply.code(e.statusCode ?? 400).send({ error: { code: 'bad_request', message: e.message } });
    req.log.error({ err: e }, 'request failed');
    // Lock timeouts, deadlocks and a restarting database pass. 503 makes OTLP senders keep the batch and retry.
    if (['57014', '40P01', '40001', '53300', '57P01', '57P03', 'ECONNREFUSED', 'ECONNRESET'].includes((err as { code?: string }).code ?? '')) return reply.code(503).header('retry-after', '5').send({ error: { code: 'busy', message: 'The server is busy. Try again in a moment.' } });
    return reply.code(500).send({ error: { code: 'internal', message: 'Something went wrong on the server. The details are in its log.' } });
  });

  const box = runtime.box ?? new SecretBox(config.secretKey);
  const auth = new Auth(db, config, box);
  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_req, reply) => { try { await db.system((tx) => tx.query('SELECT 1')); return { status: 'ready' }; } catch { return reply.code(503).send({ status: 'database unavailable' }); } });
  auth.routes(app);
  await app.register(otlpRoutes, { db, limiter: o.limiter ?? new RateLimiter() });
  await app.register(apiRoutes, { prefix: '/api/v1', db, auth, runtime, box, publicUrl: config.publicUrl, authMode: config.authMode });

  if (config.webDir && existsSync(config.webDir)) {
    await app.register(fastifyStatic, { root: config.webDir, setHeaders: (res, path) => { res.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'); } });
    app.setNotFoundHandler((req, reply) => (req.method === 'GET' && !/^\/(api|auth|v1|assets)\//.test(req.url) ? reply.sendFile('index.html') : reply.code(404).send({ error: { code: 'not_found', message: 'Not found' } })));
  } else app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'not_found', message: 'Not found' } }));
  return app;
}
