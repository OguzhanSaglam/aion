# Release Readiness Prompt

Review the Toagis XV repository before a public alpha release.

Check:
- License and third-party notices.
- README accuracy and setup reproducibility.
- Architecture and schema consistency.
- Tenant isolation and authentication.
- Secrets and sample-data hygiene.
- CI, tests, linting and dependency scanning.
- Container image and Helm security.
- Backup/restore and migration docs.
- Known limitations and GPU attribution caveats.
- Accessibility and error states.
- Issue templates, contribution guide, security disclosure and changelog.

Classify findings as blocker, high, medium or low. Do not state production-ready unless evidence supports that claim. Produce a release checklist and explicit go/no-go recommendation.
