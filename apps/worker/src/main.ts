import { connect, Runtime, SecretBox, workerLoop } from '@aion/core';

if (!process.env.AION_DATABASE_URL) throw new Error('AION_DATABASE_URL is required');
if (!process.env.AION_SECRET_KEY) throw new Error('AION_SECRET_KEY is required, with the same value as the API');
const runtime = new Runtime({ box: new SecretBox(process.env.AION_SECRET_KEY), publicUrl: process.env.AION_PUBLIC_URL ?? 'http://localhost:8080' }).loadFile(process.env.AION_CONFIG_FILE);
const db = await connect(process.env.AION_DATABASE_URL);
const stop = new AbortController();
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => stop.abort());
const log = (level: 'info' | 'error', msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ level, time: new Date().toISOString(), msg, ...extra }));
log('info', 'worker started');
await workerLoop(db, runtime, stop.signal, log);
await db.close();
log('info', 'worker stopped');
