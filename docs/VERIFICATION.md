# Verification

What was run for this version, and what was not. Update it with each release.

## PRD exit criteria

| Criterion | Status | Where |
|---|---|---|
| A run is ingested and visible | Met, with the real Python and TypeScript SDKs over OTLP protobuf | `sdk.test.ts`, browser run in production mode |
| The run is linked to its pod and node | Met on the simulated cluster and on a real Kubernetes 1.38 API | `scenario.test.ts`, production run below |
| Node and pod metrics appear for the same time | Met on simulated metrics and through a real Prometheus | `scenario.test.ts`, production run below |
| A saturated GPU identifies endpoint and candidate runs | Met on simulated metrics | `scenario.test.ts` |
| A node failure produces an impact list | Met, including runs that never reported an end | `scenario.test.ts` |
| The investigator cites evidence and uncertainty | Met | `scenario.test.ts` |
| Tenant scope and audit | Met, enforced in the database | `security.test.ts` |
| Works with remediation disabled | Met. There is nothing to enable. | `security.test.ts` |

## Run

- Server tests on in-process PostgreSQL and on a PostgreSQL 16 server with a non-superuser owner; component tests: 167 in total.
- API and worker as separate processes with `NODE_ENV=production` on PostgreSQL 16: setup, token, SDK run, console, settings, in a real browser.
- The Dockerfile's build steps outside Docker, and the result as an unprivileged user.
- 80,000 spans over 16 connections without loss; backup and restore into a second database with the audit chain intact.
- Automated accessibility rules (WCAG 2.1 A and AA) on every page. No test with screen reader users.
- **Production run with real servers.** API and worker with `NODE_ENV=production`, PostgreSQL 16, Caddy 2.6 with the Caddyfile from this repository and HTTPS from its own local authority, Prometheus 2.45, node_exporter 1.7, and a Kubernetes 1.38 API server with the real scheduler and controllers. In a browser: setup, both connections, runs from the Python SDK placed on their pod and node, the model call traced to its pod and GPU, an incident, a rule written in the console that fired, an invitation, a password reset, audit export and check.
- Kubernetes adapter against that API, with the account from `deploy/kubernetes/reader.yaml`: inventory, services, a rollout, a node the control plane lost, a refused token, an untrusted certificate. The account cannot read secrets.
- `docker build`, then `install.sh localhost` with that image: PostgreSQL, API, worker and Caddy start with Docker Compose, the API becomes ready over HTTPS, and `backup.sh` runs. The CI workflow repeats this on every push.
- `helm lint`, `helm install --wait`, `helm upgrade` and `helm uninstall` with Helm 4.3 on that API.
- Every metric query against that Prometheus. Host metrics were real. GPU, vLLM and container metrics came from a test exporter that uses their documented names.

The Kubernetes run had no kubelet: a script reported nodes as ready and pods as running. So Helm's objects were accepted and rolled out, but no Toagis XV container ran in them.

## Not run

- A public certificate from Let's Encrypt.
- Toagis XV's containers in a Kubernetes cluster, a physical GPU, a real vLLM server.
- A real Slack workspace or a commercial identity provider. OIDC was tested against a small provider in the test suite.
- An independent security review.
