#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

command -v docker >/dev/null || { echo "docker not found"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "docker compose plugin not found"; exit 1; }

if [ ! -f .env ]; then
  cp .env.example .env
  sed -i.bak "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|; s|^ADMIN_SECRET=.*|ADMIN_SECRET=$(openssl rand -hex 32)|; s|^APPMEM_ENCRYPTION_KEY=.*|APPMEM_ENCRYPTION_KEY=$(openssl rand -hex 32)|" .env && rm .env.bak
  echo "Created .env with generated secrets."
fi

grep -qE '^(GEMINI_API_KEY|OPENROUTER_API_KEY)=.+' .env || echo "WARNING: set GEMINI_API_KEY or OPENROUTER_API_KEY in .env (matching EVE_PROVIDER), then re-run."

# API_DOMAIN from the environment wins and is saved to .env; if set, Caddy (profile "tls") serves HTTPS.
if [ -n "${API_DOMAIN:-}" ]; then sed -i.bak "s|^API_DOMAIN=.*|API_DOMAIN=$API_DOMAIN|" .env && rm .env.bak; fi
API_DOMAIN=$(grep -E '^API_DOMAIN=' .env | cut -d= -f2)
export API_DOMAIN
[ -n "$API_DOMAIN" ] && export COMPOSE_PROFILES=tls

# Base file only: skips the dev override that publishes Postgres.
docker compose -f docker-compose.yml up -d --build --wait
[ -n "$API_DOMAIN" ] && echo "HTTPS: https://$API_DOMAIN/api/v1/docs (first cert can take ~30s)"
echo "Up. Docs: http://127.0.0.1:$(grep -E '^PORT=' .env | cut -d= -f2 || echo 3000)/api/v1/docs"
