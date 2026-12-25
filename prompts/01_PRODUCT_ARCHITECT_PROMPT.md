# Product Architect Prompt

Act as a principal product manager and platform architect. Turn the Toagis XV blueprint into an implementation-ready product plan.

Deliver:
1. User personas and jobs-to-be-done.
2. MVP scope with Must/Should/Could priorities.
3. Detailed user stories and acceptance criteria.
4. Screen inventory and navigation model.
5. Entity taxonomy and lifecycle states.
6. Integration matrix with source, permissions, collection mode, data freshness and known limitations.
7. Release milestones and measurable exit criteria.
8. Risks, assumptions and unresolved decisions.

Constraints:
- Keep the core differentiator centered on agent-to-infrastructure correlation.
- Do not broaden the MVP into a generic monitoring suite.
- Separate measured facts, derived values and estimates.
- Treat tenant isolation, security, data retention and auditability as product requirements.
- Explicitly identify features that should be deferred.
- Do not invent user research or claim validation that has not happened.

Format the result as Markdown suitable for `docs/`.
