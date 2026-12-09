# appmem

Hosts [eve](https://eve.dev) agents for several internal products ("apps" = tenants), plus a conversation index and Graphiti-backed memory.
Elysia API (Bun), eve runtime (Node), Postgres, Graphiti (Python), FalkorDB. Deploy with Docker Compose.

| Service | Role | Public path (via Caddy) |
|---|---|---|
| `api` | apps, keys, agent config, conversations, memories | `/api/v1/*` |
| `eve` | agent runtime; sessions and streams (run data in database `appmem_workflow`) | `/eve/*`, `/.well-known/workflow/*` |
| `graphiti` + `falkordb` | memory engine | internal only |
| `postgres` | `appmem` and `appmem_workflow` databases | internal only |

Callers (e.g. Fuinno) send one secret, an app API key. All LLM keys and model ids live in this repo's env. See `docs/fuinno-integration.md` for the exact caller contract.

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

Before first run, edit `.env`: set `EVE_PROVIDER` (`google` = Gemini, anything else = OpenRouter) and the matching `GEMINI_API_KEY` / `OPENROUTER_API_KEY`. `setup.sh` generates the other secrets (`POSTGRES_PASSWORD`, `ADMIN_SECRET`, `APPMEM_ENCRYPTION_KEY`; back the last one up, losing it makes stored MCP secrets unreadable).

The API listens on `127.0.0.1:3000` and eve on `127.0.0.1:3001`; Postgres, FalkorDB and Graphiti are reachable only on the internal Docker network.
Always use `docker compose -f docker-compose.yml ...` in production (the `docker-compose.override.yml` is for local dev and publishes Postgres on localhost).

## TLS (Caddy + Let's Encrypt)

1. Open ports 80 and 443 in the VPS firewall. Use any hostname that points at the VPS, e.g. Hostinger's built-in `srvXXXXXX.hstgr.cloud` (shown in hPanel); no DNS setup needed. A custom domain needs an A record → the VPS IPv4.
2. `API_DOMAIN=srvXXXXXX.hstgr.cloud ./scripts/setup.sh` (saved to `.env`; re-runs reuse it). Caddy then gets and renews the cert and proxies to the API on the internal network.
3. Docs: `https://srvXXXXXX.hstgr.cloud/api/v1/docs`.

Leave `API_DOMAIN` empty and Caddy doesn't start (local use). Caddy needs ports 80/443 free, so it won't run on a VPS where another Caddy/nginx already owns them. Postgres, FalkorDB and Graphiti are never published.

**eve needs both `/eve/*` and `/.well-known/workflow/*` forwarded, unrewritten.** With only `/eve/` a session starts but stalls. Streams are NDJSON, so the proxy must not buffer (`flush_interval -1`; already in `Caddyfile`). Verify with `curl -N https://<host>/eve/v1/health`.

### Sharing a VPS with another Caddy (e.g. the Postgres TLS stack)

Start without our Caddy and join the other stack's network (see `docker-compose.shared-caddy.yml`):

```bash
docker compose -f docker-compose.yml -f docker-compose.shared-caddy.yml up -d --build --wait
```

Then add to the existing Caddy's `Caddyfile` and restart it (a reload can see a stale single-file mount). **Also add the log filter to its global block**, because Caddy logs request headers on errors and only redacts `Authorization`/cookies, so the user's `X-User-Token` JWT would land in the logs:

```
{
	# ...existing global options...
	log {
		format filter {
			wrap json
			fields {
				request>headers>X-User-Token replace REDACTED
			}
		}
	}
}
```

Site block:

```
{$DB_DOMAIN} {
	handle /api/v1/* {
		reverse_proxy appmem-api:3000
	}
	handle /eve/* {
		reverse_proxy appmem-eve:3000 {
			flush_interval -1
		}
	}
	handle /.well-known/workflow/* {
		reverse_proxy appmem-eve:3000 {
			flush_interval -1
		}
	}
	handle {
		respond "PostgreSQL is up. Connect on port 5432 with sslmode=verify-full." 200
	}
}
```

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

Give the app an agent (instructions + MCP server). Admin secret required; the static secret is encrypted at rest and never returned:

```bash
curl -s -X PUT http://127.0.0.1:3000/api/v1/apps/<APP_ID>/agent-config -H "Authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' -d '{
    "instructions": "You are the ... assistant.",
    "mcp_url": "https://erp.example.com/mcp/v1",
    "mcp_auth_mode": "forward_user_token",
    "allowed_tools": ["search_tools","get_tool_schema","execute_tool"]
  }'
```

Give the app **skills**: markdown procedures the model loads on demand (cheaper than putting everything in the instructions, which are in every prompt). Admin secret required; edits apply from the user's next message:

```bash
curl -s -X PUT http://127.0.0.1:3000/api/v1/apps/<APP_ID>/skills/quote-review -H "Authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' -d '{
    "description": "Use when the user asks to review a quote.",
    "content": "1. Open the quote.\n2. Check margins against the price list.",
    "deferred": false
  }'
# also: GET /apps/<APP_ID>/skills, GET|DELETE /apps/<APP_ID>/skills/<name>
```

The `description` tells the model when to load the skill, so write it as the task that should trigger it. Names use letters, digits, `_` and `-` (max 64); content is capped at 20 KB and an app at 50 skills. Set `deferred: true` for rarely used skills to keep them out of the system prompt (the model finds them by search). Supporting files (`references/`, scripts) are not supported yet.

Interactive API docs: `/api/v1/docs`. OpenAPI JSON: `/api/v1/openapi.json`. eve's own routes (`/eve/v1/*`) are documented in the eve docs and in `docs/fuinno-integration.md`.

## Resources (shared VPS)

Every service has a memory limit (postgres 768m, falkordb 512m, graphiti 768m, eve 768m, api 256m, caddy 128m, ceiling about 3.2 GB). Measured idle at about 430 MB total; expect 2.5 to 4 GB under load. The workflow Postgres world is tuned small (`WORKFLOW_POSTGRES_WORKER_CONCURRENCY=10`, `WORKFLOW_POSTGRES_MAX_POOL_SIZE=12`) and Graphiti ingest is capped (`GRAPHITI_INGEST_CONCURRENCY=3`).

## Upgrading eve

`eve` and `@workflow/world-postgres` are pinned to exact versions in `eve/package.json`. A new build on the **same** eve version resumes running sessions. **Changing the eve version strands existing sessions**: their history stays readable but they cannot continue; the caller retries with `x-conversation-id` and a replacement session continues the chat (see the integration doc). To avoid cutting a running turn, upgrade only when no runs are active:

```bash
docker compose -f docker-compose.yml exec postgres psql -U appmem -d appmem_workflow \
  -c "select count(*) from workflow.workflow_runs where status in ('pending','running');"
```

Run `bootstrap` after bumping `@workflow/world-postgres`; the eve container does this on every start.

## Notes

- Provider keys (Gemini/OpenRouter) live only in `.env` (graphiti and eve containers); callers never send them.
- **No backups and no data pruning yet, on purpose.** Data lives in the `pgdata` and `falkordata` Docker volumes. The workflow database stores messages and tool results **unencrypted** and keeps them indefinitely (`retention: "default"`); revisit when it becomes a problem.
- The user's `x-user-token` is held in eve's memory only (never in the database or logs), so a restart of eve means the next message must carry a fresh token.
