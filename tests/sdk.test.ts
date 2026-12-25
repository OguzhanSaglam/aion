import { type Db, getRunDetail, listRuns } from '@toagis/core';
import { run } from '@toagis/sdk';
import { trace } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { freshDb, server, twoTenants } from './helpers.ts';

let db: Db;
let api: Awaited<ReturnType<typeof server>>;
let provider: TracerProvider;
beforeAll(async () => {
  db = await freshDb();
  const s = await twoTenants(db);
  api = await server(db);
  const url = await api.app.listen({ port: 0, host: '127.0.0.1' });
  provider = new TracerProvider({ resource: resourceFromAttributes({ 'k8s.pod.uid': 'pod-9' }), spanProcessors: [new SimpleSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${url}/v1/traces`, headers: { Authorization: `Bearer ${s.alpha.token}` } }) })] });
  trace.setGlobalTracerProvider(provider);
});
afterAll(async () => { await provider.shutdown(); await api.app.close(); await db.close(); });

it('reports runs from the TypeScript SDK through the official protobuf exporter', async () => {
  // Every span is its own concurrent request here, which also covers batches of one trace racing each other.
  await expect(run({ agent: 'boss', version: '2' }, async (r) => {
    await r.step('plan', () => r.modelCall({ provider: 'p', model: 'm1', endpoint: 'llm.svc', port: 80 }, (c) => { c.usage({ inputTokens: 100, outputTokens: 20 }); }));
    await Promise.all(Array.from({ length: 12 }, (_, i) => r.toolCall(`t${i}`, () => undefined)));
    await r.delegate({ agent: 'helper' }, (child) => child.toolCall('x', () => undefined));
    throw new RangeError('gave up');
  })).rejects.toThrow('gave up');
  await provider.forceFlush();
  const now = new Date();
  const { items } = await db.tenant('acme', (tx) => listRuns(tx, { window: { from: new Date(+now - 60_000), to: now }, projects: null, limit: 10 }));
  const boss = items.find((i) => i.agent_name === 'boss')!;
  expect(boss).toMatchObject({ model_calls: 1, tool_calls: 12, run: { status: 'failed', error_type: 'RangeError', input_tokens: 100, output_tokens: 20, estimated_cost: 0.00014 } });
  expect(boss.placement).toHaveLength(1);
  const d = await db.tenant('acme', (tx) => getRunDetail(tx, boss.run.id, null, now));
  expect(d.children.map((c) => [c.agent_name, c.run.status])).toEqual([['helper', 'succeeded']]);
});
