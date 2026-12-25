# Threat model

Every telemetry payload is treated as written by an attacker. Toagis XV is an alpha and has not been reviewed by a third party.

| Threat | What stops it | Test |
|---|---|---|
| One tenant reads another's data | Every tenant query runs in a transaction under the restricted role `toagis_app`, with row-level security bound to one tenant. A forgotten filter returns nothing. | `security.test.ts`: all read routes, direct SQL, every table |
| A project member sees or changes another project | Project scope is part of every read and of graph traversal; shared infrastructure needs a tenant-wide role to act on | `security.test.ts`: project scope |
| A sender writes into another tenant or takes over a run | The token decides tenant and project. A conflicting claim is refused and recorded. | `ingestion.test.ts`: ingestion boundaries |
| Secrets or prompts in telemetry | Payload attributes dropped, secrets masked by name and pattern before storage | `telemetry.test.ts`, `ingestion.test.ts` |
| Instructions hidden in logs steer the investigation | The engine is rule-based and quotes text as data. The optional model has no tools, and its output is checked: unknown evidence is dropped, confidence cannot rise, actions are never taken from it. | `scenario.test.ts` |
| Self-approval, replay, late approval | Decider must differ from requester, idempotency keys, expiry, row lock | `security.test.ts`: approvals |
| Arbitrary commands | No executor exists. Actions are typed and refuse unknown parameters. | `security.test.ts` |
| First visitor claims a fresh server | Setup needs a token from the server's log or environment | `accounts.test.ts` |
| Password guessing | scrypt, per-account lock, per-address limit, same answer and work for unknown accounts | `accounts.test.ts` |
| Stolen or stale session | Sessions live in the database, end on sign-out and password change; roles are read on every request | `accounts.test.ts` |
| Cross-site requests | SameSite cookie, required header, no CORS, restrictive content security policy | `security.test.ts` |
| Admin points Toagis XV at an internal address (SSRF) | Link-local and cloud metadata addresses refused, no redirects, checked again before each notification. Other internal addresses are allowed on purpose. | `connections.test.ts` |
| Database copy leaks credentials | AES-256-GCM, bound to the row; ingest, session and invitation tokens stored only as hashes | `connections.test.ts` |
| PromQL injection through labels | Label values are escaped; users cannot send queries | `adapters.test.ts` |
| Flooding | Body, inflated size, item and per-tenant rate limits; bounded graph queries | `security.test.ts`, `ingestion.test.ts` |
| Tampering with the audit log | Append-only trigger, no update right for the application, hash chain | `security.test.ts` |

## Remaining risks

- Someone with the database owner's password can rewrite the audit log and its hashes. Export it regularly if that matters.
- Connection addresses are checked when saved, not at each collection, so a DNS name that later points elsewhere is followed.
- Masking works by pattern. A secret in an unusual form, inside an error message for example, can get through.
- The per-address sign-in limit is kept per API replica.
- Telemetry can lie. A sender with a valid token can report false runs for its own project.
