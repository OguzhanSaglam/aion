# Toagis XV Product Requirements Document (PRD)

## 1. Scope and release strategy

The PRD separates the **MVP** from later capabilities. The MVP is a complete, demonstrable operational loop, not a collection of disconnected dashboards.

### MVP feature priorities

| Feature | Value | Effort | Priority | Release |
|---|---:|---:|---|---|
| Organization / project / environment model | High | Medium | Must | MVP |
| OIDC login, RBAC and audit events | High | Medium | Must | MVP |
| OTLP ingestion for traces and logs | High | Medium | Must | MVP |
| Agent run / model call / tool call semantic model | High | High | Must | MVP |
| Linux host metrics and Kubernetes state | High | Medium | Must | MVP |
| Prometheus-compatible metrics integration | High | Medium | Must | MVP |
| Entity registry and time-aware relationship graph | Very high | High | Must | MVP |
| Agent run detail with trace timeline | High | Medium | Must | MVP |
| Infrastructure inventory and resource detail | High | Medium | Must | MVP |
| Agent ↔ workload ↔ node correlation | Very high | High | Must | MVP |
| Basic alert rules and incident timeline | High | Medium | Must | MVP |
| Evidence-linked AI investigation summary | High | High | Should | MVP beta |
| Approval workflow / policy engine foundations | High | Medium | Must | MVP |
| Execute remediation actions | Medium | Very high | Could | Later, opt-in |
| VMware vCenter adapter | High | Medium | Should | 1.1 |
| Nutanix AHV / Prism adapter | High | Medium | Should | 1.1 |
| Windows host adapter | High | Medium | Should | 1.1 |
| GPU telemetry adapters (NVIDIA + AMD) | Very high | High | Should | 1.1 |
| Docker / Podman standalone inventory | Medium | Medium | Should | 1.1 |
| Model server adapters (vLLM, TGI, Ollama etc.) | High | Medium | Should | 1.1 |
| Database / Redis / queue integrations | Medium | Medium | Should | 1.2 |
| eBPF process/network enrichment | High | Very high | Could | 1.2 |
| Capacity forecasting | Medium | High | Could | 1.2 |
| Automated scaling / restart / recovery | Medium | Very high | Could | 2.x |
| Enterprise SSO, SCIM, advanced audit export | High | High | Should | 2.x |
| MSP fleet and delegated tenant operations | High | High | Should | 2.x |

## 2. Core user stories and acceptance criteria

### US-01 — Discover an agent run
As an agent developer, I want to search and open a run so I can inspect its lifecycle and execution details.

Acceptance criteria:
- Run list supports filters for project, agent, status, model, time range and environment.
- Run detail shows start/end time, duration, status, parent run, child runs, model calls, tool calls, token counts and errors when available.
- Missing telemetry is explicitly shown as unavailable, not zero.
- Every timeline item links to its source trace/span/event.

### US-02 — Follow an agent to its compute
As an SRE, I want to see where an agent was executing so I can identify infrastructure bottlenecks.

Acceptance criteria:
- Run detail displays resolved workload, pod/container, node and host/VM where available.
- Each relationship includes source, observed time range and confidence.
- Clicking a node opens its infrastructure detail.
- Ambiguous mappings are presented as candidates, not silently selected.

### US-03 — Find GPU pressure impact
As an AI platform engineer, I want to identify workloads and agent runs affected by GPU saturation.

Acceptance criteria:
- GPU detail displays utilization, memory utilization/usage, temperature and power where supported.
- The page lists processes/workloads mapped to the GPU and active model endpoints.
- The page lists impacted agent runs in the selected time window.
- Attribution limitations are visible; shared GPU memory is not falsely divided into exact per-agent usage.

### US-04 — Diagnose slow runs
As an operator, I want a latency breakdown so I can locate the bottleneck.

Acceptance criteria:
- Timeline distinguishes queue wait, model inference, tool execution, retries, orchestration and unknown gaps where instrumentation supports it.
- Correlated metrics and logs can be opened around the same time window.
- AI hypotheses cite spans, metrics, logs or graph edges.
- The system distinguishes measured facts from hypotheses.

