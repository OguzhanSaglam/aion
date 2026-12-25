import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, Runtime, workerLoop } from '@aion/core';
import { loadConfig } from './config.ts';
import { buildServer } from './server.ts';
import { serveMetrics } from './telemetry.ts';

const config = loadConfig();
config.webDir ??= join(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
const db = await connect(config.databaseUrl);
const runtime = Runtime.fromFile(config.configFile);
const app = await buildServer({ db, config, runtime });
if (config.metricsPort) serveMetrics(config.metricsPort);
const stop = new AbortController();
if (config.embeddedWorker) void workerLoop(db, runtime, stop.signal, (level, msg, extra) => app.log[level](extra ?? {}, msg));
await app.listen({ host: config.host, port: config.port });
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, async () => { stop.abort(); await app.close(); await db.close(); process.exit(0); });
