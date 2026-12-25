# AION — Unified AI Agent & Infrastructure Operations

AION connects what your AI agents do with the machines they do it on. It answers one question:

**This agent is slow, stuck, failing or expensive. What is it doing, where is it running, what does it depend on, and what is the safest next step?**

![Overview: agents, the services they call, and the machines underneath](docs/images/overview.png)

## Install

You need one Linux machine with Docker and a domain that points to it.

```sh
cd deploy/docker-compose
./install.sh aion.example.com
```

The script creates the secrets, starts AION with TLS and prints a setup token. Open the address, enter the token and create your organization. **Get started** then takes you through sending a first run.

[Installation](docs/INSTALL.md) covers Kubernetes, single sign-on and connecting clusters. [Operations](docs/OPERATIONS.md) covers backup, upgrades and monitoring. Türkçe: [Kurulum](docs/KURULUM.md).

## Status

Alpha, 0.1.0. What is known to work, and what has not been tried, is listed in [Verification](docs/VERIFICATION.md). In short:

- The application, its database rules and both SDKs are tested end to end on PostgreSQL 16.
- The Kubernetes and Prometheus adapters ran against a real Kubernetes 1.38 control plane, Prometheus 2.45 and node_exporter. GPU and vLLM metrics came from a test exporter with their documented names, not from a physical GPU or a real vLLM server.
- AION never changes your systems. Approvals are recorded; there is no executor.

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
| Install and connect | [`docs/INSTALL.md`](docs/INSTALL.md) |
| Run it day to day | [`docs/OPERATIONS.md`](docs/OPERATIONS.md) |
| Check sources and limits | [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md) |
| See the visual language | [`design/DESIGN_SYSTEM.md`](design/DESIGN_SYSTEM.md) |
| Use AI prompts to build the product | [`prompts/`](prompts/) |
| Review API/event contracts | [`schemas/`](schemas/) |
| Review key architecture decisions | [`adr/`](adr/) |
| Plan delivery | [`docs/ROADMAP.md`](docs/ROADMAP.md) |
| Prepare a public repository | [`docs/OPEN_SOURCE_RELEASE.md`](docs/OPEN_SOURCE_RELEASE.md) |

## How it is built

One codebase in TypeScript, two processes, one PostgreSQL database.

```text
apps/api        HTTP API, OTLP receiver, sign-in; also serves the console
apps/worker     inventory sync, alert rules, notifications, retention
apps/web        console (React)
packages/core   domain modules: identity, ingestion, runs, inventory, correlation, alerting, investigation, policy, audit
packages/graph  time-aware dependency traversal
adapters/       OpenTelemetry, Kubernetes, Prometheus with NVIDIA DCGM, Linux
schemas/        JSON Schemas; tests check API output against them
tests/          includes a simulated cluster, used only for tests and development
```

Metrics stay in your Prometheus and full traces in your trace store. AION keeps run metadata, the dependency graph, incidents and the audit log.

## Development

Needs Node.js 22.22 or newer. No database or Docker is required.

```sh
npm ci
npm run build
npm run simulate   # http://localhost:8080 with a simulated cluster, three hours of history, no passwords
npm run lint && npm run typecheck && npm test
```

## Contributing

Read [`CONTRIBUTING.md`](CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) and [`SECURITY.md`](SECURITY.md) before opening a contribution.

## License

Apache License 2.0, see [`LICENSE`](LICENSE). Third-party components are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
