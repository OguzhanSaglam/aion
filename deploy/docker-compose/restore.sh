#!/bin/sh
# Replaces the database with a backup: ./restore.sh backups/toagis-....dump
set -eu
cd "$(dirname "$0")"
[ -f "${1:-}" ] || { echo "Usage: $0 backups/toagis-<time>.dump"; exit 1; }
printf 'This deletes the current Toagis XV data and restores %s. Type "restore" to go on: ' "$1"
read -r answer
[ "$answer" = "restore" ] || { echo "Nothing was changed."; exit 1; }
docker compose stop api worker
docker compose exec -T postgres dropdb -U toagis --if-exists --force toagis
docker compose exec -T postgres createdb -U toagis toagis
# The role is not part of a database dump. On a new machine it has to exist before its grants are restored.
docker compose exec -T postgres psql -U toagis -d toagis -qc "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'toagis_app') THEN CREATE ROLE toagis_app NOLOGIN; END IF; END \$\$; GRANT toagis_app TO toagis;"
docker compose exec -T postgres pg_restore -U toagis -d toagis --exit-on-error < "$1"
docker compose up -d --wait
echo "Restored."
