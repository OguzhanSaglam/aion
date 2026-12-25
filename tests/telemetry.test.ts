import { categorize, decodeLogs, decodeTraces, encodeResponse, normalizeSpan, redactAttributes, redactText } from '@toagis/adapter-opentelemetry';
import { latencyBreakdown } from '@toagis/core';
import type { TimelineItem } from '@toagis/contracts';
import { ProtobufTraceSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { TracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';
import { buf, otlp } from './helpers.ts';

const span = (name: string, attributes: Record<string, string | number> = {}) => ({ traceId: '', spanId: '', parentSpanId: null, name, startMs: 0, endMs: 1, attributes, status: 'ok' as const, statusMessage: null, resource: {}, scope: null });

describe('OTLP decoding', () => {
  it('reads protobuf produced by the official OpenTelemetry SDK', () => {
    const memory = new InMemorySpanExporter();
    const provider = new TracerProvider({ resource: resourceFromAttributes({ 'k8s.pod.uid': 'pod-1' }), spanProcessors: [new SimpleSpanProcessor({ exporter: memory })] });
    const s = provider.getTracer('t').startSpan('agent.run', { startTime: 1_700_000_000_000, attributes: { 'toagis.run.id': 'r1', 'gen_ai.usage.input_tokens': 42 } });
    s.end(1_700_000_001_500);
    const sent = memory.getFinishedSpans();
    const { items, rejected } = decodeTraces(Buffer.from(ProtobufTraceSerializer.serializeRequest(sent)!), 'application/x-protobuf');
    expect(rejected).toEqual([]);
    expect(items[0]).toMatchObject({ traceId: sent[0]!.spanContext().traceId, spanId: sent[0]!.spanContext().spanId, name: 'agent.run', startMs: 1_700_000_000_000, endMs: 1_700_000_001_500, resource: { 'k8s.pod.uid': 'pod-1' }, attributes: { 'toagis.run.id': 'r1', 'gen_ai.usage.input_tokens': 42 } });
  });
  it('rejects bad items without failing the batch', () => {
    const good = { id: '1', name: 'ok', start: 1000, end: 2000 };
    const r = decodeTraces(buf(otlp([good, { ...good, id: 'zz' }, { ...good, id: '3', start: 3000 }])), 'application/json');
    expect(r.items).toHaveLength(1);
    expect(r.rejected.map((x) => x.reason)).toEqual(['invalid trace_id or span_id', 'invalid span timestamps']);
  });
  it.each(['null', '[]', '{"resourceSpans":5}', '{"resourceSpans":[null,{"scopeSpans":[{"spans":[7,null]}]}]}'])('does not crash on %s', (raw) => {
    expect(decodeTraces(Buffer.from(raw), 'application/json').items).toEqual([]);
    expect(decodeLogs(Buffer.from(raw), 'application/json').items).toEqual([]);
  });
  it('refuses bodies that are not OTLP', () => {
    expect(() => decodeTraces(Buffer.from('nope'), 'application/json')).toThrow('not valid JSON');
    expect(() => decodeTraces(Buffer.from([0xff, 0xff, 0xff]), 'application/x-protobuf')).toThrow('protobuf');
  });
  it('answers partial success in the encoding it was asked in', () => {
    expect(JSON.parse(encodeResponse('traces', 'application/json', 2, 'why').body.toString())).toEqual({ partialSuccess: { rejectedSpans: '2', errorMessage: 'why' } });
    expect(encodeResponse('traces', 'application/x-protobuf', 0, '').body).toHaveLength(0);
  });
});

describe('semantic conventions', () => {
  it.each([
    ['agent.run', {}, 'run'], ['invoke_agent planner', { 'gen_ai.operation.name': 'invoke_agent' }, 'run'], ['chat m', { 'gen_ai.operation.name': 'chat' }, 'model'], ['execute_tool x', { 'gen_ai.operation.name': 'execute_tool' }, 'tool'],
    ['tools/call x', { 'mcp.method.name': 'tools/call' }, 'mcp'], ['legacy', { 'gen_ai.system': 'openai', 'gen_ai.request.model': 'm' }, 'model'], ['GET /', { 'http.request.method': 'GET' }, 'other'],
  ])('%s is categorized', (name, attrs, category) => { expect(categorize(span(name, attrs as Record<string, string>))).toBe(category); });
  it('keeps missing token counts unknown instead of zero', () => {
    expect(normalizeSpan(span('chat', { 'gen_ai.operation.name': 'chat' }))).toMatchObject({ inputTokens: null, outputTokens: null, ttftMs: null, queueWaitMs: null });
  });
  it('converts time to first chunk from seconds', () => { expect(normalizeSpan(span('gen_ai.request', { 'gen_ai.response.time_to_first_chunk': 0.5 })).ttftMs).toBe(500); });
});

describe('redaction', () => {
  it('drops prompt, response and tool payloads', () => {
    const { attributes, dropped } = redactAttributes({ 'gen_ai.input.messages': 'secret plan', 'gen_ai.output.messages': 'x', 'gen_ai.tool.call.arguments': '{}', 'gen_ai.prompt.0.content': 'x', 'db.query.text': 'SELECT 1', 'gen_ai.usage.input_tokens': 5, 'gen_ai.tool.name': 'search' });
    expect(attributes).toEqual({ 'gen_ai.usage.input_tokens': 5, 'gen_ai.tool.name': 'search' });
    expect(dropped).toBe(5);
  });
  it('masks secrets by key name and by value', () => {
    expect(redactAttributes({ 'http.request.header.x': 'a', 'x-api-key': 'abc', 'db.password': 'p', note: 'token=abcdef123456', max_tokens: 100 }).attributes).toEqual({ 'x-api-key': '[redacted]', 'db.password': '[redacted]', note: 'token=[redacted]', max_tokens: 100 });
    for (const s of ['Bearer abcdefghijklmnop', 'sk-abcdefghijklmnop1234', 'postgres://u:hunter22@db/x', 'AKIAABCDEFGHIJKLMNOP', 'eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl']) {
      const out = redactText(`x ${s} y`);
      expect(out).toContain('redacted');
      expect(out).not.toContain(s.slice(-10));
    }
  });
  it('leaves ordinary text alone', () => { expect(redactText('input tokens: 512, latency 3 s, basic checks passed')).toBe('input tokens: 512, latency 3 s, basic checks passed'); });
});

describe('latency breakdown', () => {
  const item = (category: TimelineItem['category'], from: number, to: number, queue: number | null = null) => ({ category, started_at: new Date(from).toISOString(), duration_ms: to - from, queue_wait_ms: queue }) as TimelineItem;
  const phases = (b: ReturnType<typeof latencyBreakdown>) => Object.fromEntries(b.phases.map((p) => [p.phase, p.ms]));
  it('counts each moment once and adds up to the run time', () => {
    const b = latencyBreakdown(0, 1000, [item('step', 0, 600), item('model', 100, 500, 150), item('tool', 400, 700)]);
    expect(phases(b)).toEqual({ queue_wait: 150, model: 250, tool: 200, orchestration: 100, unknown: 300 });
    expect(b.phases.reduce((a, p) => a + p.ms, 0)).toBe(1000);
  });
  it('is unavailable, not zero, while a run has no end', () => { expect(latencyBreakdown(0, null, [])).toMatchObject({ total_ms: null, phases: [], measurement: 'unavailable' }); });
  it('says when queue wait was not reported', () => { expect(latencyBreakdown(0, 10, [item('model', 0, 10)]).notes.join()).toContain('1 of 1 model calls did not report queue wait'); });
});
