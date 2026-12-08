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

export const conversationRoutes = (db: Db) =>
  new Elysia({ prefix: "/conversations", tags: ["Conversations"] })
    .use(apiKeyAuth(db))
    .post(
      "/",
      async ({ appId, body }) => {
        const [row] = await db
          .insert(conversations)
          .values({ appId, externalId: body.external_id, userId: body.user_id, title: body.title, metadata: body.metadata })
          .returning();
        return toApi(row!);
      },
      {
        body: t.Object({
          external_id: t.Optional(t.String()),
          user_id: t.Optional(t.String()),
          title: t.Optional(t.String()),
          metadata: t.Optional(t.Object({}, { additionalProperties: true })),
        }),
        response: { 200: Conversation, 401: Err },
        detail: { summary: "Create a conversation", security: [{ bearerAuth: [] }] },
      },
    )
    .get(
      "/",
      async ({ appId, query, status }) => {
        const limit = query.limit ?? 20;
        const cur = query.cursor ? decode(query.cursor) : null;
        if (query.cursor && !cur) return status(400, { error: "Invalid cursor" });
        const rows = await db
          .select({ c: conversations, ts: sql<string>`${conversations.createdAt}::text` })
          .from(conversations)
          .where(
            and(
              eq(conversations.appId, appId),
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
        detail: { summary: "List conversations (newest first)", security: [{ bearerAuth: [] }] },
      },
    );
