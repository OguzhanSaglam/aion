# Changelog

## 0.1.0-alpha.1 (unreleased)

First implementation.
- Renamed from AION to Toagis XV, with a new logo. Environment variables, packages, span attributes and headers now start with `toagis`. A database created under the old name is not migrated.
- Console redesign: copper on white, a dark theme, one typeface, no cards or decorative icons. See `design/DESIGN_SYSTEM.md`.
- Alert rules of your own on any collected metric, resource state, failure rate or run time, optionally limited by name.
- Password reset links from an admin, signing out other devices, audit log export with hashes.
- Fixed: an alert kept firing forever when its rule was turned off. A rule that watches for low values recorded the highest one.
- Fixed: the Python SDK's `flush()` returned True when a delivery had failed.
- OTLP/HTTP receiver for traces and logs, run projection, latency breakdown, cost estimates.
- Kubernetes, Prometheus, NVIDIA DCGM and Linux adapters; time-aware dependency graph and impact queries.
- Alert rules, incidents, Slack and webhook notifications, rule-based investigations with cited evidence, optional language model wording.
- Typed action catalog, policies and approvals. Nothing is executed.
- Password accounts and OIDC, invitations, roles with project scope, row-level tenant isolation, hash-chained audit log.
- Web console, Python and TypeScript SDKs, Docker Compose and Helm deployment.

## Blueprint
- Initial Toagis XV product and architecture blueprint.
- Product requirements and MVP roadmap.
- UX concepts and design system.
- Prompt pack for product, architecture, design, engineering and operations agents.
- Draft JSON Schemas for core entities and investigation results.
- Proposed architecture decision records.
