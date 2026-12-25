# Toagis XV Reference Architecture

## 1. Architecture summary

Toagis XV should begin as a **modular control-plane application** backed by proven telemetry systems. Avoid splitting every domain into a microservice before scale or team boundaries justify it.

```mermaid
flowchart TB
  subgraph Sources["Customer environments / Agent Plane"]
    SDK["Agent SDKs / OTLP"]
    APP["Agent runtimes and frameworks"]
    HOST["Linux / Windows hosts"]
    K8S["Kubernetes / containers"]
    GPU["GPU / model servers"]
    DEPS["DB / Redis / APIs / queues"]
  end

  subgraph Collection["Collection and adapters"]
    OTEL["OpenTelemetry Collector"]
    EXP["Prometheus exporters / adapters"]
    ADP["Vendor adapters"]
  end

  subgraph Toagis XV["Toagis XV Control Plane"]
    ING["Ingestion API"]
    NORM["Normalization and identity resolver"]
    GRAPH["Entity and dependency graph"]
    CORR["Correlation engine"]
    ALERT["Alert and incident engine"]
    AI["Investigation / intelligence agents"]
    POLICY["Policy, approval and action broker"]
    API["Query API / WebSocket"]
  end

  subgraph Stores["Telemetry and metadata stores"]
    PG[("PostgreSQL metadata")]
    MET[("Metrics backend")]
    LOG[("Log backend")]
    TRACE[("Trace backend")]
    CH[("Event analytics store")]
    OBJ[("Object storage")]
  end

  UI["Toagis XV Web Console"]

  SDK --> OTEL
  APP --> OTEL
  HOST --> EXP
  K8S --> OTEL
  GPU --> EXP
  DEPS --> OTEL
  OTEL --> ING
  EXP --> ING
  ADP --> ING
  ING --> NORM --> GRAPH
  ING --> MET
  ING --> LOG
  ING --> TRACE
  ING --> CH
  NORM --> PG
  GRAPH --> PG
  CORR <--> GRAPH
  CORR --> ALERT
  MET --> CORR
  LOG --> CORR
  TRACE --> CORR
  CH --> CORR
  ALERT --> AI
  AI --> POLICY
  POLICY --> PG
  API --> UI
  PG --> API
  MET --> API
  LOG --> API
  TRACE --> API
  GRAPH --> API
```

## 2. Logical planes

### A. Agent Plane
Captures semantic execution data:
- Agent identity and version.
- Run / task / step lifecycle.
- Parent-child delegation and retries.
- Model request and response metadata.
- Tool and MCP calls.
- Token usage and latency.
- Outcome, error class and status.

Prefer OTLP traces with stable semantic attributes. Add a thin Toagis XV SDK for frameworks that need lifecycle events not naturally represented by spans. Do not require raw prompts or model responses to be collected.

### B. Infrastructure Plane
Collects:
- Host and OS metrics.
- VM/hypervisor inventory.
- Kubernetes and container lifecycle.
- GPU metrics and device inventory.
- Network and storage metrics.
- Model server queue and inference metrics.
- Databases, caches and brokers.

Use exporters and adapters. The Toagis XV collector should be optional; the OpenTelemetry Collector is the preferred gateway for telemetry.

### C. Correlation & Intelligence Engine
This is the core product IP:
- Identity normalization.
- Time-aware entity graph.
- Relationship confidence and provenance.
- Cross-signal queries.
- Alert grouping and blast-radius calculation.
- Evidence-grounded root-cause hypotheses.

### D. Operations & Automation Engine
- Typed action catalog.
- Policy evaluation.
- Approval workflows.
- Execution broker with least-privilege connectors.
- Idempotency, timeout and compensation.
- Audit events and action result telemetry.

## 3. Deployment topology

### Development
- Docker Compose.
- One API process, one worker process.
- PostgreSQL.
- OpenTelemetry Collector.
- Prometheus + Grafana for local telemetry validation.
- Optional Tempo and Loki profiles.

### Small production / single cluster
- Toagis XV API and workers as separate Kubernetes deployments.
- PostgreSQL managed or HA.
- OTEL Collector as DaemonSet and gateway.
- Existing metrics/logs/traces backends reused.
- Object storage for exports and long retention.

