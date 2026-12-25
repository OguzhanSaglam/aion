# Backend Implementation Prompt

Act as a senior backend engineer. Implement Toagis XV's control-plane API and ingestion modules.

Priorities:
1. Tenant, project, environment and RBAC foundations.
2. OTLP ingestion gateway integration.
3. Agent run projection and trace references.
4. Entity registry and time-aware graph edges.
5. Kubernetes inventory enrichment.
6. Correlation query API.
7. Alert and incident records.
8. Audit trail.

Requirements:
- Validate input schemas and version contracts.
- Enforce tenant authorization at every repository/query boundary.
- Use migrations and indexes intentionally.
- Make ingestion idempotent where feasible.
- Bound payload sizes, cardinality and query windows.
- Preserve source provenance and timestamps.
- Represent unknown values explicitly.
- Avoid storing full prompts/responses by default.
- Add integration and tenant-isolation tests.
- Document retention, deletion and export behavior.

Do not implement arbitrary command execution or autonomous remediation.
