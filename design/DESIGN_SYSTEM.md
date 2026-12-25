# AION Design System — Concept v0.1

## Brand character

- Technical, dependable, precise, calm.
- Avoid sci-fi neon overload and generic chatbot styling.
- AION should look like an operations platform, not a conversational AI toy.

## Color direction

| Token | Suggested value | Usage |
|---|---|---|
| `canvas` | `#0B1020` | Dark application background |
| `surface-1` | `#111A2E` | Primary panels |
| `surface-2` | `#18243B` | Elevated panels |
| `border` | `#263650` | Dividers and outlines |
| `text-primary` | `#E8EEF8` | Main text |
| `text-muted` | `#94A3B8` | Secondary text |
| `accent` | `#55B8C8` | Primary interactive accent |
| `info` | `#60A5FA` | Informational state |
| `success` | `#34D399` | Healthy |
| `warning` | `#FBBF24` | Degraded / warning |
| `critical` | `#FB7185` | Critical / error |

Use semantic tokens in components. Validate contrast ratios before shipping. A light theme may be added after the dark operations theme is coherent.

## Typography

- UI: Inter or a system sans-serif stack.
- Data / IDs: a readable monospace such as JetBrains Mono.
- Use tabular numerals for metrics.
- Keep dense tables at 13–14px equivalent, with clear row height and focus states.

## Components

- `HealthBadge`: text + icon + semantic color.
- `MetricTile`: label, value, delta, sparkline, freshness.
- `EntityChip`: kind icon, entity name and status.
- `TimeRangePicker`: presets and custom range.
- `TraceWaterfall`: nested spans and durations.
- `DependencyGraph`: zoom, pan, expand, filter and accessible outline.
- `EvidenceReference`: source type, timestamp, query/deep link.
- `ConfidenceLabel`: measured / deterministic / inferred / unknown.
- `ActionRiskCard`: action, scope, risk, preconditions and approval.
- `DataFreshness`: last update and stale state.

## Interaction rules

- Every interactive element has hover, focus, disabled and loading states.
- Keyboard users can traverse all core views.
- Graph operations have a list/tree alternative.
- Destructive actions require confirmation and explicit scope.
- Empty, loading, stale, partial-data and error states are designed intentionally.
- Avoid animations that interfere with rapid incident triage.
