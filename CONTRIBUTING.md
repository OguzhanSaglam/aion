# Contributing to AION

Thanks for your interest.

## Before opening an issue
- Search existing issues and discussions.
- Include the AION version/commit, deployment mode and relevant adapter version.
- Remove secrets, customer identifiers and sensitive telemetry from logs.

## Pull requests
- Keep changes focused.
- Include tests and documentation.
- Update schemas and compatibility notes when contracts change.
- Add an ADR for foundational architecture changes.
- Do not add credentials, production endpoints or customer data.
- Include licensing/provenance information for new assets.

## Code expectations
- Prefer typed contracts.
- Enforce tenant scope at repository boundaries.
- Preserve telemetry provenance and timestamps.
- Avoid high-cardinality metric labels.
- Treat external telemetry as untrusted input.
- Keep read-only behavior as the default.

## Design proposals
For major features, open a proposal describing problem, user, workflow, data model, security impact, operational cost and MVP scope.
