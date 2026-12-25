# ADR-0001: Start with a Modular Monolith

- Status: Proposed
- Date: 2026-12-25

## Context
Toagis XV spans multiple domains, but early development will be constrained by a small team and rapidly changing entity contracts. Premature microservices increase deployment, debugging and consistency costs.

## Decision
Implement a modular control-plane application with explicit domain boundaries. Run ingestion and background workers as separate processes if needed, but keep shared domain modules in one repository and initially one deployable codebase.

## Consequences
Positive:
- Faster iteration on entity model and correlation.
- Easier local development and integration tests.
- Fewer distributed transactions.

Negative:
- Requires discipline to keep module boundaries clean.
- Some modules may need extraction as scale grows.

Revisit when a domain has distinct scaling, isolation or team ownership needs.
