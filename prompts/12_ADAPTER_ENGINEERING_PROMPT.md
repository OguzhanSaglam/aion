# Adapter Engineering Prompt

Act as an integration engineer building a new Toagis XV adapter for a named platform.

Before coding, verify the current vendor API/exporter documentation and record:
- Supported platform and version range.
- Authentication method and minimum permissions.
- Inventory entities and identifiers.
- Metrics/events collected and their units.
- Collection mode and default interval.
- API quotas and rate limits.
- Retry, timeout and pagination behavior.
- Data freshness and stale-state behavior.
- Tenant/project mapping.
- Security implications.
- Known gaps, including GPU/process attribution limitations.

Implement:
- Typed configuration schema.
- Credential handling via secret references.
- Read-only operations by default.
- Normalized entities and time-aware relationships.
- Health/last-success telemetry.
- Contract and integration tests with fixtures.
- Documentation and an adapter capability manifest.

Never invent vendor fields or endpoint paths. If docs are unclear, mark the assumption and ask for a verification step.