### Enterprise / multi-cluster
- Regional OTEL gateways.
- Tenant-aware ingestion gateway.
- Durable event bus where needed.
- Horizontally scaled query and correlation workers.
- Dedicated telemetry backends or customer-owned backends.
- Optional on-prem control plane and disconnected/air-gapped operation.

## 4. Service boundaries

Start with modules, not a microservice for every box:

1. `identity`: tenants, users, projects, environments, RBAC.
2. `inventory`: entity registry and adapter state.
3. `ingestion`: OTLP intake, webhook intake, exporter polling metadata.
4. `agent-observability`: runs, steps, model and tool calls.
5. `correlation`: identity resolution and graph queries.
6. `alerting`: rules, notifications and incidents.
7. `investigation`: evidence retrieval and AI summaries.
8. `policy`: policies, approvals and action catalog.
9. `audit`: append-only audit events.
10. `api`: REST and streaming API.
11. `web`: UI application.

Split modules into separate deployables only when throughput, ownership or isolation requirements demand it.

## 5. Storage strategy

| Data | Initial store | Why | Notes |
|---|---|---|---|
| Users, tenants, projects, policies | PostgreSQL | Transactions and relational integrity | Tenant key on every row |
| Entity inventory and graph edges | PostgreSQL | Strong consistency and flexible indexed queries | Add graph DB only after query evidence |
| Metrics | Prometheus-compatible backend | Mature time-series ecosystem | Remote write / query API |
| Traces | Tempo-compatible or customer OTLP backend | Avoid rebuilding trace storage | Keep trace IDs in Toagis XV metadata |
| Logs | Loki-compatible or customer log backend | Existing log ecosystem | Do not duplicate large log payloads |
| High-volume events | ClickHouse later | Efficient analytical queries | Introduce when PostgreSQL is no longer appropriate |
| Exports / long-term artifacts | S3-compatible object store | Cheap retention | Encrypt and apply lifecycle policies |

Avoid copying every metric, log and trace into a proprietary Toagis XV database. Store references and normalized metadata where possible.

## 6. Ingestion patterns

- **Push:** OTLP traces/logs/metrics into an OTEL Collector gateway.
- **Scrape:** Prometheus exporters scraped by Prometheus or OTEL Collector.
- **Poll:** Vendor APIs for inventory and control-plane state.
- **Webhook:** Lifecycle and deployment events.
- **Agent SDK:** Semantic lifecycle events and optional correlation context.

Every adapter must declare:
- Supported product/version range.
- Required permissions.
- Data collected.
- Polling interval or push semantics.
- Rate limits and retry strategy.
- Whether the adapter is read-only.
- Known attribution limitations.

## 7. API surface (illustrative)

- `GET /api/v1/agents`
- `GET /api/v1/agents/{agentId}/runs`
- `GET /api/v1/runs/{runId}`
- `GET /api/v1/runs/{runId}/timeline`
- `GET /api/v1/entities/{entityId}`
- `GET /api/v1/entities/{entityId}/relationships`
- `GET /api/v1/entities/{entityId}/impact?from=&to=`
- `GET /api/v1/incidents`
- `GET /api/v1/incidents/{incidentId}`
- `POST /api/v1/investigations`
- `GET /api/v1/policies`
- `POST /api/v1/approvals/{approvalId}/decision`

All endpoints require authentication, tenant scoping, authorization and pagination where applicable. These are proposed routes, not implemented contracts.

## 8. Resilience and backpressure

- OTEL Collector queues and retries should absorb temporary Toagis XV API unavailability.
- Ingestion endpoints must be idempotent where possible.
- Apply per-tenant rate limits and payload size limits.
- Use bounded queues and explicit drop/overflow policies.
- Surface ingestion lag and dropped data as first-class health signals.
- Never allow a noisy tenant to starve all other tenants.
- Separate control-plane availability from telemetry backend availability.

## 9. Observability of Toagis XV itself

Toagis XV must instrument:
- Ingestion throughput, latency, rejected payloads and queue depth.
- Correlation job duration, backlog and unresolved relationship count.
- Query latency and backend error rates.
- Adapter health, last successful poll and API quota status.
- AI investigation latency, model/provider, token usage and cost estimate.
- Action broker execution outcomes and approval latency.

Toagis XV must be able to monitor itself without requiring its own AI investigator to be operational.
