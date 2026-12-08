import { Elysia, t } from "elysia";
import { createHash } from "node:crypto";
import type { Db } from "../db/client";
import { apiKeyAuth } from "../auth/apiKey";
import { GraphitiError, type GraphitiClient } from "../graphiti";

const Err = t.Object({ error: t.String() });
const upstreamErrors = { 401: Err, 409: Err, 422: Err, 502: Err, 504: Err };

// Memory isolation boundary: one Graphiti group per app, and one per (app, user).
const groupId = (appId: string, userId?: string) =>
  `app_${appId.replaceAll("-", "")}` + (userId ? `__u_${createHash("sha256").update(userId).digest("hex").slice(0, 16)}` : "");

export const memoryRoutes = (db: Db, graphiti: GraphitiClient) =>
  new Elysia({ prefix: "/memories", tags: ["Memories"] })
    .use(apiKeyAuth(db))
    // Wrapper errors keep their status; anything else is a 502. Provider keys live only in the Graphiti service, which redacts them.
    .onError({ as: "scoped" }, ({ error, code, status }) => {
      if (code === "VALIDATION") return; // default 422 handling
      if (error instanceof GraphitiError) return status(error.status as 409, { error: error.message });
      return status(502, { error: "Memory service unavailable" });
    })
    .post(
      "/",
      ({ appId, body }) => graphiti.ingest({ group_id: groupId(appId, body.user_id), content: body.content }),
      {
        body: t.Object(
          {
            user_id: t.Optional(t.String({ minLength: 1, description: "Scope the memory to one user of your application" })),
            content: t.String({ minLength: 1, examples: ["The user prefers concise reports."] }),
          },
          { additionalProperties: false },
        ),
        response: { 200: t.Object({ episode_id: t.String(), nodes: t.Number(), edges: t.Number(), facts: t.Array(t.String()) }), ...upstreamErrors },
        detail: {
          summary: "Ingest a memory",
          description: "Extracts entities and facts into the temporal knowledge graph. The LLM and embedding provider are configured on the server; callers send no model or provider key (a `provider` field is rejected with 422). Synchronous: may take several seconds. 409 if the memory scope already uses a different embedding model.",
          security: [{ bearerAuth: [] }],
        },
      },
    )
    .post(
      "/search",
      ({ appId, body }) => graphiti.search({ group_id: groupId(appId, body.user_id), query: body.query, limit: body.limit }),
      {
        body: t.Object(
          {
            user_id: t.Optional(t.String({ minLength: 1, description: "Search only this user's memories. Omit to search app-level memories." })),
            query: t.String({ minLength: 1, examples: ["What are the user's preferences?"] }),
            limit: t.Optional(t.Integer({ minimum: 1, maximum: 50 })),
          },
          { additionalProperties: false },
        ),
        response: {
          200: t.Object({
            results: t.Array(
              t.Object({
                uuid: t.String(),
                name: t.String(),
                fact: t.String(),
                episodes: t.Array(t.String()),
                valid_at: t.Nullable(t.String()),
                invalid_at: t.Nullable(t.String()),
                created_at: t.Nullable(t.String()),
                expired_at: t.Nullable(t.String()),
              }),
            ),
          }),
          ...upstreamErrors,
        },
        detail: { summary: "Search memories", description: "Hybrid search over facts in the authenticated app's memory scope. The embedding provider is configured on the server.", security: [{ bearerAuth: [] }] },
      },
    );
