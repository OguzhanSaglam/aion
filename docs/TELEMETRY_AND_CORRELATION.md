# Telemetry, Instrumentation and Correlation

## 1. Agent instrumentation

Toagis XV should not force developers to adopt one agent framework. Provide:
- OTLP-first instrumentation examples.
- A small language SDK (start with Python and TypeScript).
- Framework adapters where lifecycle hooks are stable.
- A documented custom event API for unsupported frameworks.

### Recommended span/event taxonomy

| Operation | Span / event |
|---|---|
| Full execution | `agent.run` |
| Logical work item | `agent.task` |
| Reasoning/planning phase (metadata only) | `agent.step` |
| Model request | `gen_ai.request` / provider-specific model span |
| Tool call | `agent.tool.call` |
| MCP operation | `mcp.call` |
| Handoff | `agent.handoff` |
| Retry | `agent.retry` |
| Memory retrieval | `agent.memory.retrieve` |
| Guardrail evaluation | `agent.guardrail.evaluate` |

Semantic convention names evolve. Toagis XV should pin and document the convention version it supports, accept unknown attributes, and map upstream conventions through a versioned normalization layer.

## 2. Minimum agent attributes

- `toagis.agent.id`
- `toagis.agent.name`
- `toagis.agent.version`
- `toagis.run.id`
- `toagis.task.id` (when applicable)
- `toagis.parent_run.id` (when delegated)
- `toagis.project.id`
- `deployment.environment`
- `gen_ai.provider.name`
- `gen_ai.request.model`
- `server.address` / endpoint identity where safe
- `gen_ai.usage.input_tokens`
- `gen_ai.usage.output_tokens`
- `error.type`
- `toagis.outcome`

Avoid collecting prompt/response bodies by default. If payload capture is ever added, it must be opt-in, redacted, retention-limited and clearly surfaced.

## 3. Infrastructure sources

| Scope | Preferred source | Initial approach |
|---|---|---|
| Linux host | node_exporter / OTEL system receiver | CPU, memory, disk, network, load, uptime |
| Windows host | windows_exporter / OTEL receivers | CPU, memory, services, event logs as configured |
| Kubernetes | kube-state-metrics, cAdvisor, Kubernetes API | Cluster/node/pod/workload state |
| NVIDIA GPU | DCGM Exporter | Device and supported process metrics |
| AMD GPU | ROCm / vendor-supported exporter or adapter | Validate per hardware/driver generation |
| Docker / Podman | cAdvisor, runtime API | Container lifecycle and resource usage |
| VMware | vCenter API / exporter | Host, VM, datastore and cluster inventory |
| Nutanix | Prism / AHV APIs | Cluster, CVM, VM and storage inventory |
| Model serving | vLLM / TGI / Triton / Ollama metrics as supported | Queue, concurrency, throughput, TTFT |
| DB / Redis / broker | Official exporters / OTEL instrumentation | Pool, query, queue and consumer metrics |

Adapter compatibility must be validated against current upstream documentation before implementation. Do not hardcode version assumptions into the product contract.

## 4. Correlation pipeline

1. Receive OTLP or adapter payload.
2. Authenticate source and derive tenant/project scope.
3. Validate schema and apply payload limits.
4. Normalize resource attributes and external IDs.
5. Persist or forward telemetry to the selected backend.
6. Extract entity observations and relationship evidence.
7. Resolve deterministic links first.
8. Attach confidence and provenance to inferred links.
9. Update graph validity windows.
10. Emit correlation events and refresh affected views.

## 5. Correlation examples

### Example A — Agent to Kubernetes pod
- SDK attaches run ID and trace context.
- OTLP resource includes `k8s.pod.uid`, namespace and container ID.
- Kubernetes adapter maps pod UID to node UID.
- Toagis XV creates time-bounded `RUNS_AS` and `SCHEDULED_ON` edges.

### Example B — Agent to GPU
- Agent run maps to pod and container.
- Model endpoint maps to inference server deployment.
- Inference server maps to process and GPU device via exporter/runtime data.
- Toagis XV shows the agent's dependency on the GPU-backed endpoint.
- If direct per-request-to-device mapping is absent, show endpoint dependency rather than assert that the agent owns a precise VRAM quantity.

### Example C — Slow model request
- Model span shows request latency and queue wait if instrumented.
- Inference server metrics show queue depth and concurrency.
- GPU metrics show utilization and memory pressure.
- Network telemetry shows endpoint RTT where available.
- Toagis XV produces ranked hypotheses with evidence and counter-evidence.

## 6. Data quality and gaps

Every chart and relationship should show:
- Source.
- Last updated time.
- Sampling interval.
- Missing-data state.
- Confidence where inferred.
- Whether value is measured, estimated or derived.

Do not convert missing values to zero. Do not join metrics from different clocks without time alignment and tolerance. Track clock skew where possible.
