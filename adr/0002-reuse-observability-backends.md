# ADR-0002: Reuse Established Observability Backends

- Status: Proposed
- Date: 2026-12-25

## Context
Metrics, logs and traces have different storage and query characteristics. Reimplementing these systems is outside Toagis XV's core differentiation.

## Decision
Use OpenTelemetry for collection and standard protocols to integrate Prometheus-compatible metrics, trace backends and log backends. Toagis XV stores normalized metadata, graph relationships, incidents and references. Add analytical storage only when justified by workload evidence.

## Consequences
Positive:
- Faster time to value.
- Existing ecosystem and operational expertise.
- Customers can reuse existing telemetry.

Negative:
- Query capabilities vary by configured backend.
- Integration testing must cover supported backend combinations.
