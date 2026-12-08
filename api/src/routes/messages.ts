import { Elysia, t } from "elysia";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { conversations, messages } from "../db/schema";
import { apiKeyAuth } from "../auth/apiKey";

const Json = t.Object({}, { additionalProperties: true });
const Message = t.Object({
  id: t.String({ format: "uuid" }),
  conversation_id: t.String({ format: "uuid" }),
  role: t.String(),
  content: Json,
  sequence: t.Number(),
  metadata: t.Nullable(Json),
  created_at: t.String(),
});
const Err = t.Object({ error: t.String() });
const params = t.Object({ id: t.String({ format: "uuid" }) });

const toApi = (m: typeof messages.$inferSelect) => ({
  id: m.id,
  conversation_id: m.conversationId,
  role: m.role,
  content: m.content as Record<string, unknown>,
  sequence: m.sequence,
  metadata: (m.metadata as Record<string, unknown> | null) ?? null,
  created_at: m.createdAt.toISOString(),
});

const owned = (appId: string, id: string) => and(eq(conversations.id, id), eq(conversations.appId, appId));
const security = [{ bearerAuth: [] }];

export const messageRoutes = (db: Db) =>
  new Elysia({ prefix: "/conversations/:id/messages", tags: ["Messages"] })
    .use(apiKeyAuth(db))
    .post(
      "/",
      async ({ appId, params, body, status }) =>
        db.transaction(async (tx) => {
          // Row lock serialises concurrent writers per conversation, so max+1 is gapless and unique.
          const [conv] = await tx.select({ id: conversations.id }).from(conversations).where(owned(appId, params.id)).for("update");
          if (!conv) return status(404, { error: "Conversation not found" });
          const [{ next }] = await tx
            .select({ next: sql<number>`coalesce(max(${messages.sequence}), 0) + 1` })
            .from(messages)
            .where(eq(messages.conversationId, conv.id));
          const [row] = await tx
            .insert(messages)
            .values({ conversationId: conv.id, role: body.role, content: body.content, sequence: Number(next), metadata: body.metadata })
            .returning();
          return toApi(row!);
        }),
      {
        params,
        body: t.Object({
          role: t.UnionEnum(["user", "assistant", "system", "tool"]),
          content: Json,
          metadata: t.Optional(Json),
        }),
        response: { 200: Message, 401: Err, 404: Err },
        detail: { summary: "Add a message (sequence assigned by the server)", security },
      },
    )
    .get(
      "/",
      async ({ appId, params, query, status }) => {
        const [conv] = await db.select({ id: conversations.id }).from(conversations).where(owned(appId, params.id));
        if (!conv) return status(404, { error: "Conversation not found" });
        const limit = query.limit ?? 50;
        const rows = await db
          .select()
          .from(messages)
          .where(and(eq(messages.conversationId, conv.id), gt(messages.sequence, query.cursor ?? 0)))
          .orderBy(asc(messages.sequence))
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        return { data: page.map(toApi), next_cursor: rows.length > limit ? page.at(-1)!.sequence : null };
      },
      {
        params,
        query: t.Object({
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
          cursor: t.Optional(t.Numeric({ minimum: 0 })),
        }),
        response: { 200: t.Object({ data: t.Array(Message), next_cursor: t.Nullable(t.Number()) }), 401: Err, 404: Err },
        detail: { summary: "List messages in sequence order; cursor = last sequence seen", security },
      },
    );
