# Toagis XV Delivery Roadmap

## Phase 0 — Foundation (2–3 weeks)

- Confirm project name, license, governance and repository structure.
- Freeze v0.1 entity taxonomy and event contracts.
- Create architecture decision records.
- Build design tokens and clickable low-fidelity prototype.
- Establish CI, lint, tests, security scanning and contribution templates.

Exit: reviewed blueprint and working development skeleton.

## Phase 1 — Vertical slice (4–8 weeks)

- Tenant/project/environment model.
- OIDC-ready auth abstraction and RBAC.
- OTLP ingestion.
- Agent run model and trace timeline.
- Linux + Kubernetes collector path.
- Entity registry and deterministic graph edges.
- Agent run → pod → node navigation.
- Overview, runs, node and topology screens.

Exit: demo run is traceable to its infrastructure context.

## Phase 2 — Operational correlation (4–8 weeks)

- Alert rules and incidents.
- Model endpoint and inference server entities.
- GPU telemetry integration.
- Correlated metric overlays.
- Blast-radius query.
- Evidence-linked investigation summaries.
- Adapter health and data freshness.

Exit: synthetic GPU saturation or node failure can be investigated end-to-end.

## Phase 3 — Enterprise adapters and governance (6–12 weeks)

- Windows, VMware and Nutanix adapters.
- More model server and database integrations.
- Tenant quotas, audit export, SSO hardening.
- Policy engine and approval UI.
- Helm charts, upgrade strategy and backup/restore docs.

Exit: controlled pilot in a multi-team environment.

## Phase 4 — Safe automation and scale

- Typed action catalog.
- Dry-run and precondition engine.
- Approval-bound remediation.
- Event bus and ClickHouse where scale justifies it.
- Capacity planning and anomaly detection.
- MSP / delegated tenant management.

Exit: optional automation with measurable guardrails and rollback plans.

## Delivery discipline

Each phase should include:
- Threat-model review.
- Schema migration and compatibility plan.
- Load and failure testing.
- Documentation updates.
- Observability for the new component.
- A demo scenario and acceptance checklist.
