import { pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";
import { apps } from "./apps";

/** Per-tenant eve agent settings. The static MCP secret is stored encrypted (AES-256-GCM), never in plaintext. */
export const agentConfigs = pgTable("agent_configs", {
  appId: uuid("app_id").primaryKey().references(() => apps.id, { onDelete: "cascade" }),
  instructions: text("instructions").notNull().default(""),
  mcpUrl: text("mcp_url"),
  mcpAuthMode: text("mcp_auth_mode").notNull().default("forward_user_token"),
  mcpStaticSecretEnc: text("mcp_static_secret_enc"),
  allowedTools: text("allowed_tools").array().notNull().default([]),
  modelOverride: text("model_override"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
