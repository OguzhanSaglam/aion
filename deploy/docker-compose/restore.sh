#!/bin/sh
# Replaces the database with a backup: ./restore.sh backups/aion-....dump
set -eu
cd "$(dirname "$0")"
[ -f "${1:-}" ] || { echo "Usage: $0 backups/aion-<time>.dump"; exit 1; }
printf 'This deletes the current AION data and restores %s. Type "restore" to go on: ' "$1"
read -r answer
[ "$answer" = "restore" ] || { echo "Nothing was changed."; exit 1; }
docker compose stop api worker
docker compose exec -T postgres dropdb -U aion --if-exists --force aion
docker compose exec -T postgres createdb -U aion aion
# The role is not part of a database dump. On a new machine it has to exist before its grants are restored.
docker compose exec -T postgres psql -U aion -d aion -qc "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aion_app') THEN CREATE ROLE aion_app NOLOGIN; END IF; END \$\$; GRANT aion_app TO aion;"
docker compose exec -T postgres pg_restore -U aion -d aion --exit-on-error < "$1"
docker compose up -d --wait
echo "Restored."
