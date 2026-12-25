/**
 * Versioned mapping from upstream conventions to Toagis XV's span model. GenAI conventions are still
 * marked Development upstream and get renamed, so every upstream name Toagis XV reads is in this file.
 */
import type { SpanCategory } from '@toagis/contracts';
import type { Attrs, OtlpSpan } from './decode.ts';

export const SEMCONV_BASELINE = 'open-telemetry/semantic-conventions-genai@56cac97 (2026-12-24)';

const s = (a: Attrs, ...keys: string[]): string | null => {
  for (const k of keys) { const v = a[k]; if (typeof v === 'string' && v !== '') return v; }
  return null;
};
const n = (a: Attrs, ...keys: string[]): number | null => {
  for (const k of keys) { const v = a[k]; if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v; }
  return null;
};
const int = (v: number | null) => (v === null ? null : Math.round(v));

export interface NormalizedSpan {
  category: SpanCategory;
  runId: string | null;
  parentRunId: string | null;
  agentId: string | null;
  agentName: string | null;
  agentVersion: string | null;
  provider: string | null;
  model: string | null;
  endpoint: string | null;
  toolName: string | null;
  mcpServer: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  ttftMs: number | null;
  queueWaitMs: number | null;
  errorType: string | null;
  outcome: string | null;
  runStatus: string | null;
}

const MODEL_OPS = new Set(['chat', 'generate_content', 'text_completion', 'realtime_inference', 'embeddings']);
const BY_NAME: Record<string, SpanCategory> = {
  'agent.run': 'run', 'agent.task': 'task', 'agent.step': 'step', 'gen_ai.request': 'model', 'agent.tool.call': 'tool',
  'mcp.call': 'mcp', 'agent.handoff': 'handoff', 'agent.retry': 'retry', 'agent.memory.retrieve': 'memory',
  'agent.guardrail.evaluate': 'guardrail', 'agent.run.started': 'lifecycle', 'agent.run.state': 'lifecycle',
};

export function categorize(span: Pick<OtlpSpan, 'name' | 'attributes'>): SpanCategory {
  const byName = BY_NAME[span.name];
  if (byName) return byName;
  const a = span.attributes;
  const op = s(a, 'gen_ai.operation.name');
  if (s(a, 'mcp.method.name')) return 'mcp';
  if (op === 'invoke_agent' || op === 'invoke_workflow') return 'run';
  if (op === 'execute_tool') return 'tool';
  if (op === 'plan') return 'step';
  if (op === 'retrieval') return 'memory';
  if (op && MODEL_OPS.has(op)) return 'model';
  // Instrumentations written before gen_ai.operation.name was required.
  if (!op && s(a, 'gen_ai.system', 'gen_ai.provider.name') && s(a, 'gen_ai.request.model')) return 'model';
  return 'other';
}

export function normalizeSpan(span: OtlpSpan): NormalizedSpan {
  const a = span.attributes;
  const category = categorize(span);
  const address = s(a, 'server.address', 'net.peer.name');
  const port = n(a, 'server.port', 'net.peer.port');
  const ttftSeconds = n(a, 'gen_ai.response.time_to_first_chunk');
  return {
    category,
    runId: s(a, 'toagis.run.id') ?? s(span.resource, 'toagis.run.id'),
    parentRunId: s(a, 'toagis.parent_run.id'),
    agentId: s(a, 'toagis.agent.id', 'gen_ai.agent.id') ?? s(span.resource, 'toagis.agent.id'),
    agentName: s(a, 'toagis.agent.name', 'gen_ai.agent.name') ?? s(span.resource, 'toagis.agent.name'),
    agentVersion: s(a, 'toagis.agent.version', 'gen_ai.agent.version') ?? s(span.resource, 'toagis.agent.version', 'service.version'),
    provider: s(a, 'gen_ai.provider.name', 'gen_ai.system'),
    model: s(a, 'gen_ai.request.model', 'gen_ai.response.model'),
    endpoint: address ? (port ? `${address}:${port}` : address).toLowerCase() : null,
    toolName: s(a, 'gen_ai.tool.name', 'toagis.tool.name'),
    mcpServer: s(a, 'toagis.mcp.server') ?? (category === 'mcp' ? address : null),
    inputTokens: int(n(a, 'gen_ai.usage.input_tokens', 'gen_ai.usage.prompt_tokens')),
    outputTokens: int(n(a, 'gen_ai.usage.output_tokens', 'gen_ai.usage.completion_tokens')),
    ttftMs: ttftSeconds === null ? n(a, 'toagis.model.ttft_ms') : ttftSeconds * 1000,
    // No upstream convention covers server-side queue wait on a client span, so this one is Toagis XV's own.
    queueWaitMs: n(a, 'toagis.model.queue_wait_ms'),
    errorType: s(a, 'error.type'),
    outcome: s(a, 'toagis.outcome'),
    runStatus: s(a, 'toagis.run.status'),
  };
}

export interface WorkloadIdentity {
  podUid: string | null;
  podName: string | null;
  namespace: string | null;
  containerId: string | null;
  nodeName: string | null;
  hostId: string | null;
  hostName: string | null;
  clusterName: string | null;
  serviceName: string | null;
}

export function workloadIdentity(resource: Attrs): WorkloadIdentity {
  return {
    podUid: s(resource, 'k8s.pod.uid'), podName: s(resource, 'k8s.pod.name'), namespace: s(resource, 'k8s.namespace.name'),
    containerId: s(resource, 'container.id'), nodeName: s(resource, 'k8s.node.name'), hostId: s(resource, 'host.id'),
    hostName: s(resource, 'host.name'), clusterName: s(resource, 'k8s.cluster.name'), serviceName: s(resource, 'service.name'),
  };
}
