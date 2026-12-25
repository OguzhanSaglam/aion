# ADR-0007: Enforce Tenant Isolation in PostgreSQL

- Status: Accepted
- Date: 2026-12-25

## Context
Tenant leakage is release-blocking, and a filter in application code can be forgotten.

## Decision
Repository functions take a transaction bound to one tenant. It switches to the role `toagis_app` and sets the tenant for row-level security policies. A separate function without isolation exists for sign-in, token lookup and the worker's tenant list.

## Consequences
A missing filter shows nothing instead of too much. The database user needs `CREATEROLE` once. Project scope remains an application rule.
