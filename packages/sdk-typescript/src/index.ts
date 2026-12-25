/** Toagis XV SDK: reports agent runs as OpenTelemetry spans. Prompts, responses and payloads are never recorded. */
import { type Attributes, type Context, context, createContextKey, propagation, type Span, SpanStatusCode, trace } from '@opentelemetry/api';

const VERSION = '0.1.0';
const CURRENT = createContextKey('toagis-run');
const tracer = () => trace.getTracer('toagis-sdk-typescript', VERSION);

export interface Usage { inputTokens?: number; outputTokens?: number }
export interface ModelCall { provider: string; model: string; endpoint?: string; port?: number }
export interface McpCall { server: string; tool: string; endpoint?: string; port?: number }
export interface RunOptions { agent: string; version?: string; name?: string; runId?: string; parentRunId?: string }

/** Kubernetes identity from the downward API, for your tracer provider's resource. See docs/INSTALL.md. */
export function kubernetesResource(env: Record<string, string | undefined> = globalThis.process?.env ?? {}): Attributes {
  const names = { 'k8s.pod.uid': env.K8S_POD_UID, 'k8s.pod.name': env.K8S_POD_NAME, 'k8s.namespace.name': env.K8S_NAMESPACE_NAME, 'k8s.node.name': env.K8S_NODE_NAME };
  return Object.fromEntries(Object.entries(names).filter(([, v]) => v)) as Attributes;
}

/** A model or tool call in progress. */
export class Call {
  readonly #span: Span;
  readonly #started = performance.now();
  constructor(span: Span) { this.#span = span; }
  usage(u: Usage): void {
    if (u.inputTokens !== undefined) this.#span.setAttribute('gen_ai.usage.input_tokens', Math.round(u.inputTokens));
    if (u.outputTokens !== undefined) this.#span.setAttribute('gen_ai.usage.output_tokens', Math.round(u.outputTokens));
  }
  /** Call when the first streamed token arrives. */
  firstToken(): void { this.#span.setAttribute('gen_ai.response.time_to_first_chunk', (performance.now() - this.#started) / 1000); }
  /** Time the server reports the request spent waiting, if it tells you. */
  queueWait(ms: number): void { this.#span.setAttribute('toagis.model.queue_wait_ms', Math.max(0, ms)); }
}

const fail = (span: Span, e: unknown) => {
  const error = e instanceof Error ? e : new Error(String(e));
  span.setAttribute('error.type', error.name);
  span.setStatus({ code: SpanStatusCode.ERROR, message: error.message.slice(0, 500) });
};
const address = (o: { endpoint?: string; port?: number }): Attributes => ({ ...(o.endpoint ? { 'server.address': o.endpoint } : {}), ...(o.port ? { 'server.port': o.port } : {}) });

export class Run {
  readonly id: string;
  readonly #identity: Attributes;
  readonly #span: Span;
  readonly #context: Context;
  cancelled = false;
  constructor(id: string, identity: Attributes, span: Span, ctx: Context) { this.id = id; this.#identity = identity; this.#span = span; this.#context = ctx; }

  async #child<T>(name: string, attributes: Attributes, fn: (span: Span, ctx: Context) => Promise<T> | T): Promise<T> {
    // Nested calls find their parent through the active context when a context manager is registered,
    // and fall back to the run itself when none is.
    const active = context.active();
    const parent = active.getValue(CURRENT) === this ? active : this.#context;
    const span = tracer().startSpan(name, { attributes: { ...this.#identity, ...attributes } }, parent);
    const ctx = trace.setSpan(parent, span);
    try { return await context.with(ctx, () => fn(span, ctx)); } catch (e) { fail(span, e); throw e; } finally { span.end(); }
  }
  step<T>(name: string, fn: () => Promise<T> | T): Promise<T> { return this.#child('agent.step', { 'toagis.step.name': name }, () => fn()); }
  modelCall<T>(o: ModelCall, fn: (call: Call) => Promise<T> | T): Promise<T> { return this.#child('gen_ai.request', { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': o.provider, 'gen_ai.request.model': o.model, ...address(o) }, (s) => fn(new Call(s))); }
  toolCall<T>(name: string, fn: (call: Call) => Promise<T> | T): Promise<T> { return this.#child('agent.tool.call', { 'gen_ai.tool.name': name }, (s) => fn(new Call(s))); }
  mcpCall<T>(o: McpCall, fn: (call: Call) => Promise<T> | T): Promise<T> { return this.#child('mcp.call', { 'mcp.method.name': 'tools/call', 'toagis.mcp.server': o.server, 'gen_ai.tool.name': o.tool, ...address(o) }, (s) => fn(new Call(s))); }
  /** Waits before a retry and records the wait as back-off, not as unexplained time. */
  retryWait(ms: number, attempt: number): Promise<void> { return this.#child('agent.retry', { 'toagis.retry.attempt': attempt }, () => new Promise<void>((r) => { setTimeout(r, ms); })); }
  /** Hands work to another agent in this process. It becomes a child run. */
  delegate<T>(o: Omit<RunOptions, 'parentRunId'>, fn: (child: Run) => Promise<T> | T): Promise<T> { return this.#child('agent.handoff', { 'toagis.handoff.target': o.agent }, (_s, ctx) => start({ ...o, parentRunId: this.id }, fn, ctx)); }
  /** Headers that carry this run to another service, so its run is linked as a child. */
  headers(): Record<string, string> { const carrier: Record<string, string> = { 'x-toagis-parent-run': this.id }; propagation.inject(trace.setSpan(this.#context, this.#span), carrier); return carrier; }
  cancel(): void { this.cancelled = true; }
}

/** One execution of an agent. When the function throws, the run is marked failed and the error is thrown again. */
export function run<T>(o: RunOptions, fn: (run: Run) => Promise<T> | T): Promise<T> {
  const parent = context.active().getValue(CURRENT);
  return start({ ...o, ...(o.parentRunId ? {} : parent instanceof Run ? { parentRunId: parent.id } : {}) }, fn, context.active());
}
async function start<T>(o: RunOptions, fn: (run: Run) => Promise<T> | T, parentContext: Context): Promise<T> {
  const id = o.runId ?? `run-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const identity: Attributes = { 'toagis.run.id': id, 'toagis.agent.id': o.agent, 'toagis.agent.name': o.name ?? o.agent, ...(o.version ? { 'toagis.agent.version': o.version } : {}) };
  const span = tracer().startSpan('agent.run', { attributes: { ...identity, 'gen_ai.operation.name': 'invoke_agent', ...(o.parentRunId ? { 'toagis.parent_run.id': o.parentRunId } : {}) } }, parentContext);
  const base = trace.setSpan(parentContext, span);
  // A span is only sent when it ends. This one ends at once and announces the run.
  tracer().startSpan('agent.run.started', { attributes: { ...identity, 'toagis.run.status': 'running' } }, base).end();
  const r = new Run(id, identity, span, base);
  try {
    const out = await context.with(base.setValue(CURRENT, r), () => fn(r));
    span.setAttribute('toagis.outcome', r.cancelled ? 'cancelled' : 'success');
    return out;
  } catch (e) {
    fail(span, e);
    span.setAttribute('toagis.outcome', r.cancelled ? 'cancelled' : 'failed');
    throw e;
  } finally { span.end(); }
}
