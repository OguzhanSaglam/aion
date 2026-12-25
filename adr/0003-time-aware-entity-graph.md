# ADR-0003: Use a Time-Aware Entity Graph

- Status: Proposed
- Date: 2026-12-25

## Context
Workloads are rescheduled, deployments change and dependencies evolve. A static graph gives incorrect historical impact results.

## Decision
Represent relationships as tenant-scoped, time-bounded edges with source provenance, confidence and resolution method. Start with relational storage and indexed adjacency queries.

## Consequences
Positive:
- Historical incident impact can be reconstructed.
- Inferred relationships are inspectable.
- No graph database dependency in MVP.

Negative:
- Temporal query logic and edge lifecycle need careful tests.
- Query performance must be benchmarked as graph size grows.
