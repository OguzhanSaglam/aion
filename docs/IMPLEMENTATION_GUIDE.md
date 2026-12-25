# Implementation Guide — First Vertical Slice

## 1. Suggested monorepo structure

```text
toagis/
  apps/
    web/
    api/
    worker/
  packages/
    contracts/
    sdk-python/
    sdk-typescript/
    ui/
    graph/
  adapters/
    opentelemetry/
    prometheus/
    kubernetes/
    linux/
  deploy/
    docker-compose/
    helm/
  docs/
  design/
  prompts/
  schemas/
```

## 2. Build order

1. Contracts first: tenant, project, entity, edge, agent run, span reference, alert, incident.
2. Auth and tenant scoping.
3. OTLP ingestion and trace backend integration.
4. Agent run projection from spans/events.
5. Kubernetes inventory and node/pod mapping.
6. Time-aware entity graph.
7. UI: Runs → Run detail → Infrastructure context.
8. Correlation tests with synthetic fixtures.
9. Alert and incident timeline.
10. AI investigator with read-only evidence retrieval.

## 3. First demo scenario

- Deploy a small Kubernetes cluster with one GPU node or a simulated GPU metrics fixture.
- Deploy a model-serving workload.
- Deploy a demo researcher agent that calls the model endpoint and one tool.
- Instrument the agent with OTLP.
- Generate normal runs and a synthetic degraded period.
- Increase model queue depth and GPU utilization in the fixture.
- Verify Toagis XV shows the run timeline, endpoint dependency, pod/node relationship and time-correlated metrics.
- Verify the investigator labels the cause as a hypothesis and cites the queue/GPU/run evidence.
- Verify no remediation action executes.

## 4. Testing layers

- Unit: normalization, identity resolution, policy evaluation, temporal overlap.
- Contract: JSON schema compatibility and event versioning.
- Integration: OTLP ingestion, Prometheus query, Kubernetes API.
- Security: tenant isolation, authorization and secret redaction.
- Load: high-cardinality telemetry, burst ingestion and query contention.
- Failure: backend outage, collector restart, stale adapter, clock skew.
- UX: keyboard navigation, empty/stale states and graph accessibility.

## 5. Key engineering risks

- Cardinality explosion from run IDs and arbitrary labels.
- Incomplete context propagation through third-party tools.
- GPU attribution ambiguity in shared inference servers.
- Different semantics across model-serving platforms.
- Cost of duplicating telemetry already stored elsewhere.
- Tenant leakage in graph traversal or AI retrieval.
- Overly broad adapter permissions.
- Root-cause hallucination or overconfident summaries.

Treat these as design constraints, not later cleanup.
