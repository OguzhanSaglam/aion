# Toagis XV Product Brief

## 1. Product statement

Toagis XV is an open-source, agent-centric observability and operations platform. It provides a unified operational view of AI agent behavior and the infrastructure that executes it. The system correlates agent runs, model inference, tools, APIs and data services with hosts, VMs, containers, Kubernetes workloads, GPUs, networks and storage.

## 2. Problem

AI systems create a visibility gap between application-level agent telemetry and infrastructure-level monitoring.

Traditional infrastructure monitoring can show a GPU at 96% utilization, but may not explain which agent runs are affected. Agent tracing can show a long model call, but may not reveal that the inference server is queueing requests because VRAM is exhausted. Logs, metrics, traces and agent events often live in separate tools and use incompatible identities.

The result is slow diagnosis, weak resource attribution, unclear cost ownership and risky manual intervention.

## 3. Desired outcome

An operator should be able to select any agent run or infrastructure resource and navigate both directions through a trustworthy relationship graph:

- Agent run → agent → process/workload → container/pod → node/VM/host → GPU/storage/network.
- Agent run → model call → model endpoint → inference server → GPU(s).
- Agent run → tool/MCP call → service/API → database/queue/network dependency.
- Infrastructure incident → affected workloads → affected agents → affected runs/tasks/users.

Toagis XV should explain the relationship, its time validity, evidence source and confidence.

## 4. Target users

| Persona | Primary need | Typical tasks |
|---|---|---|
| SRE / Platform Engineer | Service and infrastructure reliability | Find bottlenecks, correlate incidents, inspect node and workload health |
| AI Platform Engineer | Model serving and agent runtime operations | Track inference queues, GPU pressure, token throughput and model endpoint health |
| Agent Developer | Understand agent execution | Debug runs, tool calls, handoffs, retries and context growth |
| FinOps / Engineering Manager | Resource and cost accountability | Compare token cost, GPU-hours, utilization and cost by team/project/agent |
| MSP / Enterprise Operator | Multi-customer operations | Tenant isolation, delegated access, fleet overview and audit trail |
| Security / Compliance | Controlled operations and evidence | Review telemetry access, secrets handling, approvals and audit events |

## 5. Jobs to be done

1. When an agent run is slow, identify whether the delay is in planning, model inference, tool execution, queueing or infrastructure.
2. When GPU memory is saturated, identify affected endpoints, workloads and agent runs with attribution confidence.
3. When a node or VM fails, enumerate impacted agents, runs and dependencies during the incident window.
4. When an agent repeatedly restarts, correlate lifecycle events, container restarts, logs and deployment changes.
5. When a run delegates work, follow the parent/child execution tree without losing trace context.
6. When a cost spike occurs, break down tokens, model usage and infrastructure consumption by project and agent.
7. When an incident occurs, produce an evidence-backed investigation and propose policy-compliant next steps.

## 6. Differentiation

- Agent runs are first-class entities, not merely span names.
- Infrastructure and agent entities share a time-aware graph.
- Correlation is explicit and inspectable, with provenance and confidence.
- AI investigation is grounded in telemetry and must cite evidence.
- Operations are policy-controlled; autonomous write actions are never silently enabled.

## 7. Product boundaries

Toagis XV is not intended to:
- Replace Kubernetes, VMware, Nutanix or cloud control planes.
- Become a full general-purpose SIEM in the first release.
- Reimplement Prometheus, OpenTelemetry, Loki or Tempo.
- Guarantee exact per-agent GPU memory attribution on every driver/runtime combination.
- Execute arbitrary shell commands as an AI side effect.
- Train or host foundation models as a core requirement.
- Claim that an inferred root cause is certain when evidence is incomplete.

## 8. North-star metrics

- Median time to identify the responsible dependency for a slow/failing agent run.
- Percentage of agent runs with a complete execution-to-infrastructure path.
- Percentage of incidents with evidence-backed impact mapping.
- Time from alert to validated incident hypothesis.
- False-positive rate for agent-to-workload and workload-to-GPU attribution.
- Telemetry ingestion delay and query latency.
- Cost per million spans/events and per monitored node.
- Adoption: connected agents, connected infrastructure resources and active projects.

## 9. Product quality bar

Toagis XV should be:
- Deployable in a private/on-premises environment.
- Useful with partial telemetry and mixed vendor environments.
- Observable itself, including collector health and ingestion lag.
- Safe to operate in read-only mode.
- Accessible via keyboard and screen reader for core workflows.
- Explainable: every AI statement should link to supporting evidence.
