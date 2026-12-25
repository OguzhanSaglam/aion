# ADR-0004: Read-Only by Default and Approval-Bound Actions

- Status: Proposed
- Date: 2026-12-25

## Context
An agentic operations platform may have access to sensitive infrastructure. Autonomous actions can cause outages or data loss.

## Decision
Collection and investigation are read-only by default. Any write operation must use a typed action catalog, explicit policy evaluation, least-privilege connector and approval workflow. Arbitrary shell commands are prohibited.

## Consequences
Positive:
- Safer adoption and clearer trust boundaries.
- Auditable action lifecycle.

Negative:
- Remediation workflows require additional design and operator steps.
