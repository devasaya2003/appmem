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

## HTTPS and the shared Caddy edge

`./scripts/setup.sh` picks one of two modes automatically:

- **Shared edge found** (Docker network `postgres-vps_default` exists with a running Caddy on it): appmem renders `sites/appmem.caddy` into the edge's `sites/` directory, shows a diff, asks `y`, validates, reloads the edge and joins its network. No Caddy of its own. Use `--yes` / `ASSUME_YES=1` to skip the prompt (the diff is always printed) and `--dry-run` to only detect and diff.
- **No edge**: appmem runs its own Caddy (profile `tls`) when `API_DOMAIN` is set, exactly as before: `API_DOMAIN=srvXXXXXX.hstgr.cloud ./scripts/setup.sh`. Ports 80/443 must be free; open them in the firewall.

Optional `.env` overrides: `EDGE_NETWORK` (default `postgres-vps_default`) and `EDGE_SITES_DIR` (default: read from the edge container's mount). Re-runs are idempotent; an unchanged snippet is not rewritten or reloaded.

The edge stack must be deployed first. See [`docs/multi-service-caddy.md`](docs/multi-service-caddy.md) for the path-prefix table, the snippet template for new services, streaming/websocket notes and the `X-User-Token` log-redaction requirement.

**eve needs both `/eve/*` and `/.well-known/workflow/*` forwarded, unrewritten.** With only `/eve/` a session starts but stalls. Streams are NDJSON, so the proxy must not buffer (`flush_interval -1`; already in `edge/appmem.caddy` and `Caddyfile`). Verify with `curl -N https://<host>/eve/v1/health`.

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

Give the app an agent (instructions + MCP server). The static secret is encrypted at rest and never returned. (Admin secret by app id here; after the first key, the app can do this itself with just its API key, see "Managing an app with its own API key" below.)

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

### Managing an app with its own API key

After the platform admin creates the app and its first key (above), the app manages itself with **only its API key**. The app is taken from the Bearer key, so there is no app id in these URLs. The admin secret is not accepted on them (`401`), and a key can only ever see its own app's data.

```bash
KEY=agent_...   # the app's API key
API=http://127.0.0.1:3000/api/v1
H="Authorization: Bearer $KEY"
curl -s $API/app -H "$H"                                                     # the app this key belongs to
curl -s $API/keys -H "$H"                                                    # list keys (prefix, name, last used; never the key)
curl -s -X POST $API/keys -H "$H" -H 'content-type: application/json' -d '{"name":"ci"}'   # new key, shown once (max 20)
curl -s -X DELETE $API/keys/<KEY_ID> -H "$H"                                 # revoke (not the key you are using: 409)
curl -s -X PUT $API/skills/quote-review -H "$H" -H 'content-type: application/json' \
  -d '{"description":"Use when ...","content":"1. ..."}'                     # create or replace
curl -s $API/skills -H "$H"                                                  # also: GET|DELETE /skills/<name>
curl -s -X PUT $API/agent-config -H "$H" -H 'content-type: application/json' \
  -d '{"instructions":"You are the ... assistant."}'                         # instructions + MCP settings
curl -s $API/agent-config -H "$H"                                            # also: DELETE /agent-config
```

Same request and response shapes as the admin routes (`/apps/:id/...`, which keep requiring the admin secret). `POST /apps` stays admin-only. Any key of an app can create and revoke that app's other keys and set its agent config (including `mcp_url`), so treat app keys as tenant-admin credentials.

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
