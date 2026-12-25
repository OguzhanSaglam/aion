# ADR-0006: Keep Metadata of Run Spans, Not Traces

- Status: Accepted
- Date: 2026-12-25

## Context
ADR-0002 says not to rebuild a trace store. A run page still needs its steps when no trace backend is connected.

## Decision
Keep redacted metadata of spans sent to Toagis XV, with a short retention. Rebuild a run from all its stored spans on every batch, so order and repetition do not matter. Full traces go to a trace store through a Collector.

## Consequences
Toagis XV is useful on its own and results are repeatable. Writes per organization are serialized, which caps throughput (see docs/OPERATIONS.md).
