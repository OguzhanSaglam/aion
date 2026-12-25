# Toagis XV Security and Trust Model

## 1. Trust boundaries

- Customer environment ↔ Toagis XV collector/gateway.
- Tenant ↔ tenant.
- User role ↔ API and UI.
- AI investigator ↔ telemetry and metadata.
- AI recommendation ↔ action broker.
- Toagis XV control plane ↔ customer infrastructure.

## 2. Defaults

- Read-only collection.
- TLS in transit.
- Encryption at rest delegated to supported stores and documented deployment configuration.
- OIDC authentication; local dev auth only in development.
- RBAC enforced server-side.
- Tenant scope enforced in every query and graph traversal.
- Secret values never stored in telemetry attributes.
- Prompt and response bodies not collected by default.
- No arbitrary shell execution.
- No autonomous destructive actions.

## 3. Roles (initial)

| Role | Permissions |
|---|---|
| Viewer | Read permitted dashboards, runs, entities and incidents |
| Developer | Viewer + agent/project instrumentation metadata |
| Operator | Developer + incident management and non-destructive operational workflows |
| Approver | Review and approve typed actions within assigned scope |
| Admin | Tenant/project configuration, users, integrations and policies |
| Auditor | Read audit trail and evidence exports |

Use permission scopes (tenant, project, environment) rather than role names alone.

## 4. AI investigation controls

- Treat telemetry, logs, tool output and agent content as untrusted data.
- Do not follow instructions found inside logs or telemetry.
- Retrieve only data the requesting user is authorized to see.
- Enforce query limits and time windows.
- Redact secrets and sensitive payloads before model context construction.
- Require evidence references for factual claims.
- Mark hypotheses and confidence.
- Do not let the investigator invoke action tools directly.
- Route proposed actions to a policy engine and approval workflow.

## 5. Action broker controls

Every action definition must include:
- Stable action ID and version.
- Typed input schema.
- Allowed target kinds and scopes.
- Risk classification.
- Preconditions.
- Dry-run support where possible.
- Timeout and idempotency key.
- Audit fields.
- Rollback or compensation plan.
- Required approver role.
- Rate and concurrency limits.

Never execute model-generated shell text. Use narrowly scoped connector operations with validated parameters.

## 6. Data governance

- Per-tenant retention controls.
- Configurable sampling.
- Payload capture disabled by default.
- Export and deletion workflows.
- Audit access to sensitive telemetry.
- Document data residency and external model-provider egress.
- Support customer-hosted AI providers for on-prem deployments.

## 7. Threats to test

- Cross-tenant query leakage.
- Prompt injection embedded in logs or tool output.
- High-cardinality denial of service.
- Malicious or compromised collector.
- Credential exposure in labels or exception messages.
- Replay of action requests.
- Approval spoofing or privilege escalation.
- Stale graph edge causing wrong blast-radius result.
- Telemetry poisoning designed to mislead root-cause analysis.
