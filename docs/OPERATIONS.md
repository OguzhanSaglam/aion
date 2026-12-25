# Operating Toagis XV

## Backup and restore

`deploy/docker-compose/backup.sh` writes a dump to `backups/` and keeps the newest 14. Run it daily from cron and copy the files elsewhere. `restore.sh <file>` replaces the database after asking for confirmation. Back up `TOAGIS_SECRET_KEY` separately; a dump without it has no usable credentials.

On Kubernetes, use your PostgreSQL provider's backups. When restoring to a new server, create the role first: `CREATE ROLE toagis_app NOLOGIN; GRANT toagis_app TO <owner>;`

## Upgrading

Back up, get the new version, then run `./install.sh` again, or `helm upgrade`. Migrations run before the new version serves requests. There are no down migrations: to go back, restore the backup with the old version.

## What to watch

- `/healthz`: the process is up. `/readyz`: it can also reach the database.
- `TOAGIS_METRICS_PORT` exposes `toagis_ingest_items_total`, `toagis_ingest_throttled_total`, `toagis_ingest_duration_seconds`, `toagis_http_request_duration_seconds` and `toagis_investigation_duration_seconds`.
- **Integrations** shows, per source, the last success, the error and how much telemetry was rejected and why.
- The worker logs one JSON line per failure. Toagis XV's own monitoring does not depend on its investigator.

## Data and retention

Run steps and logs are kept 14 days, runs and ended resources 90 days. Both can be changed per organization under **Settings**. Anything an incident or an approval refers to is kept, and the audit log is never deleted. Prompts, responses and tool payloads are removed on arrival and there is no setting to keep them.

To delete an organization, delete its row in `tenants`. The audit log refuses this on purpose; export it, then remove its rows as the database owner with the trigger disabled.

## Accounts

Admins invite people under **Settings, Members** and pass the link on; Toagis XV sends no email. A forgotten password is reset on the server:

```sh
# An admin can also send a reset link from Settings, Members. This command is for the last admin,
# and for accounts that belong to several organizations.
docker compose exec api node apps/api/src/admin.ts reset-password --subject 'local|person@example.com'
```

More commands: `node apps/api/src/admin.ts` without arguments.

## Changing the secret key

Stored tokens and channel addresses are encrypted with it. After a change they show an error saying so and have to be entered again. Sessions and passwords are not affected.

## Capacity

Measured on 2 shared CPU cores with the API, worker, PostgreSQL and the load generator on the same machine: about 1,000 spans per second into one organization, 80,000 spans without loss. With 10,000 runs in a day's window, the run list took 14 ms and the topology 260 ms. One organization's writes run one after another, so more cores help several organizations, not a single one. The limit is 2,000 spans per second per organization per API replica, with bursts of 20,000; beyond that senders get 429 and retry.
