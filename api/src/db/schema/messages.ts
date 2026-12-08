import { pgTable, uuid, text, timestamp, jsonb, bigint, unique } from "drizzle-orm/pg-core";
import { conversations } from "./conversations";

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    content: jsonb("content").notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // The unique constraint's index also serves the ordered-by-sequence list query.
  (t) => [unique("messages_conversation_sequence_uq").on(t.conversationId, t.sequence)],
);
