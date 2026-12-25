# Toagis XV Design System — v0.2

## Brand character

- Technical, dependable, precise, calm.
- Avoid sci-fi neon overload and generic chatbot styling.
- Toagis XV should look like an operations platform, not a conversational AI toy.

## Direction

The console reads like a section drawing on white paper. Structure comes from hairlines, alignment and type. There are no cards, no gradients and no shadows except under things that float. Icons appear only where a word does not fit.

- **Copper is the product.** The masthead, the agents in the drawing, primary buttons and links. It never signals a state.
- **Healthy is quiet.** A healthy resource has a small gray dot. Color appears when something needs attention.
- **One memorable element.** The section drawing: agents on top, the services they call, and the machines that carry both. A line's stroke says how the link is known: solid for reported, dashed for derived, dotted for a candidate.

## Logo

Roman numerals are traditionally drawn between two rules. In the mark the rules are the layers of a running system and the strokes are the links between them. The numerals belong to the name, so the full logo is the word Toagis followed by the mark, with the mark as tall as the capital T. Where there is no room, the mark stands alone.

- `docs/images/logo.svg` on light, `docs/images/logo-dark.svg` on dark, `apps/web/public/icon.svg` for tabs and small tiles.
- Copper on paper, white on copper. No outline, shadow or gradient.

## Color

Components use roles from `apps/web/src/styles.css`, never raw values. Every pair is checked for WCAG AA in both themes.

| Role | Light | Dark | Usage |
|---|---|---|---|
| `paper` | `#FFFFFF` | `#171210` | Page |
| `field` | `#F6F3F1` | `#201917` | Index, machines, code |
| `ink` | `#211A17` | `#F1E9E4` | Text and section rules |
| `mast` | `#94400F` | `#4A1F0A` | Masthead |
| `accent` | `#B04B11` | `#F0935A` | Actions, links, single-series charts |
| `agent` | `#BA5618` | `#AE5420` | Agents in the drawing |
| `warning-mark` | `#DBA800` | `#E8BD2A` | Warning. Gold, so it stays apart from copper |
| `critical` | `#A80F3C` | `#FF7D98` | Critical, failed. Crimson, for the same reason |

Each state also has its own shape: dot, triangle, diamond, half disc, ring.

## Typography

- One family, Archivo, with its width axis: wider for headings, narrower for tables and the drawing.
- JetBrains Mono for code, queries and identifiers people copy.
- Tabular numerals wherever numbers are compared.

## Components

- `Status`: shape + word, with color only when something is wrong.
- `Figure`: label, value and a note, in one ruled row.
- `EntityLink`: a name. It gains a mark when the resource needs attention.
- `Section`: a heading on a rule. The only container for data.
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
