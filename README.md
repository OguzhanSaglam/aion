<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" alt="Toagis XV" height="44">
  </picture>
</h1>

Toagis XV shows what your AI agents are doing and which machines, models and services they depend on while they do it. It is self-hosted and answers one question:

**This agent is slow, stuck, failing or expensive. What is it doing, where is it running, and what does it depend on?**

![Overview: agents on top, the services they call, and the machines that carry both](docs/images/overview.png)

The picture shows simulated data. A new installation starts empty.

## Install

You need a Linux server with Docker, 2 cores and 4 GB of memory, and a domain that points to it.

```sh
cd deploy/docker-compose
./install.sh toagis.example.com
```

The script creates the secrets, starts Toagis XV with TLS and prints a setup token once. Open the address, enter the token and create your organization. **Get started** then takes you to a first run.

Kubernetes, single sign-on and connecting clusters: [docs/INSTALL.md](docs/INSTALL.md). Backup, upgrades and monitoring: [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Send a first run

```python
# pip install https://toagis.example.com/sdk/toagis_agent_sdk-0.1.0.tar.gz
import toagis

toagis.init(endpoint="https://toagis.example.com", token="YOUR_TOKEN")

with toagis.run(agent="my-agent", version="1.0") as run:
    with run.model_call(provider="openai", model="gpt-4o", endpoint="api.openai.com") as call:
        ...  # your model request
        call.usage(input_tokens=812, output_tokens=120)
```

Your Toagis XV server hosts the Python and TypeScript SDKs. Any OpenTelemetry SDK or Collector works too: Toagis XV accepts OTLP over HTTP and reads the GenAI conventions.

## Features

| | |
|---|---|
| Agent runs | Every model call, tool call, handoff and retry on one timeline, with tokens, a cost estimate and where the time went |
| Topology | Agents, services, pods, nodes and GPUs in one drawing. Each line shows whether a link was reported, derived or is only a candidate |
| Incidents | Built-in alert rules and your own. Related alerts become one incident, with Slack and webhook notifications |
| Investigation | Ranked hypotheses from fixed rules. Every claim links to its evidence, and what is not known is listed |
| Model serving and GPUs | Queue depth, KV cache, time to first token, utilization, memory, temperature and power, from your Prometheus |
| Governance | Typed action requests, policies, approvals and an append-only, hash-chained audit log |
| Access | Passwords or OpenID Connect, six roles with project scope, tenant isolation enforced by PostgreSQL |

![Incident: hypotheses with their evidence](docs/images/incident.png)

## Good to know

- **Toagis XV only reads.** Approvals are recorded. There is no code that changes your systems.
- **Prompts and responses are not stored.** They are removed on arrival. Timing, token counts, names and errors are kept.
- **Your data stays where it is.** Metrics stay in your Prometheus. Toagis XV keeps run metadata, the dependency graph, incidents and the audit log in one PostgreSQL database.
- **Nothing is guessed silently.** If Toagis XV cannot prove that an agent ran on a pod, it says so.

## Status

Alpha, 0.1.0. Toagis XV has not had an independent security review, so get one before you use it with sensitive data. It has run against a real Kubernetes 1.38 API, Prometheus 2.45 and PostgreSQL 16, but not yet with a physical GPU. [docs/VERIFICATION.md](docs/VERIFICATION.md) lists what was tested and what was not.

## Development

Needs Node.js 22.22 or newer. No database or Docker is required.

```sh
npm ci
npm run build
npm run simulate   # http://localhost:8080 with a simulated cluster and three hours of history
npm run lint && npm run typecheck && npm test
```

```text
apps/api        HTTP API, OTLP receiver, sign-in; also serves the console
apps/worker     inventory sync, alert rules, notifications, retention
apps/web        console (React)
packages/       domain modules, dependency graph, Python and TypeScript SDKs
adapters/       OpenTelemetry, Kubernetes, Prometheus with NVIDIA DCGM, Linux
deploy/         Docker Compose, Helm chart, Kubernetes reader account
tests/          includes the simulated cluster, used only for tests and development
```

## Documentation

- **Use it:** [install](docs/INSTALL.md), [operate](docs/OPERATIONS.md), [sources and limits](docs/INTEGRATIONS.md)
- **Understand it:** [architecture](docs/ARCHITECTURE.md), [entity model](docs/ENTITY_MODEL.md), [telemetry and correlation](docs/TELEMETRY_AND_CORRELATION.md), [threat model](docs/THREAT_MODEL.md), [decisions](adr/)
- **Plan and design:** [product brief](docs/PRODUCT_BRIEF.md), [requirements](docs/PRD.md), [roadmap](docs/ROADMAP.md), [design system](design/DESIGN_SYSTEM.md), [prompts](prompts/)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Report security problems as described in [SECURITY.md](SECURITY.md), not in a public issue.

## License

[Apache License 2.0](LICENSE). Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
