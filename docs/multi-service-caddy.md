# Several services behind one Caddy

One VPS, one hostname, one Caddy. The **edge** stack (repo `fuinno-db-docker-setup`, compose project `postgres-vps`) owns ports 80/443 and the Let's Encrypt cert. It imports `/etc/caddy/sites/*.caddy`; each service ships its own snippet there and claims URL path prefixes. No subdomains needed.

## Path-prefix ownership

| Prefix | Owner | Upstream |
|---|---|---|
| `/api/v1/*` | appmem | `appmem-api:3000` |
| `/eve/*` | appmem | `appmem-eve:3000` (no buffering) |
| `/.well-known/workflow/*` | appmem | `appmem-eve:3000` (no buffering) |
| `/realtime/*` | reserved (future websocket service) | none yet |
| everything else | edge (`status.caddy`) | status text, matched last |

Never claim a prefix that is already in this table. Caddy does not warn on overlaps; the first match wins.

## How appmem attaches

`scripts/setup.sh` finds the edge (network `EDGE_NETWORK`, default `postgres-vps_default`, with a running `caddy` compose service), renders `edge/appmem.caddy` into the edge's `sites/` directory, prints the diff, and on `y` validates inside the edge container, reloads it and joins the network. Containers are reachable by alias (`appmem-api`, `appmem-eve`) on that network. `--dry-run` shows detection and the diff only.

## Adding a new service

1. Pick a free prefix and a unique network alias for the service.
2. Add `sites/<name>.caddy` (template below) to the edge's `sites/` directory. Do not edit the edge's `Caddyfile`.
3. Attach the service to the edge network with that alias (`external: true`, `name: postgres-vps_default`).
4. Validate and reload:
   ```bash
   docker compose exec caddy caddy validate --config /etc/caddy/Caddyfile && \
   docker compose exec caddy caddy reload   --config /etc/caddy/Caddyfile
   ```

```caddy
# sites/<name>.caddy: handles only, no site address
handle /<prefix>/* {
	reverse_proxy <alias>:<port>
}
```

Do not add a catch-all `handle` without a matcher; the edge owns that one.

## Streaming and websockets

- Streaming responses (NDJSON, SSE, eve sessions) need `flush_interval -1` inside `reverse_proxy`, or Caddy buffers them and clients stall.
- Websockets work through `reverse_proxy` with no extra config. Give them their own prefix (`/realtime/*` is reserved) and keep long-lived connections off prefixes that use short timeouts.

## Log redaction (required)

Caddy only redacts `Authorization` and cookies by default, and error logs include request headers, so the user JWT in `X-User-Token` would be written to logs. The edge's global block must keep:

```caddy
log {
	format filter {
		wrap json
		fields {
			request>headers>X-User-Token replace REDACTED
		}
	}
}
```

Any other secret-bearing header a new service introduces needs a matching `replace` line there.

## New VPS order

1. Deploy the **edge** stack first (`./setup.sh` in `fuinno-db-docker-setup`). Wait until the cert is issued and `./status.sh` is healthy.
2. Deploy **appmem** (`./scripts/setup.sh`). It finds the edge, shows the diff, and attaches.
3. Check `https://<host>/api/v1/docs` and `curl -N https://<host>/eve/v1/health`.
