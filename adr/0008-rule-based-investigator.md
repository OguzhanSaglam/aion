# ADR-0008: Rules Investigate, a Language Model May Only Reword

- Status: Accepted
- Date: 2026-12-25

## Context
Investigations must cite evidence, admit uncertainty and resist instructions hidden in telemetry. They must also work on premises without a model.

## Decision
A fixed procedure collects evidence, compares it with the time before and ranks hypotheses. An optional model can reword and reorder the result. Its output is validated and cannot add evidence, raise confidence or propose actions.

## Consequences
Results are repeatable and testable. Causes that no rule describes are not found; the investigation then says that the evidence is insufficient.