### US-05 — Understand blast radius
As an incident commander, I want to select a failed node or endpoint and see affected agents and runs.

Acceptance criteria:
- Impact mapping respects the incident time window.
- Only valid-at-that-time relationships are included.
- Results are scoped to the user's tenant and permissions.
- The result can be exported with source references.

### US-06 — Control remediation
As an SRE, I want proposed actions to pass policy and approval checks before execution.

Acceptance criteria:
- Read-only mode is the default.
- Each action has a typed schema, target scope, risk level, preconditions, timeout and rollback/compensation description.
- High-risk actions require an explicit human approval.
- Every attempted, approved, denied and completed action is audited.
- No free-form model-generated shell command is executable.

## 3. Functional requirements

### Agent Plane
- Register agents and runtime identities.
- Ingest runs, tasks, steps, model calls, tool calls, handoffs, retries and lifecycle events.
- Track model/provider, endpoint, model version, token usage, latency, TTFT and throughput where instrumented.
- Track tool name, tool server, MCP server, operation, duration, status and sanitized error details.
- Support parent/child runs and distributed trace context propagation.
- Display token/cost estimates with configurable pricing metadata; label estimates as estimates.
- Support custom agent frameworks through SDK and OTLP conventions.

### Infrastructure Plane
- Inventory hosts, OS instances, VMs, hypervisors, clusters, nodes, namespaces, pods, containers, GPUs, NICs, storage, endpoints and services.
- Ingest metrics through OpenTelemetry and Prometheus-compatible interfaces.
- Integrate existing exporters rather than requiring Toagis XV-specific agents for every platform.
- Track resource lifecycle and labels.
- Display data freshness, scrape/collection status and source health.
- Support Linux and Kubernetes first; Windows, VMware, Nutanix and vendor GPU adapters follow.

### Correlation Engine
- Normalize identities and labels.
- Maintain time-bounded graph edges.
- Correlate trace resource attributes to workload identities.
- Enrich Kubernetes pod/container identity to node identity.
- Enrich process identity to container/cgroup where permissions permit.
- Map inference endpoint to serving workload and GPU devices where the runtime/exporter provides evidence.
- Store provenance and confidence per edge.
- Support forward impact and reverse dependency queries.

### Operations
- Alert on agent symptoms and infrastructure conditions.
- Group related alerts into incidents.
- Build incident timelines from alerts, changes, traces and lifecycle events.
- Provide AI investigation summaries with evidence.
- Evaluate action policies and approval requirements.
- Maintain an immutable audit trail for security-relevant operations.

## 4. Non-functional requirements

| Area | Requirement |
|---|---|
| Security | OIDC, RBAC, tenant isolation, TLS, secret redaction, audit trail |
| Privacy | Configurable retention, data minimization, payload capture off by default |
| Availability | Control plane and collectors should fail independently; ingestion buffering |
| Scalability | Horizontally scalable ingestion and query tiers; cardinality controls |
| Performance | Common inventory and run views should remain responsive under expected MVP load |
| Reliability | Backpressure, retry, dead-letter handling and idempotent ingestion |
| Portability | Docker Compose dev profile and Kubernetes deployment path |
| Extensibility | Versioned adapter and event contracts |
| Accessibility | Keyboard navigation, semantic labels, color-independent status |
| Explainability | Provenance, timestamps and confidence on correlations and AI claims |

## 5. Out of scope for MVP

- Arbitrary remote command execution.
- Automatic GPU process killing.
- Automatic cluster scaling.
- Full SIEM / threat detection suite.
- Universal vendor coverage.
- Guaranteed exact attribution across all GPU sharing technologies.
- Billing-grade cost accounting without verified provider pricing and usage data.

## 6. MVP exit criteria

- A demo agent run is ingested and visible.
- The run is linked to its Kubernetes pod and node.
- Node/pod metrics appear in the same time window.
- A synthetic GPU saturation event can identify affected model endpoint and candidate agent runs.
- A node-down event produces an impact list.
- The AI investigator returns a concise hypothesis with clickable evidence and uncertainty.
- All data is tenant-scoped and audit events are recorded.
- The system can operate with remediation disabled.
