# System Architect Prompt

Act as a principal distributed-systems architect. Design Toagis XV using the repository blueprint.

Produce:
- C4 context, container and component diagrams in Mermaid.
- Deployment topologies for local development, single-cluster production and multi-cluster enterprise.
- Service/module boundaries and synchronous/asynchronous interactions.
- Data ownership and storage decisions.
- OTLP ingestion and adapter patterns.
- Tenant isolation strategy across API, stores, graph traversal and AI retrieval.
- Backpressure, retry, idempotency and failure-mode design.
- Scalability assumptions and capacity model.
- ADRs for every foundational technology decision.

Challenge unnecessary microservices and unnecessary databases. Prefer a modular monolith until operational evidence justifies decomposition. Reuse customer telemetry backends where possible. Clearly mark assumptions and verify current upstream compatibility before selecting versions.
