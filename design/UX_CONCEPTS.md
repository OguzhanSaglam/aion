# Toagis XV UX Concepts and Screen Specifications

## 1. Experience direction

Toagis XV should feel like a serious infrastructure operations console with a distinct agent-execution layer. The interface is information-dense but calm: clear hierarchy, restrained color, compact tables, strong typography, and a graph that is useful rather than decorative.

The primary user journey is **symptom → execution → infrastructure → dependency → evidence → safe action**.

## 2. Global navigation

Left navigation:
- Overview
- Agent Runs
- Agents
- Infrastructure
  - Clusters
  - Nodes & Hosts
  - Kubernetes
  - Containers
  - GPUs
  - Network
  - Storage
- Model Serving
- Dependencies
- Incidents
- Investigations
- Policies & Approvals
- Integrations
- Settings

Global header:
- Tenant / project / environment selector.
- Time range selector.
- Search / command palette.
- Ingestion health indicator.
- Notifications.
- User / role menu.

## 3. Screen A — Operations Overview

Purpose: answer “Is the system healthy, and what needs attention?”

Layout:
- Top row: active agent runs, failed runs, p95 agent latency, model queue depth, infrastructure health, open incidents.
- Main left: service-and-agent topology mini-map.
- Main right: active incidents ranked by severity and affected runs.
- Bottom: agent throughput vs infrastructure saturation timeline.
- Side panel: recent changes, deployments and adapter health.

Interactions:
- Selecting a metric applies a time filter.
- Selecting an incident opens its investigation.
- Selecting a topology node opens entity detail.
- Every KPI links to the underlying query and data source.

## 4. Screen B — Agent Runs

Table columns:
- Status
- Agent / version
- Run ID
- Started / duration
- Model
- Input / output tokens
- Tool calls
- Infrastructure context
- Project / environment

Filters:
- Status, agent, model, provider, project, environment, duration, error type, time range.

Run detail:
- Header: run status, duration, model, token totals, estimated cost.
- Execution timeline: run → steps → model calls → tools → retries → handoffs.
- Trace waterfall with parent/child spans.
- Resource context card: pod, container, node, host, model endpoint.
- Correlated metrics strip: CPU, memory, GPU and network during run.
- Logs and errors panel.
- “Investigate” action that opens an evidence-grounded investigation.

## 5. Screen C — Infrastructure Topology

Purpose: show the relationship chain from physical infrastructure to agent execution.

Suggested composition:
- Left: cluster/node tree.
- Center: graph canvas with node → namespace → pod → agent/run → endpoint → GPU/dependencies.
- Right: selected entity inspector.
- Bottom: time-series strip for selected entity.

Node card states:
- Healthy, degraded, critical, unknown.
- Kind icon and name.
- One or two key metrics.
- Freshness indicator.
- Count of active workloads / agents.

Graph interactions:
- Expand/collapse neighbors.
- Filter by entity type.
- Select time window.
- Toggle “show only active execution paths”.
- Highlight dependency path from selected run to selected resource.
- Show edge provenance and confidence on click.

Avoid rendering every resource at once. Use progressive expansion, clustering and search.

## 6. Screen D — GPU Fleet

Fleet summary:
- Device count and health.
- Utilization distribution.
- VRAM usage distribution.
- Temperature and power where supported.
- Top inference endpoints by queue / throughput.

GPU detail:
- Device identity, driver/runtime metadata and host.
- Utilization, VRAM, temperature, power charts.
- Process table (when supported).
- Serving workloads and model endpoints.
- Impacted agent runs for selected time range.
- Attribution explanation: measured / inferred / unavailable.

Critical UX rule: never display “Agent X uses 12 GB VRAM” unless the source supports that attribution. Otherwise show “endpoint dependency” or “estimated share” with a clear label.

## 7. Screen E — Incident & Investigation

Incident header:
- Severity, state, first seen, last updated.
- Primary symptom and affected scope.
- Affected agents/runs and infrastructure entities.
- Related changes and deployments.

Investigation timeline:
- Alert fired.
- Metric crossed threshold.
- Model endpoint queue increased.
- Agent latency increased.
- Pod restarted / node degraded.
- Operator action / approval.

AI investigation panel:
- Summary.
- Ranked hypotheses.
- Evidence list with deep links.
- Counter-evidence / unknowns.
- Suggested next checks.
- Proposed actions, each with risk and approval requirements.

AI output must visually separate **observed facts**, **inferences** and **recommendations**.

## 8. Screen F — Policy & Approvals

- Policy list with scope, enabled state and last modified.
- Action catalog with typed inputs and risk levels.
- Pending approvals with requester, target, impact and expiry.
- Approval detail with preconditions, dry-run output, rollback/compensation and audit history.
- Global “read-only mode” switch controlled by administrators.

No action should be available from an AI chat response without a corresponding typed action object and policy evaluation.

## 9. Screen G — Integrations

Connector cards:
- OpenTelemetry
- Prometheus
- Kubernetes
- Linux / Windows
- NVIDIA / AMD GPU
- VMware
- Nutanix
- Model servers
- Databases / Redis / brokers

Each connector shows:
- Connection status.
- Last successful collection.
- Required permissions.
- Data types collected.
- Version compatibility.
- Known limitations.
- Test connection / rotate credential / disable.

## 10. Responsive behavior

- Desktop is the primary operations workspace.
- Tablet supports triage and read-only investigation.
- Mobile supports alerts, incident summaries and approvals; complex graph editing is not a mobile-first workflow.
- Graph must have an accessible list/tree alternative.
- Do not rely on color alone for health state.
