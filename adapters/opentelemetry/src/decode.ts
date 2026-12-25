import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';

export type AttrValue = string | number | boolean | null | AttrValue[] | { [k: string]: AttrValue };
export type Attrs = Record<string, AttrValue>;

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  startMs: number;
  endMs: number;
  attributes: Attrs;
  status: 'ok' | 'error' | 'unset';
  statusMessage: string | null;
  resource: Attrs;
  scope: string | null;
}

export interface OtlpLog {
  traceId: string | null;
  spanId: string | null;
  timeMs: number;
  severity: string;
  severityNumber: number;
  body: string;
  eventName: string | null;
  attributes: Attrs;
  resource: Attrs;
}

/** A malformed item is reported rather than failing the batch, as OTLP partial success expects. */
export interface Decoded<T> { items: T[]; rejected: { reason: string }[] }

export class OtlpDecodeError extends Error {}

const protoDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'proto');
const root = new protobuf.Root();
root.resolvePath = (_origin, target) => join(protoDir, target);
root.loadSync([
  'opentelemetry/proto/collector/trace/v1/trace_service.proto',
  'opentelemetry/proto/collector/logs/v1/logs_service.proto',
], { keepCase: false });
const P = 'opentelemetry.proto.collector';
const TraceRequest = root.lookupType(`${P}.trace.v1.ExportTraceServiceRequest`);
const TraceResponse = root.lookupType(`${P}.trace.v1.ExportTraceServiceResponse`);
const LogsRequest = root.lookupType(`${P}.logs.v1.ExportLogsServiceRequest`);
const LogsResponse = root.lookupType(`${P}.logs.v1.ExportLogsServiceResponse`);

// The wire shape after protobufjs conversion or JSON.parse. Attacker-controlled, so nothing is assumed.
type Raw = { [k: string]: unknown };
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => typeof x === 'object' && x !== null) : []);
const obj = (v: unknown): Raw => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Raw) : {});

function decodeBody(type: protobuf.Type, body: Buffer, contentType: string): Raw {
  if (contentType.includes('json')) {
    try {
      return obj(JSON.parse(body.toString('utf8')));
    } catch {
      throw new OtlpDecodeError('Body is not valid JSON');
    }
  }
  try {
    return type.toObject(type.decode(body), { longs: String, enums: Number, bytes: Buffer }) as Raw;
  } catch {
    throw new OtlpDecodeError('Body is not a valid OTLP protobuf message');
  }
}

/** Protobuf carries ids as bytes; OTLP/JSON carries them as hex. */
function hexId(v: unknown, bytes: number): string | null {
  const s = Buffer.isBuffer(v) || v instanceof Uint8Array ? Buffer.from(v).toString('hex') : typeof v === 'string' ? v.toLowerCase() : '';
  if (s.length !== bytes * 2 || !/^[0-9a-f]+$/.test(s) || /^0+$/.test(s)) return null;
  return s;
}

function nanosToMs(v: unknown): number | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  if (!/^\d{1,20}$/.test(String(v))) return null;
  const n = BigInt(v);
  return n === 0n ? null : Number(n / 1000n) / 1000;
}

function anyValue(v: unknown, depth = 0): AttrValue {
  const o = obj(v);
  if (depth > 4) return null;
  if (typeof o.stringValue === 'string') return o.stringValue;
  if (typeof o.boolValue === 'boolean') return o.boolValue;
  if (o.intValue !== undefined) { const n = Number(o.intValue); return Number.isFinite(n) ? n : null; }
  if (o.doubleValue !== undefined) { const n = Number(o.doubleValue); return Number.isFinite(n) ? n : null; }
  if (o.arrayValue !== undefined) return arr(obj(o.arrayValue).values).slice(0, 64).map((x) => anyValue(x, depth + 1));
  if (o.kvlistValue !== undefined) return attrs(obj(o.kvlistValue).values, depth + 1);
  return null;
}

function attrs(v: unknown, depth = 0): Attrs {
  const out: Attrs = Object.create(null) as Attrs;
  for (const kv of arr(v)) if (typeof kv.key === 'string' && kv.key) out[kv.key] = anyValue(kv.value, depth);
  return { ...out };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function decodeTraces(body: Buffer, contentType: string): Decoded<OtlpSpan> {
  const msg = decodeBody(TraceRequest, body, contentType);
  const out: Decoded<OtlpSpan> = { items: [], rejected: [] };
  for (const rs of arr(msg.resourceSpans)) {
    const resource = attrs(obj(rs.resource).attributes);
    for (const ss of arr(rs.scopeSpans)) {
      const scope = str(obj(ss.scope).name) || null;
      for (const s of arr(ss.spans)) {
        const traceId = hexId(s.traceId, 16);
        const spanId = hexId(s.spanId, 8);
        const startMs = nanosToMs(s.startTimeUnixNano);
        const endMs = nanosToMs(s.endTimeUnixNano);
        if (!traceId || !spanId) { out.rejected.push({ reason: 'invalid trace_id or span_id' }); continue; }
        if (startMs === null || endMs === null || endMs < startMs) { out.rejected.push({ reason: 'invalid span timestamps' }); continue; }
        const status = obj(s.status);
        const code = Number(status.code ?? 0);
        out.items.push({
          traceId, spanId, parentSpanId: hexId(s.parentSpanId, 8), name: str(s.name) || '(unnamed)', startMs, endMs,
          attributes: attrs(s.attributes), status: code === 2 ? 'error' : code === 1 ? 'ok' : 'unset',
          statusMessage: str(status.message) || null, resource, scope,
        });
      }
    }
  }
  return out;
}

export function decodeLogs(body: Buffer, contentType: string): Decoded<OtlpLog> {
  const msg = decodeBody(LogsRequest, body, contentType);
  const out: Decoded<OtlpLog> = { items: [], rejected: [] };
  for (const rl of arr(msg.resourceLogs)) {
    const resource = attrs(obj(rl.resource).attributes);
    for (const sl of arr(rl.scopeLogs)) {
      for (const r of arr(sl.logRecords)) {
        const timeMs = nanosToMs(r.timeUnixNano) ?? nanosToMs(r.observedTimeUnixNano);
        if (timeMs === null) { out.rejected.push({ reason: 'missing log timestamp' }); continue; }
        const b = anyValue(r.body);
        out.items.push({
          traceId: hexId(r.traceId, 16), spanId: hexId(r.spanId, 8), timeMs,
          severity: str(r.severityText) || 'UNSPECIFIED', severityNumber: Number(r.severityNumber ?? 0) || 0,
          body: typeof b === 'string' ? b : JSON.stringify(b), eventName: str(r.eventName) || null,
          attributes: attrs(r.attributes), resource,
        });
      }
    }
  }
  return out;
}

export function encodeResponse(signal: 'traces' | 'logs', contentType: string, rejected: number, message: string): { body: Buffer; contentType: string } {
  const json = contentType.includes('json');
  const field = signal === 'traces' ? 'rejectedSpans' : 'rejectedLogRecords';
  const payload = rejected > 0 || message ? { partialSuccess: { [field]: json ? String(rejected) : rejected, errorMessage: message } } : {};
  if (json) return { body: Buffer.from(JSON.stringify(payload)), contentType: 'application/json' };
  const type = signal === 'traces' ? TraceResponse : LogsResponse;
  return { body: Buffer.from(type.encode(type.fromObject(payload)).finish()), contentType: 'application/x-protobuf' };
}
