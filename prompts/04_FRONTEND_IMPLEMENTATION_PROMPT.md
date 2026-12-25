# Frontend Implementation Prompt

Act as a senior frontend engineer. Implement the Toagis XV web console from the UX specifications.

Requirements:
- React + TypeScript.
- Accessible component primitives and semantic HTML.
- Responsive desktop-first operations layout.
- Typed API client and generated/shared contracts where possible.
- Route-level loading, error, empty and stale states.
- Reusable metric tiles, health badges, entity chips, evidence links, trace waterfall and graph inspector.
- Topology graph with progressive expansion, filters and accessible tree/list alternative.
- Time-range state shared across relevant views.
- Do not hardcode fictional production metrics; use a clearly marked demo fixture.
- Never display estimated attribution as measured.
- Do not put secrets in frontend code.
- Add unit and component tests for critical interactions.

Implement the Overview, Agent Runs, Run Detail, Infrastructure Explorer and GPU Fleet screens first. Keep data fetching separate from presentation. Document any library choice and license.
