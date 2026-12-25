import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { decodeLogs, decodeTraces, encodeResponse, OtlpDecodeError } from '@toagis/adapter-opentelemetry';
import { AppError, type Db, ingestLogs, ingestTraces, type IngestResult, LIMITS, type RateLimiter, resolveIngestToken } from '@toagis/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { count, observe } from './telemetry.ts';

const inflate = promisify(gunzip);

/** OTLP/HTTP receiver on the standard paths, so any OpenTelemetry exporter or Collector can send to it. */
export async function otlpRoutes(app: FastifyInstance, o: { db: Db; limiter: RateLimiter }): Promise<void> {
  app.removeAllContentTypeParsers();
  app.addContentTypeParser(['application/x-protobuf', 'application/json'], { parseAs: 'buffer', bodyLimit: LIMITS.maxBodyBytes }, (_req, body, done) => done(null, body));

  const handle = async (req: FastifyRequest, signal: 'traces' | 'logs') => {
    const t0 = performance.now();
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    const scope = await resolveIngestToken(o.db, token);
    if (!scope) throw new AppError(401, 'unauthorized', 'A valid ingest token is required');
    let body = req.body as Buffer;
    const encoding = req.headers['content-encoding'];
    if (encoding === 'gzip') {
      // The limit applies to the inflated size, so a small compressed body cannot expand without bound.
      try { body = await inflate(body, { maxOutputLength: LIMITS.maxBodyBytes }); }
      catch (e) { throw (e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? new AppError(413, 'too_large', 'The decompressed body is too large') : new AppError(400, 'bad_request', 'Invalid gzip body'); }
    } else if (encoding && encoding !== 'identity') throw new AppError(415, 'unsupported_encoding', 'Use gzip or no compression');
    const type = req.headers['content-type'] ?? '';
    let result: IngestResult;
    try {
      const batch = signal === 'traces' ? decodeTraces(body, type) : decodeLogs(body, type);
      if (batch.items.length > LIMITS.maxItemsPerRequest) throw new AppError(413, 'too_large', `At most ${LIMITS.maxItemsPerRequest} items per request`);
      const wait = o.limiter.take(scope.tenantId, batch.items.length);
      if (wait) { count('toagis_ingest_throttled_total', { signal }); throw Object.assign(new AppError(429, 'rate_limited', 'Ingestion rate limit reached'), { retryAfter: wait }); }
      result = signal === 'traces' ? await ingestTraces(o.db, scope, batch as ReturnType<typeof decodeTraces>) : await ingestLogs(o.db, scope, batch as ReturnType<typeof decodeLogs>);
    } catch (e) {
      if (e instanceof OtlpDecodeError) throw new AppError(400, 'bad_request', e.message);
      throw e;
    }
    count('toagis_ingest_items_total', { signal, outcome: 'accepted' }, result.accepted);
    if (result.rejected) count('toagis_ingest_items_total', { signal, outcome: 'rejected' }, result.rejected);
    observe('toagis_ingest_duration_seconds', { signal }, (performance.now() - t0) / 1000);
    return encodeResponse(signal, type, result.rejected, result.message);
  };
  for (const signal of ['traces', 'logs'] as const) {
    app.post(`/v1/${signal}`, async (req, reply) => { const r = await handle(req, signal); return reply.type(r.contentType).send(r.body); });
  }
}
