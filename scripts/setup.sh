#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

ASSUME_YES=${ASSUME_YES:-}; DRY_RUN=${DRY_RUN:-}
for a in "$@"; do case "$a" in --yes|-y) ASSUME_YES=1;; --dry-run) DRY_RUN=1;; *) echo "unknown option: $a" >&2; exit 1;; esac; done
die() { echo "ERROR: $*" >&2; exit 1; }

command -v docker >/dev/null || { echo "docker not found"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "docker compose plugin not found"; exit 1; }

if [ ! -f .env ]; then
  cp .env.example .env
  sed -i.bak "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|; s|^ADMIN_SECRET=.*|ADMIN_SECRET=$(openssl rand -hex 32)|; s|^APPMEM_ENCRYPTION_KEY=.*|APPMEM_ENCRYPTION_KEY=$(openssl rand -hex 32)|" .env && rm .env.bak
  echo "Created .env with generated secrets."
fi

grep -qE '^(GEMINI_API_KEY|OPENROUTER_API_KEY)=.+' .env || echo "WARNING: set GEMINI_API_KEY or OPENROUTER_API_KEY in .env (matching EVE_PROVIDER), then re-run."

# Value from the environment, else .env (empty if unset).
envval() { local v="${!1:-}"; [ -n "$v" ] || v=$(grep -E "^$1=" .env 2>/dev/null | head -n1 | cut -d= -f2- || true); printf '%s' "$v"; }

# Shared edge: another stack's Caddy (compose service "caddy") attached to EDGE_NETWORK owns 80/443.
EDGE_NETWORK=$(envval EDGE_NETWORK); EDGE_NETWORK=${EDGE_NETWORK:-postgres-vps_default}
export EDGE_NETWORK
edge=""
if docker network inspect "$EDGE_NETWORK" >/dev/null 2>&1; then
  edge=$(docker ps -q --filter "network=$EDGE_NETWORK" --filter "label=com.docker.compose.service=caddy" | head -n1)
fi

compose=(docker compose -f docker-compose.yml)   # base file only: skips the dev override that publishes Postgres

if [ -n "$edge" ]; then
  echo "Shared Caddy edge found: $(docker inspect -f '{{.Name}}' "$edge" | tr -d /) on network $EDGE_NETWORK"
  # Default: wherever the edge mounted its sites/ directory; EDGE_SITES_DIR in .env overrides.
  sites=$(envval EDGE_SITES_DIR)
  [ -n "$sites" ] || sites=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy/sites"}}{{.Source}}{{end}}{{end}}' "$edge")
  [ -d "$sites" ] || die "edge sites directory not found (${sites:-no /etc/caddy/sites mount}). Deploy/update the edge stack first, or set EDGE_SITES_DIR in .env"
  dest="$sites/appmem.caddy"; tmpl=edge/appmem.caddy
  cur=$dest; [ -f "$dest" ] || cur=/dev/null

  apply=""
  if diff -u --label "current: $dest" --label "new: $tmpl" "$cur" "$tmpl"; then
    echo "$dest is up to date."
  else
    [ -z "$DRY_RUN" ] || { echo "(dry run: nothing applied)"; exit 0; }
    if [ -n "$ASSUME_YES" ]; then apply=1
    else read -r -p "Apply this change to the shared edge? Type y to confirm: " ans </dev/tty || ans=n; [ "$ans" = y ] && apply=1; fi
  fi
  [ -z "$DRY_RUN" ] || { echo "(dry run: nothing applied)"; exit 0; }

  if [ -n "$apply" ]; then
    bak=$(mktemp); had=""; [ -f "$dest" ] && { cp "$dest" "$bak"; had=1; }
    cp "$tmpl" "$dest" || die "cannot write $dest (try sudo, or fix ownership of the sites/ directory)"
    if ! docker exec "$edge" caddy validate --config /etc/caddy/Caddyfile; then
      if [ -n "$had" ]; then cp "$bak" "$dest"; else rm -f "$dest"; fi
      die "caddy validate failed; $dest restored, edge untouched"
    fi
    docker exec "$edge" caddy reload --config /etc/caddy/Caddyfile
    rm -f "$bak"
  elif ! diff -q "$cur" "$tmpl" >/dev/null 2>&1; then
    echo "Not applied: starting appmem WITHOUT joining the edge network; routes are not live."
    "${compose[@]}" up -d --build --wait; exit 0
  fi
  "${compose[@]}" -f docker-compose.shared-caddy.yml up -d --build --wait
  echo "Up behind the shared edge: /api/v1, /eve, /.well-known/workflow on the edge's hostname."
  exit 0
fi

# No edge: own Caddy. API_DOMAIN from the environment wins and is saved to .env; if set, Caddy (profile "tls") serves HTTPS.
if [ -n "${API_DOMAIN:-}" ]; then sed -i.bak "s|^API_DOMAIN=.*|API_DOMAIN=$API_DOMAIN|" .env && rm .env.bak; fi
API_DOMAIN=$(grep -E '^API_DOMAIN=' .env | cut -d= -f2)
export API_DOMAIN
[ -n "$API_DOMAIN" ] && export COMPOSE_PROFILES=tls

"${compose[@]}" up -d --build --wait
[ -n "$API_DOMAIN" ] && echo "HTTPS: https://$API_DOMAIN/api/v1/docs (first cert can take ~30s)"
echo "Up. Docs: http://127.0.0.1:$(grep -E '^PORT=' .env | cut -d= -f2 || echo 3000)/api/v1/docs"
