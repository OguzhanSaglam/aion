#!/bin/sh
# Writes a database backup to ./backups and keeps the newest 14. Run it daily from cron.
set -eu
cd "$(dirname "$0")"
umask 077
mkdir -p backups
file="backups/toagis-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker compose exec -T postgres pg_dump -U toagis -Fc toagis > "$file.part"
mv "$file.part" "$file"
ls -1t backups/toagis-*.dump | tail -n +15 | while read -r old; do rm -f "$old"; done
echo "$file"
