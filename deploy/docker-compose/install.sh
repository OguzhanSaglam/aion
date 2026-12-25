#!/bin/sh
# Installs Toagis XV on one machine with Docker. Safe to run again: existing secrets are kept.
set -eu
cd "$(dirname "$0")"

command -v docker >/dev/null || { echo "Docker is not installed: https://docs.docker.com/engine/install/"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "The Docker Compose plugin is missing."; exit 1; }
command -v openssl >/dev/null || { echo "openssl is missing."; exit 1; }

if [ ! -f .env ]; then
  domain="${1:-}"
  if [ -z "$domain" ]; then
    printf 'Domain that points to this machine, for example toagis.example.com (or localhost to try it here): '
    read -r domain
  fi
  case "$domain" in *[!A-Za-z0-9.-]*|"") echo "Enter only the domain, without https:// or a path."; exit 1;; esac
  umask 077
  cat > .env <<EOF
TOAGIS_SITE=$domain
TOAGIS_PUBLIC_URL=https://$domain
POSTGRES_PASSWORD=$(openssl rand -hex 24)
TOAGIS_SECRET_KEY=$(openssl rand -hex 32)
TOAGIS_SETUP_TOKEN=$(openssl rand -hex 16)
EOF
  echo "Wrote .env. Keep a copy of it somewhere safe: without TOAGIS_SECRET_KEY, stored credentials cannot be read."
fi

docker compose up -d --build --wait
. ./.env
echo
echo "Toagis XV is running at $TOAGIS_PUBLIC_URL"
echo "On the first visit, enter this setup token: $TOAGIS_SETUP_TOKEN"
