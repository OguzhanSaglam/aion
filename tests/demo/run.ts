/** One command, no services: in-process PostgreSQL, simulated upstreams, three hours of history and live traffic. */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, Runtime, workerLoop } from '@toagis/core';
import { toOtlpLogs, toOtlpTraces, traffic } from '@toagis/simulator';
import { loadConfig } from '../../apps/api/src/config.ts';
import { replay, setupDemo } from './seed.ts';
import { buildServer } from '../../apps/api/src/server.ts';

const env = { TOAGIS_DATABASE_URL: 'pglite:', TOAGIS_AUTH_MODE: 'dev', TOAGIS_LOG_LEVEL: 'warn', ...process.env };
process.env.TOAGIS_LOG_LEVEL = env.TOAGIS_LOG_LEVEL;
const config = loadConfig(env);
config.webDir ??= join(dirname(fileURLToPath(import.meta.url)), '../../apps/web/dist');
const db = await connect(config.databaseUrl);
const runtime = new Runtime();
const started = Date.now();
const demo = await setupDemo(db, runtime, started);
let shown = -1;
await replay(db, demo, { people: true, onProgress: (p) => { const s = Math.floor(p * 10); if (s > shown) { shown = s; process.stdout.write(`\rReplaying 3 hours of simulated history… ${s * 10}%`); } } });
console.log(`\nReady in ${Math.round((Date.now() - started) / 1000)} s`);

const app = await buildServer({ db, config, runtime });
await app.listen({ host: config.host, port: config.port });
console.log(`Toagis XV console: ${config.publicUrl}  (all data is simulated)`);

const stop = new AbortController();
void workerLoop(db, runtime, stop.signal, (level, msg, extra) => app.log[level](extra ?? {}, msg));
// From here on the traffic arrives like any other: OTLP over HTTP with an ingest token.
let sent = started;
const pending: ReturnType<typeof traffic> = traffic(demo.world, started - 5 * 60_000, started).filter((e) => e.at > started);
const post = (path: string, token: string, body: unknown) => fetch(`http://127.0.0.1:${config.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
const live = setInterval(async () => {
  const now = Date.now();
  pending.push(...traffic(demo.world, sent, now));
  sent = now;
  for (let i = pending.length - 1; i >= 0; i--) {
    const e = pending[i]!;
    if (e.at > now) continue;
    pending.splice(i, 1);
    const token = demo.tokens[e.project]!;
    try { await post('/v1/traces', token, toOtlpTraces(e)); if (e.logs.length) await post('/v1/logs', token, toOtlpLogs(e)); } catch (err) { app.log.error({ err }, 'demo traffic failed'); }
  }
}, 3000);
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, async () => { clearInterval(live); stop.abort(); await app.close(); await demo.upstreams.close(); await db.close(); process.exit(0); });
