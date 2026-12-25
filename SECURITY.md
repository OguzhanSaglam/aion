# Security Policy

## Status
AION is currently a blueprint. Do not deploy an unreviewed implementation against production infrastructure.

## Reporting a vulnerability
Please do not disclose vulnerabilities in public issues. Use the private security reporting mechanism configured in the GitHub repository, or contact the maintainers through the security contact published there.

Include:
- Affected commit/version.
- Impact and attack prerequisites.
- Reproduction steps or proof of concept.
- Suggested mitigation, if known.

Do not include customer secrets or personal data.

## Security expectations
- Tenant isolation is release-blocking.
- Read-only by default.
- No arbitrary shell execution.
- Secrets must not enter telemetry.
- AI investigation must treat logs and tool output as untrusted data.
- Action execution requires typed contracts, policy and approval.
