# appmem

Chat persistence + Graphiti-backed agent memory. Elysia API, Postgres, Graphiti (Python), FalkorDB. Deploy with Docker Compose.

## Deploy on a Debian VPS

```bash
# 1. Docker + Compose plugin
curl -fsSL https://get.docker.com | sh

# 2. Get the code (skip if already cloned) and enter it
git clone <your-repo-url> appmem && cd appmem

# 3. Run setup: creates .env with random secrets, builds, starts, waits for health.
#    API_DOMAIN = your VPS hostname (e.g. srvXXXXXX.hstgr.cloud) -> enables HTTPS via Caddy. Omit for HTTP-only on 127.0.0.1.
API_DOMAIN=srvXXXXXX.hstgr.cloud ./scripts/setup.sh
```

The API listens on `127.0.0.1:3000` only; Postgres, FalkorDB and Graphiti are reachable only on the internal Docker network.
Always use `docker compose -f docker-compose.yml ...` in production (the `docker-compose.override.yml` is for local dev and publishes Postgres on localhost).

## TLS (Caddy + Let's Encrypt)

1. Open ports 80 and 443 in the VPS firewall. Use any hostname that points at the VPS, e.g. Hostinger's built-in `srvXXXXXX.hstgr.cloud` (shown in hPanel); no DNS setup needed. A custom domain needs an A record → the VPS IPv4.
2. `API_DOMAIN=srvXXXXXX.hstgr.cloud ./scripts/setup.sh` (saved to `.env`; re-runs reuse it). Caddy then gets and renews the cert and proxies to the API on the internal network.
3. Docs: `https://srvXXXXXX.hstgr.cloud/api/v1/docs`.

Leave `API_DOMAIN` empty and Caddy doesn't start (local use). Caddy needs ports 80/443 free, so it won't run on a VPS where another Caddy/nginx already owns them. Postgres, FalkorDB and Graphiti are never published.

## Smoke test and first app

```bash
curl -s http://127.0.0.1:3000/api/v1/health
ADMIN=$(grep ^ADMIN_SECRET .env | cut -d= -f2)
APP=$(curl -s -X POST http://127.0.0.1:3000/api/v1/apps -H "Authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' -d '{"name":"My App","slug":"my-app"}')
echo "$APP"   # note the id
curl -s -X POST http://127.0.0.1:3000/api/v1/apps/<APP_ID>/keys -H "Authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' -d '{"name":"Production"}'   # api_key is shown once
```

Interactive API docs: `/api/v1/docs`. OpenAPI JSON: `/api/v1/openapi.json`.

## Notes

- Provider keys (Gemini/OpenRouter) are sent per request and never stored.
- **Backups are intentionally not included yet.** Data lives in the `pgdata` and `falkordata` Docker volumes.
