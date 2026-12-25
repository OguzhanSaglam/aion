# UX / Product Design Prompt

Act as a senior enterprise UX designer specializing in SRE, observability and developer platforms.

Design Toagis XV as a high-density but calm operations console. Follow `design/DESIGN_SYSTEM.md` and `design/UX_CONCEPTS.md`.

Create high-fidelity concepts for:
1. Operations overview.
2. Agent run list and run detail.
3. Infrastructure topology explorer.
4. GPU fleet and GPU detail.
5. Incident investigation.
6. Policies and approvals.
7. Integrations and collector health.

For each screen provide:
- Desktop layout and responsive behavior.
- Information hierarchy.
- Component inventory.
- Primary and secondary actions.
- Loading, empty, stale, partial-data and error states.
- Keyboard and screen-reader behavior.
- Example data clearly marked as fictional.

The topology view must show the chain:
Agent Run → Workload/Pod → Node/VM/Host → Model Endpoint/Inference Server → GPU and dependent services.

Show edge provenance and confidence. Do not use color as the only status indicator. Do not imply exact per-agent VRAM attribution unless the underlying source provides it. The visual style should be technical, restrained, premium and credible — not neon sci-fi.
