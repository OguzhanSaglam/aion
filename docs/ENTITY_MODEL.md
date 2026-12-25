# Toagis XV Entity and Relationship Model

## 1. Design requirements

The graph must be **time-aware, tenant-scoped and evidence-backed**. An agent may move between pods, a pod may be rescheduled, and a model endpoint may be redeployed. A timeless edge would produce incorrect incident impact results.

Each entity has:
- `id`: Toagis XV-generated stable identifier.
- `tenant_id`: security boundary.
- `kind`: typed entity kind.
- `external_ids`: source-native identifiers.
- `labels`: normalized key/value metadata with cardinality controls.
- `observed_at`: last observation time.
- `first_seen_at`, `last_seen_at`.
- `status`: normalized state plus source state.
- `source_refs`: adapter and source identifiers.

Each relationship has:
- `from_entity_id`, `to_entity_id`.
- `relationship_type`.
- `valid_from`, `valid_to` (nullable while active).
- `observed_at`.
- `source`: OTLP, Kubernetes API, exporter, vendor API, manual mapping.
- `confidence`: 0.0–1.0.
- `evidence_refs`: trace IDs, metric labels, API object versions or event IDs.
- `resolution_method`: direct, deterministic enrichment, heuristic, manual.
- `tenant_id`.

## 2. Entity types

| Domain | Entity kinds |
|---|---|
| Organization | tenant, project, environment |
| Agent | agent, agent_version, agent_run, task, step |
| Model | model_provider, model, model_endpoint, inference_server |
| Tool | tool, mcp_server, api_service |
| Compute | datacenter, cluster, host, operating_system, vm, hypervisor |
| Container | kubernetes_cluster, namespace, node, workload, pod, container, process |
| GPU | gpu_device, gpu_partition, gpu_process (when source supports it) |
| Network | network_interface, network, load_balancer, service_endpoint |
| Storage | storage_system, volume, datastore |
| Data services | database, cache, message_broker, queue |
| Operations | alert, incident, deployment, action, approval |

## 3. Relationship types

- `RUNS_AS`: agent run is executed by runtime/workload identity.
- `SCHEDULED_ON`: pod or VM is scheduled on node/host.
- `CONTAINS`: host contains VM; pod contains container; container contains process.
- `CALLS`: run or span calls model endpoint, tool or service.
- `SERVED_BY`: model endpoint served by inference server/workload.
- `USES_DEVICE`: process/server uses GPU device.
- `CONNECTS_TO`: service or workload connects to dependency.
- `MOUNTS`: workload mounts volume.
- `DEPENDS_ON`: logical dependency.
- `DELEGATES_TO`: agent run delegates to child run.
- `OBSERVED_BY`: entity observed by adapter/collector.
- `AFFECTED_BY`: run/workload affected by incident (derived edge).
- `DEPLOYED_AS`: logical service maps to deployed workload.

## 4. Example graph

```mermaid
flowchart TD
  RUN["Agent Run: 8f21"] -->|RUNS_AS| POD["Pod: researcher-7"]
  POD -->|SCHEDULED_ON| NODE["K8s Node: gpu-node-02"]
  NODE --> HOST["Host: GPU Server 02"]
  POD -->|CALLS| ENDPOINT["Model Endpoint: qwen-prod"]
  ENDPOINT -->|SERVED_BY| SERVER["Inference Server"]
  SERVER -->|USES_DEVICE| GPU["GPU 0 / GPU 1"]
  RUN -->|CALLS| MCP["MCP Tool Server"]
  MCP -->|CONNECTS_TO| DB["PostgreSQL"]
```

## 5. Correlation algorithm

Recommended order of trust:

1. **Explicit context:** Toagis XV SDK injects `toagis.tenant_id`, `toagis.agent.id`, `toagis.run.id` and W3C trace context into supported runtime boundaries.
2. **Trace resource attributes:** OTLP resource attributes include Kubernetes namespace, pod UID, container ID, host ID or service instance ID.
3. **Orchestrator identity:** Kubernetes API maps pod UID → node name → node UID; container runtime maps container ID → pod UID.
4. **Process identity:** host agent/eBPF or process exporter maps PID + start time + cgroup/container ID. PID alone is never a durable identity.
5. **Model server identity:** endpoint labels, deployment labels, service discovery and inference server telemetry.
6. **Heuristic mapping:** temporal overlap, endpoint address and labels may suggest a relationship, but it must be marked heuristic with lower confidence.
7. **Manual mapping:** operator can define a mapping, with audit and provenance.

## 6. GPU attribution caveat

GPU metrics are not universally attributable to individual agent runs. Device utilization and VRAM may be reported at device, partition, process or context level depending on vendor, driver, runtime, MIG/vGPU mode and exporter. Shared inference servers can serve many agent runs concurrently.

Toagis XV should distinguish:
- Device-level measured utilization.
- Process-level measured memory/utilization, if exposed.
- Inference-server queue/concurrency metrics.
- Request-level model latency/token throughput.
- Estimated allocation based on request concurrency or runtime telemetry.

Never label a request-level estimate as measured per-agent VRAM. The UI must show attribution method and confidence.

## 7. Temporal queries

For an incident window `[T1, T2]`, only traverse edges whose validity overlaps the requested time range. A relationship that exists now may not have existed during a past incident.

Suggested query semantics:
- `impact(entity, window, direction=downstream)`
- `execution_context(run_id, timestamp)`
- `resource_consumers(device_id, window)`
- `dependency_path(source_id, target_id, window)`

## 8. Cardinality and identity safety

- Avoid raw prompt text, user IDs and arbitrary request IDs as metric labels.
- Put high-cardinality identifiers in trace/event attributes or indexed event stores, not Prometheus labels.
- Normalize external IDs while preserving the original source identifier.
- Tenant ID must be applied before graph traversal and before any AI retrieval.
- Use TTL and lifecycle cleanup for ephemeral pod/container/process entities.
