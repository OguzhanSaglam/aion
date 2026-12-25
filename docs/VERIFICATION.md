# Verification

What was run for this version, and what was not. Update it with each release.

## PRD exit criteria

| Criterion | Status | Where |
|---|---|---|
| A run is ingested and visible | Met, with the real Python and TypeScript SDKs over OTLP protobuf | `sdk.test.ts`, browser run in production mode |
| The run is linked to its pod and node | Met on the simulated cluster | `scenario.test.ts` |
| Node and pod metrics appear for the same time | Met on simulated metrics | `scenario.test.ts` |
| A saturated GPU identifies endpoint and candidate runs | Met on simulated metrics | `scenario.test.ts` |
| A node failure produces an impact list | Met, including runs that never reported an end | `scenario.test.ts` |
| The investigator cites evidence and uncertainty | Met | `scenario.test.ts` |
| Tenant scope and audit | Met, enforced in the database | `security.test.ts` |
| Works with remediation disabled | Met. There is nothing to enable. | `security.test.ts` |

## Run

- Server tests on in-process PostgreSQL and on a PostgreSQL 16 server with a non-superuser owner; component tests: 159 in total.
- API and worker as separate processes with `NODE_ENV=production` on PostgreSQL 16: setup, token, SDK run, console, settings, in a real browser.
- The Dockerfile's build steps outside Docker, and the result as an unprivileged user.
- 80,000 spans over 16 connections without loss; backup and restore into a second database with the audit chain intact.
- Automated accessibility rules (WCAG 2.1 A and AA) on every page. No test with screen reader users.
- Helm templates rendered with a stand-in for Helm, and the result parsed.

## Not run

- `docker build`, the Compose stack and the TLS certificate from Caddy. The CI workflow does the first two.
- `helm install` on a cluster.
- A live Kubernetes API, a real Prometheus server, a physical GPU, a real vLLM server.
- A real Slack workspace or a commercial identity provider. OIDC was tested against a small provider in the test suite.
- An independent security review.
