# Calling appmem from a product (Fuinno contract)

appmem hosts the agent. Your server proxies the browser to it; the browser never sees the key.

**Base URL:** `https://<vps-host>` (e.g. `https://srv2243339.hstgr.cloud`)

| Prefix | What |
|---|---|
| `/eve/v1/*` | agent sessions and streams (eve) |
| `/api/v1/*` | conversation index (and admin/config, not used by the product at runtime) |

## Secrets and headers

The product holds exactly one secret: `PERSISTANT_API_KEY` (the app API key, shown once when it is created). It never sends LLM keys.

Send these on **every** request to `/eve/v1/session*` and `/api/v1/conversations*`, including streams and follow-ups:

| Header | Value |
|---|---|
| `Authorization` | `Bearer <PERSISTANT_API_KEY>` |
| `x-user-id` | the end user's id (Clerk user id). Required. Trusted only because it arrives with a valid key. |
| `x-user-token` | the user's current Clerk session JWT. Forwarded as the bearer token to the product's MCP server so its role-based access applies. Send a **fresh** one with every message. |

- Missing/invalid key, or missing `x-user-id` → `401`.
- A user can only ever open their own sessions and conversations. Another user or another app gets `404`.
- `x-user-token` is kept in memory only (never stored or logged). If it is missing or expired when the agent calls a tool, that call fails closed (the agent tells the user to retry); it never falls back to another identity. Clerk tokens live about a minute, so a tool call late in a very long turn can fail: sending a fresh token on each message is the mitigation.

## Flow

1. **Start a chat** with the first message (a bodyless create does not start anything):

   ```bash
   curl -X POST $BASE/eve/v1/session \
     -H "Authorization: Bearer $KEY" -H "x-user-id: $USER" -H "x-user-token: $JWT" \
     -H 'content-type: application/json' -d '{"message":"Which deals are open?"}'
   # {"ok":true,"sessionId":"wrun_...","deliveryId":"..."}
   ```

   appmem automatically creates the conversation row linked to that `sessionId`.

2. **Stream the answer** (NDJSON, one JSON object per line, heartbeats included):

   ```bash
   curl -N $BASE/eve/v1/session/$SESSION/stream -H "Authorization: Bearer $KEY" -H "x-user-id: $USER"
   ```

   Streams are stored and resumable: if the connection drops, reconnect with the cursor (`startIndex`, see eve's streaming docs) and continue. Proxy this route without buffering.

3. **Follow-up message:** `POST /eve/v1/session/$SESSION` with `{"message":"..."}` and the same headers (fresh `x-user-token`). Other session routes: `/cancel` (body `turnId`), `/end`.

4. **Chat list / history for your UI**
   - `GET /api/v1/conversations?limit=20&cursor=...` → `{data:[{id, session_id, title, status, created_at, ...}], next_cursor}`; scoped to the key's app **and** `x-user-id`.
   - `GET /api/v1/conversations/:id`, `PATCH /api/v1/conversations/:id` (`{"title":"..."}`), `DELETE /api/v1/conversations/:id`.
   - Message history: read the eve stream from the start without following: `GET /eve/v1/session/$SESSION/stream?follow=false` (returns recorded events, ends at the tail; add `startIndex` for a bounded read). appmem does not keep a separate copy of messages.
   - `DELETE` removes the index row only. To also end the live session, call `POST /eve/v1/session/$SESSION/end` first.

## Continuing an old chat after an eve upgrade

When appmem upgrades the eve version, running sessions can no longer continue. Sending a message to such a session returns **`409`** with `"code":"session_stranded"`. History is still readable (step 4). To continue the same conversation, retry once as a continuation:

```bash
curl -X POST $BASE/eve/v1/session \
  -H "Authorization: Bearer $KEY" -H "x-user-id: $USER" -H "x-user-token: $JWT" \
  -H "x-conversation-id: $CONVERSATION_ID" -H 'content-type: application/json' \
  -d '{"message":"<the user's new message>"}'
```

appmem checks the conversation belongs to that app and user (else `404`), seeds the new session with the old chat's text (no summarization call; a bounded read of the recorded history), and moves the conversation's `session_id` to the new session. Keep using the same conversation id; switch to the new `sessionId` returned by that call. The agent may re-query the ERP for exact figures, since only conversation text carries over.

## Memory

The agent has two tools, scoped to `[app, user]` automatically: `user__remember` (durable facts or preferences about the user, never records read from tools or secrets) and `user__recall_memory`. The caller does nothing. If your product's instructions mention these tools, use these names.

## One-time setup per product

1. Admin only: `POST /api/v1/apps` and `POST /api/v1/apps/:id/keys` with the admin secret → the product's `PERSISTANT_API_KEY`. From here on the product manages itself with that API key alone, with no app id: `PUT|GET|DELETE /api/v1/agent-config`, `/api/v1/skills`, `/api/v1/keys` (see the README, "Managing an app with its own API key").
2. `PUT /api/v1/agent-config` (Bearer = the product's API key; the admin equivalent is `PUT /api/v1/apps/:id/agent-config`) with `instructions`, `mcp_url`, `mcp_auth_mode` (`forward_user_token` or `static`), `allowed_tools`, optional `model_override`. See the README for an example.
3. Optionally `PUT /api/v1/skills/:name` for each skill (`description`, `content`, `deferred?`). Skills are loaded on demand by the model; supporting files are not supported yet.

## Operational notes

- Single eve process: tokens are held in memory, so an eve restart drops them; the next message supplies a fresh one.
- No backups and no pruning yet; the workflow database stores run data unencrypted.
- Provider/model changes are server-side only (`.env`); the product is unaffected.
