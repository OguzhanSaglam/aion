import { connect, Runtime, workerLoop } from '@aion/core';

if (!process.env.AION_DATABASE_URL) throw new Error('AION_DATABASE_URL is required');
const db = await connect(process.env.AION_DATABASE_URL);
const stop = new AbortController();
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => stop.abort());
const log = (level: 'info' | 'error', msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ level, time: new Date().toISOString(), msg, ...extra }));
log('info', 'worker started');
await workerLoop(db, Runtime.fromFile(process.env.AION_CONFIG_FILE), stop.signal, log);
await db.close();
log('info', 'worker stopped');
