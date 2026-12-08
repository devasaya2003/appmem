import { Elysia, t } from "elysia";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { conversations } from "../db/schema";
import { apiKeyAuth } from "../auth/apiKey";

const Conversation = t.Object({
  id: t.String({ format: "uuid" }),
  app_id: t.String({ format: "uuid" }),
  external_id: t.Nullable(t.String()),
  user_id: t.Nullable(t.String()),
  session_id: t.Nullable(t.String()),
  title: t.Nullable(t.String()),
  status: t.String(),
  metadata: t.Nullable(t.Object({}, { additionalProperties: true })),
  created_at: t.String(),
  updated_at: t.String(),
});
const Err = t.Object({ error: t.String() });

const toApi = (c: typeof conversations.$inferSelect) => ({
  id: c.id,
  app_id: c.appId,
  external_id: c.externalId,
  user_id: c.userId,
  session_id: c.sessionId,
  title: c.title,
  status: c.status,
  metadata: (c.metadata as Record<string, unknown> | null) ?? null,
  created_at: c.createdAt.toISOString(),
  updated_at: c.updatedAt.toISOString(),
});

// Cursor = base64url("<created_at as postgres text>|<id>"); the text form keeps microsecond precision.
const encode = (ts: string, id: string) => Buffer.from(`${ts}|${id}`).toString("base64url");
const decode = (c: string) => {
  const [ts, id] = Buffer.from(c, "base64url").toString().split("|");
  return ts && /^[0-9a-f-]{36}$/.test(id ?? "") && !Number.isNaN(Date.parse(ts)) ? { ts, id: id! } : null;
};

const owned = (appId: string, userId: string, id: string) =>
  and(eq(conversations.id, id), eq(conversations.appId, appId), eq(conversations.userId, userId));

export type DeletedConversation = { id: string; appId: string; userId: string; sessionId: string | null };
type Deps = { onDelete?: (c: DeletedConversation) => Promise<void> };

const detail = (summary: string, description?: string) => ({
  summary,
  description: `${description ?? ""} Requires the \`x-user-id\` header; conversations are visible only to the app and user that own them.`.trim(),
  security: [{ bearerAuth: [] }],
});
const idParam = t.Object({ id: t.String({ format: "uuid" }) });

export const conversationRoutes = (db: Db, { onDelete }: Deps = {}) =>
  new Elysia({ prefix: "/conversations", tags: ["Conversations"] })
    .use(apiKeyAuth(db))
    // The user id is trusted only because it arrives with a valid app key. "local": must not leak to sibling routes like /memories.
    .derive({ as: "local" }, ({ headers, status }) => {
      const userId = headers["x-user-id"]?.trim();
      return userId ? { userId } : status(400, { error: "x-user-id header is required" });
    })
    .onBeforeHandle({ as: "local" }, ({ userId, status }) => {
      if (!userId) return status(400, { error: "x-user-id header is required" });
    })
    .post(
      "/",
      async ({ appId, userId, body }) => {
        const [row] = await db
          .insert(conversations)
          .values({ appId, userId, externalId: body.external_id, title: body.title, metadata: body.metadata })
          .returning();
        return toApi(row!);
      },
      {
        body: t.Object(
          {
            external_id: t.Optional(t.String()),
            title: t.Optional(t.String()),
            metadata: t.Optional(t.Object({}, { additionalProperties: true })),
          },
          { additionalProperties: false },
        ),
        response: { 200: Conversation, 400: Err, 401: Err },
        detail: detail("Create a conversation"),
      },
    )
    .get(
      "/",
      async ({ appId, userId, query, status }) => {
        const limit = query.limit ?? 20;
        const cur = query.cursor ? decode(query.cursor) : null;
        if (query.cursor && !cur) return status(400, { error: "Invalid cursor" });
        const rows = await db
          .select({ c: conversations, ts: sql<string>`${conversations.createdAt}::text` })
          .from(conversations)
          .where(
            and(
              eq(conversations.appId, appId),
              eq(conversations.userId, userId),
              cur ? sql`(${conversations.createdAt}, ${conversations.id}) < (${cur.ts}::timestamptz, ${cur.id}::uuid)` : undefined,
            ),
          )
          .orderBy(desc(conversations.createdAt), desc(conversations.id))
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return { data: page.map((r) => toApi(r.c)), next_cursor: rows.length > limit && last ? encode(last.ts, last.c.id) : null };
      },
      {
        query: t.Object({
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
          cursor: t.Optional(t.String()),
        }),
        response: { 200: t.Object({ data: t.Array(Conversation), next_cursor: t.Nullable(t.String()) }), 400: Err, 401: Err },
        detail: detail("List the caller's conversations (newest first)"),
      },
    )
    .get(
      "/:id",
      async ({ appId, userId, params, status }) => {
        const [row] = await db.select().from(conversations).where(owned(appId, userId, params.id));
        return row ? toApi(row) : status(404, { error: "Conversation not found" });
      },
      { params: idParam, response: { 200: Conversation, 400: Err, 401: Err, 404: Err }, detail: detail("Get a conversation") },
    )
    .patch(
      "/:id",
      async ({ appId, userId, params, body, status }) => {
        const [row] = await db
          .update(conversations)
          .set({ title: body.title, updatedAt: new Date() })
          .where(owned(appId, userId, params.id))
          .returning();
        return row ? toApi(row) : status(404, { error: "Conversation not found" });
      },
      {
        params: idParam,
        body: t.Object({ title: t.String({ minLength: 1 }) }, { additionalProperties: false }),
        response: { 200: Conversation, 400: Err, 401: Err, 404: Err },
        detail: detail("Rename a conversation"),
      },
    )
    .delete(
      "/:id",
      async ({ appId, userId, params, status }) => {
        const [row] = await db.select().from(conversations).where(owned(appId, userId, params.id));
        if (!row) return status(404, { error: "Conversation not found" });
        // End the agent session first: if that fails we keep the row so the delete can be retried.
        try {
          await onDelete?.({ id: row.id, appId, userId, sessionId: row.sessionId });
        } catch {
          return status(502, { error: "Could not end the agent session" });
        }
        await db.delete(conversations).where(owned(appId, userId, params.id));
        return { deleted: true as const };
      },
      {
        params: idParam,
        response: { 200: t.Object({ deleted: t.Literal(true) }), 400: Err, 401: Err, 404: Err, 502: Err },
        detail: detail("Delete a conversation", "Ends its agent session first."),
      },
    );
