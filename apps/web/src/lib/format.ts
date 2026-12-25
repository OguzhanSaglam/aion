import type { EntityKind, IncidentState, RunStatus } from './types.ts';

export const NA = 'Not reported';
const nf = (max: number) => new Intl.NumberFormat('en', { maximumFractionDigits: max });
export const num = (v: number | null | undefined, max = 0) => (v === null || v === undefined ? NA : nf(max).format(v));
export const compact = (v: number | null | undefined) => (v === null || v === undefined ? NA : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v));
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return NA;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${nf(ms < 10_000 ? 2 : 1).format(ms / 1000)} s`;
  const m = Math.floor(ms / 60_000);
  return m < 60 ? `${m} min ${Math.round((ms % 60_000) / 1000)} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
export const money = (v: number | null | undefined, currency: string | null | undefined) => (v === null || v === undefined || !currency ? NA : new Intl.NumberFormat('en', { style: 'currency', currency, maximumSignificantDigits: 3 }).format(v));
const tf = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const tsf = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const df = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' });
export const clock = (v: string | number) => tf.format(new Date(v));
export const clockSec = (v: string | number) => tsf.format(new Date(v));
export const dateTime = (v: string | number) => df.format(new Date(v));
export const fullTime = (v: string | number) => full.format(new Date(v));
/** Time of day for today, with the date otherwise. */
export const when = (v: string | number) => (new Date(v).toDateString() === new Date().toDateString() ? clock(v) : dateTime(v));
export function ago(v: string | number | null | undefined, now = Date.now()): string {
  if (!v) return 'never';
  const s = Math.max(0, Math.round((now - new Date(v).getTime()) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}
export function metric(v: number | null, unit: string): string {
  if (v === null) return 'No data';
  switch (unit) {
    case 'percent': return `${nf(v < 10 ? 1 : 0).format(v)}%`;
    case 'bytes': return v >= 2 ** 30 ? `${nf(1).format(v / 2 ** 30)} GiB` : `${nf(0).format(v / 2 ** 20)} MiB`;
    case 'bytes_per_second': return v >= 1e6 ? `${nf(1).format(v / 1e6)} MB/s` : `${nf(0).format(v / 1e3)} kB/s`;
    case 'cores': return `${nf(2).format(v)} cores`;
    case 'seconds': return `${nf(2).format(v)} s`;
    case 'celsius': return `${nf(0).format(v)} °C`;
    case 'watts': return `${nf(0).format(v)} W`;
    case 'per_second': return `${nf(0).format(v)}/s`;
    default: return nf(1).format(v);
  }
}
export const plural = (n: number, one: string, many = `${one}s`) => `${nf(0).format(n)} ${n === 1 ? one : many}`;

export const KIND: Record<EntityKind, string> = {
  agent: 'Agent', agent_run: 'Agent run', model_endpoint: 'Model endpoint', inference_server: 'Model server', tool: 'Tool', mcp_server: 'MCP server', host: 'Host', vm: 'Virtual machine', cluster: 'Cluster', kubernetes_cluster: 'Kubernetes cluster', namespace: 'Namespace', node: 'Node', workload: 'Workload', pod: 'Pod',
  container: 'Container', process: 'Process', gpu_device: 'GPU', network_interface: 'Network interface', volume: 'Volume', database: 'Database', cache: 'Cache', message_broker: 'Message broker', queue: 'Queue', incident: 'Incident',
};
export const RUN_STATUS: Record<RunStatus, string> = { queued: 'Queued', running: 'Running', waiting_model: 'Waiting for model', waiting_tool: 'Waiting for tool', retrying: 'Retrying', succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled', unknown: 'Unknown' };
export const INCIDENT_STATE: Record<IncidentState, string> = { open: 'Open', acknowledged: 'Acknowledged', mitigated: 'Alerts cleared', resolved: 'Resolved' };
export const REL: Record<string, string> = { RUNS_AS: 'runs on', SCHEDULED_ON: 'scheduled on', CONTAINS: 'contains', CALLS: 'calls', SERVED_BY: 'served by', USES_DEVICE: 'uses', CONNECTS_TO: 'connects to', DEPENDS_ON: 'depends on', DELEGATES_TO: 'delegates to', DEPLOYED_AS: 'runs as', MOUNTS: 'mounts', OBSERVED_BY: 'observed by', AFFECTED_BY: 'affected by' };
/** "qwen-prod.serving.svc.cluster.local:8000" reads as "qwen-prod"; the full address stays in the title. */
export const shortName = (kind: EntityKind, name: string) => (['model_endpoint', 'database', 'cache', 'mcp_server', 'message_broker'].includes(kind) && /\.svc(\.|:|$)|\.svc\.[\w.]+(:\d+)?$/.test(name) ? name.split('.')[0]! : name);

const SOURCE: Record<string, string> = { kubernetes: 'Kubernetes', linux: 'Linux hosts', 'nvidia-dcgm': 'NVIDIA GPUs', opentelemetry: 'OpenTelemetry', prometheus: 'Prometheus' };
/** A collector id such as kubernetes:prod-eu, for people. */
export const sourceName = (id: string) => { const [type, name] = id.split(':') as [string, string?]; return `${SOURCE[type] ?? type}${name ? `, ${name}` : ''}`; };
