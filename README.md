# AION — Unified AI Agent & Infrastructure Operations

> **Working title / concept blueprint.** AION is an agent-centric observability and operations control plane that correlates AI agent activity with the infrastructure, models, tools and services on which that activity depends.

AION is designed to answer one operational question exceptionally well:

**“This agent is slow, stuck, failing or expensive — what exactly is it doing, where is it running, which dependencies are involved, what resource is it consuming, and what is the safest next action?”**

This repository is a product, UX, architecture and implementation blueprint for an open-source project. It is not a claim that the described product has already been implemented.

## What AION is

AION combines two observability domains and an operational control layer:

1. **Agent Plane** — agents, runs, tasks, model calls, tool/MCP calls, handoffs, tokens, latency, errors and cost attribution.
2. **Infrastructure Plane** — physical hosts, operating systems, VMs, clusters, Kubernetes, containers, GPUs, networks, storage, model-serving systems, databases and brokers.
3. **Correlation & Intelligence Engine** — a time-aware entity/dependency graph that connects agent runs to processes, containers, pods, nodes, GPUs, endpoints and downstream services.
4. **Operations & Automation Engine** — alert correlation, incident workflows, policy evaluation, approvals and guarded remediation.

## Product principles

- **Agent-centric, not agent-only:** every agent run should be traceable to the compute and dependencies supporting it.
- **Open standards first:** OpenTelemetry, Prometheus-compatible metrics and established exporters are preferred over proprietary instrumentation.
- **Bring your own stack:** AION should integrate with existing monitoring and telemetry backends rather than require a wholesale replacement.
- **Evidence before explanation:** AI-generated root-cause hypotheses must link to the traces, metrics, logs and graph edges that support them.
- **Read-only by default:** collection is passive. Remediation is a separate, explicitly enabled capability.
- **Human control:** high-impact operations require policy checks and approval.
- **Multi-tenant by design:** tenant boundaries must apply to ingestion, queries, graph traversal, alerting, exports and automation.
- **Progressive adoption:** a team can begin with agent telemetry only, infrastructure only, or both.
- **No magic attribution:** when a process-to-GPU or agent-to-process relationship cannot be proven, AION must show confidence and provenance rather than fabricate certainty.

## Start here

| Goal | Document |
|---|---|
| Understand product scope | [`docs/PRODUCT_BRIEF.md`](docs/PRODUCT_BRIEF.md) |
| Review feature requirements | [`docs/PRD.md`](docs/PRD.md) |
| Understand the architecture | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Review entity relationships | [`docs/ENTITY_MODEL.md`](docs/ENTITY_MODEL.md) |
| Understand telemetry and correlation | [`docs/TELEMETRY_AND_CORRELATION.md`](docs/TELEMETRY_AND_CORRELATION.md) |
| Review UI concepts | [`design/UX_CONCEPTS.md`](design/UX_CONCEPTS.md) |
| See the visual language | [`design/DESIGN_SYSTEM.md`](design/DESIGN_SYSTEM.md) |
| Use AI prompts to build the product | [`prompts/`](prompts/) |
| Review API/event contracts | [`schemas/`](schemas/) |
| Review key architecture decisions | [`adr/`](adr/) |
| Plan delivery | [`docs/ROADMAP.md`](docs/ROADMAP.md) |
| Prepare a public repository | [`docs/OPEN_SOURCE_RELEASE.md`](docs/OPEN_SOURCE_RELEASE.md) |

## Suggested first release

Do not attempt to implement every infrastructure adapter and every AI operator in the first release. The recommended first milestone is a **vertical slice**:

- AION control plane with organizations, projects, environments and RBAC.
- Agent SDK / OTLP ingestion for runs, model calls and tool calls.
- OpenTelemetry Collector and Prometheus-compatible infrastructure ingestion.
- Kubernetes plus Linux host visibility.
- A normalized entity graph linking agent run → workload → pod/container → node → model endpoint.
- A unified service/agent topology view.
- Agent run detail, infrastructure resource detail and correlated incident timeline.
- Alert rules and read-only AI investigation summaries.
- A safe policy/approval framework, with remediation execution disabled by default.

## Proposed technology direction

The blueprint intentionally separates product contracts from implementation choices. A reasonable initial stack is:

- Frontend: React + TypeScript, a graph visualization library, accessible component system.
- API/control plane: Go or TypeScript; choose one primary backend language for the first release.
- Metadata and configuration: PostgreSQL.
- Metrics: Prometheus-compatible backend (Prometheus for small deployments; remote-write-compatible scalable backend for larger installations).
- Logs: Loki-compatible backend or customer-provided log store.
- Traces: Tempo-compatible backend or customer-provided OTLP trace backend.
- High-volume event analytics: ClickHouse, introduced when query volume justifies it.
- Telemetry gateway: OpenTelemetry Collector.
- Event bus: start with PostgreSQL outbox / lightweight queue; add NATS or Kafka when scale requires it.
- Deployment: Docker Compose for development; Helm for Kubernetes; optional single-node distribution later.

These are recommendations, not hard dependencies. See the ADRs before changing foundational choices.

## Status

- Product definition: blueprint
- UX concepts: wireframe-level
- Architecture: proposed
- Contracts: illustrative draft schemas
- Runtime implementation: not included
- Production readiness: not claimed

## Contributing

Read [`CONTRIBUTING.md`](CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) and [`SECURITY.md`](SECURITY.md) before opening a contribution.

## License

This blueprint is distributed under Apache License 2.0. See [`LICENSE`](LICENSE). Confirm that this is the license you want for the eventual codebase before publishing additional implementation or third-party assets.
