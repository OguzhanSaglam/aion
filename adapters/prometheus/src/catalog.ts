import type { EntityKind } from '@toagis/contracts';
import { q, reEscape } from './client.ts';

export interface MetricSelector {
  external_ids: Record<string, string>;
  /** Pods that back a model server or endpoint during the window, resolved from the graph. */
  pods?: { namespace: string; name: string }[];
}

export interface MetricDefinition {
  key: string;
  title: string;
  unit: 'percent' | 'bytes' | 'bytes_per_second' | 'cores' | 'count' | 'seconds' | 'celsius' | 'watts' | 'per_second';
  kinds: EntityKind[];
  /** Null when the entity has no identity this backend can be queried by. */
  query: (s: MetricSelector) => string | null;
  /** 'measured' is read from the exporter as is; 'derived' is computed from measured series. */
  measurement: 'measured' | 'derived';
}

const node = (s: MetricSelector, extra = '') => {
  const i = s.external_ids.prometheus_instance;
  return i ? `{instance=${q(i)}${extra}}` : null;
};
const pod = (s: MetricSelector, extra = '') => {
  const { namespace, pod_name } = s.external_ids;
  return namespace && pod_name ? `{namespace=${q(namespace)},pod=${q(pod_name)}${extra}}` : null;
};
const gpu = (s: MetricSelector) => (s.external_ids.gpu_uuid ? `{UUID=${q(s.external_ids.gpu_uuid)}}` : null);
const server = (s: MetricSelector) => {
  const first = s.pods?.[0];
  if (!first) return null;
  const names = s.pods!.filter((p) => p.namespace === first.namespace).map((p) => reEscape(p.name)).sort();
  return `{namespace=${q(first.namespace)},pod=~${q(names.join('|'))}}`;
};
const withSel = (sel: string | null, f: (sel: string) => string) => (sel === null ? null : f(sel));

const NODE: EntityKind[] = ['node', 'host'];
const POD: EntityKind[] = ['pod'];
const GPU: EntityKind[] = ['gpu_device'];
const SERVER: EntityKind[] = ['inference_server', 'model_endpoint'];

/**
 * Metric names come from the upstream docs of node_exporter, cAdvisor, kube-state-metrics,
 * dcgm-exporter and vLLM. See docs/INTEGRATIONS.md for the versions they were checked against.
 */
export const METRICS: readonly MetricDefinition[] = [
  { key: 'cpu', title: 'CPU utilization', unit: 'percent', kinds: NODE, measurement: 'derived',
    query: (s) => withSel(node(s, ',mode="idle"'), (l) => `100 * (1 - avg(rate(node_cpu_seconds_total${l}[5m])))`) },
  { key: 'memory', title: 'Memory utilization', unit: 'percent', kinds: NODE, measurement: 'derived',
    query: (s) => withSel(node(s), (l) => `100 * (1 - node_memory_MemAvailable_bytes${l} / node_memory_MemTotal_bytes${l})`) },
  { key: 'disk', title: 'Root filesystem used', unit: 'percent', kinds: NODE, measurement: 'derived',
    query: (s) => withSel(node(s, ',mountpoint="/"'), (l) => `100 * (1 - node_filesystem_avail_bytes${l} / node_filesystem_size_bytes${l})`) },
  { key: 'network_rx', title: 'Network received', unit: 'bytes_per_second', kinds: NODE, measurement: 'derived',
    query: (s) => withSel(node(s, ',device!~"lo|veth.*"'), (l) => `sum(rate(node_network_receive_bytes_total${l}[5m]))`) },

  { key: 'cpu', title: 'CPU usage', unit: 'cores', kinds: POD, measurement: 'derived',
    query: (s) => withSel(pod(s, ',container!=""'), (l) => `sum(rate(container_cpu_usage_seconds_total${l}[5m]))`) },
  { key: 'memory', title: 'Memory working set', unit: 'bytes', kinds: POD, measurement: 'measured',
    query: (s) => withSel(pod(s, ',container!=""'), (l) => `sum(container_memory_working_set_bytes${l})`) },
  { key: 'network_rx', title: 'Network received', unit: 'bytes_per_second', kinds: POD, measurement: 'derived',
    query: (s) => withSel(pod(s), (l) => `sum(rate(container_network_receive_bytes_total${l}[5m]))`) },

  { key: 'gpu_utilization', title: 'GPU utilization', unit: 'percent', kinds: GPU, measurement: 'measured',
    query: (s) => withSel(gpu(s), (l) => `max(DCGM_FI_DEV_GPU_UTIL${l})`) },
  { key: 'gpu_memory', title: 'VRAM utilization', unit: 'percent', kinds: GPU, measurement: 'derived',
    query: (s) => withSel(gpu(s), (l) => `100 * max(DCGM_FI_DEV_FB_USED${l}) / (max(DCGM_FI_DEV_FB_USED${l}) + max(DCGM_FI_DEV_FB_FREE${l}))`) },
  { key: 'gpu_memory_bytes', title: 'VRAM used', unit: 'bytes', kinds: GPU, measurement: 'measured',
    query: (s) => withSel(gpu(s), (l) => `max(DCGM_FI_DEV_FB_USED${l}) * 1048576`) },
  { key: 'gpu_temperature', title: 'GPU temperature', unit: 'celsius', kinds: GPU, measurement: 'measured',
    query: (s) => withSel(gpu(s), (l) => `max(DCGM_FI_DEV_GPU_TEMP${l})`) },
  { key: 'gpu_power', title: 'Power draw', unit: 'watts', kinds: GPU, measurement: 'measured',
    query: (s) => withSel(gpu(s), (l) => `max(DCGM_FI_DEV_POWER_USAGE${l})`) },

  { key: 'queue_depth', title: 'Requests waiting', unit: 'count', kinds: SERVER, measurement: 'measured',
    query: (s) => withSel(server(s), (l) => `sum(vllm:num_requests_waiting${l})`) },
  { key: 'requests_running', title: 'Requests running', unit: 'count', kinds: SERVER, measurement: 'measured',
    query: (s) => withSel(server(s), (l) => `sum(vllm:num_requests_running${l})`) },
  { key: 'kv_cache', title: 'KV cache used', unit: 'percent', kinds: SERVER, measurement: 'measured',
    query: (s) => withSel(server(s), (l) => `100 * max(vllm:kv_cache_usage_perc${l})`) },
  { key: 'ttft_p95', title: 'Time to first token, p95', unit: 'seconds', kinds: SERVER, measurement: 'derived',
    query: (s) => withSel(server(s), (l) => `histogram_quantile(0.95, sum by (le) (rate(vllm:time_to_first_token_seconds_bucket${l}[5m])))`) },
  { key: 'token_throughput', title: 'Generated tokens', unit: 'per_second', kinds: SERVER, measurement: 'derived',
    query: (s) => withSel(server(s), (l) => `sum(rate(vllm:generation_tokens_total${l}[5m]))`) },
];

export const metricsForKind = (kind: EntityKind) => METRICS.filter((m) => m.kinds.includes(kind));
