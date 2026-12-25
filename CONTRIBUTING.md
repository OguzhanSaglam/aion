# Contributing to Toagis XV

Thanks for your interest.

## Before opening an issue
- Search existing issues and discussions.
- Include the Toagis XV version/commit, deployment mode and relevant adapter version.
- Remove secrets, customer identifiers and sensitive telemetry from logs.

## Pull requests
- Keep changes focused.
- Include tests and documentation.
- Update schemas and compatibility notes when contracts change.
- Add an ADR for foundational architecture changes.
- Do not add credentials, production endpoints or customer data.
- Include licensing/provenance information for new assets.

## Working on the code
`npm ci`, then `npm run simulate` for a console with simulated data. Before a pull request run
`npm run lint`, `npm run typecheck` and `npm test`. To run the server tests on a real server, set
`TEST_DATABASE_URL`. Database changes are new files in `packages/core/migrations`; never edit one that
was released. Every new tenant-owned table needs `tenant_id` and a row-level security policy, which a
test checks.

## Code expectations
- Prefer typed contracts.
- Enforce tenant scope at repository boundaries.
- Preserve telemetry provenance and timestamps.
- Avoid high-cardinality metric labels.
- Treat external telemetry as untrusted input.
- Keep read-only behavior as the default.

## Design proposals
For major features, open a proposal describing problem, user, workflow, data model, security impact, operational cost and MVP scope.
