import { pgTable, uuid, text, timestamp, jsonb, index } from "drizzle-orm/pg-core";
import { apps } from "./apps";

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appId: uuid("app_id").notNull().references(() => apps.id, { onDelete: "cascade" }),
    externalId: text("external_id"),
    userId: text("user_id"),
    title: text("title"),
    status: text("status").notNull().default("active"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("conversations_app_created_idx").on(t.appId, t.createdAt, t.id)],
);
