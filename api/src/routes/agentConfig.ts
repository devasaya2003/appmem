import { Elysia, t } from "elysia";
import { eq } from "drizzle-orm";
import { encryptSecret } from "@appmem/shared";
import type { Deps } from "../app";
import { adminAuth } from "../auth/admin";
import { agentConfigs, apps } from "../db/schema";

const Err = t.Object({ error: t.String() });
const Config = t.Object({
  app_id: t.String(),
  instructions: t.String(),
  mcp_url: t.Nullable(t.String()),
  mcp_auth_mode: t.String(),
  has_static_secret: t.Boolean(),
  allowed_tools: t.Array(t.String()),
  model_override: t.Nullable(t.String()),
  created_at: t.String(),
  updated_at: t.String(),
});
const idParam = t.Object({ id: t.String({ format: "uuid" }) });
const detail = (summary: string) => ({ summary, tags: ["Agent config"], security: [{ bearerAuth: [] }], description: "Requires the admin secret as Bearer token." });

// The encrypted secret is never exposed: only whether one is set.
const toApi = (c: typeof agentConfigs.$inferSelect) => ({
  app_id: c.appId,
  instructions: c.instructions,
  mcp_url: c.mcpUrl,
  mcp_auth_mode: c.mcpAuthMode,
  has_static_secret: c.mcpStaticSecretEnc !== null,
  allowed_tools: c.allowedTools,
  model_override: c.modelOverride,
  created_at: c.createdAt.toISOString(),
  updated_at: c.updatedAt.toISOString(),
});

export const agentConfigRoutes = ({ db, adminSecret }: Pick<Deps, "db" | "adminSecret">) =>
  new Elysia({ name: "agentConfig" })
    .use(adminAuth(adminSecret))
    .put(
      "/apps/:id/agent-config",
      async ({ params, body, status }) => {
        const [app] = await db.select({ id: apps.id }).from(apps).where(eq(apps.id, params.id));
        if (!app) return status(404, { error: "App not found" });
        const [existing] = await db.select().from(agentConfigs).where(eq(agentConfigs.appId, app.id));
        const mode = body.mcp_auth_mode ?? "forward_user_token";

        let secretEnc: string | null = null;
        if (mode === "static") {
          if (body.mcp_static_secret) {
            try {
              secretEnc = encryptSecret(body.mcp_static_secret);
            } catch {
              return status(500, { error: "Server encryption key (APPMEM_ENCRYPTION_KEY) is not configured" });
            }
          } else if (existing?.mcpStaticSecretEnc) secretEnc = existing.mcpStaticSecretEnc; // write-only: omitted keeps the stored one
          else return status(422, { error: "mcp_static_secret is required when mcp_auth_mode is static" });
        } else if (body.mcp_static_secret) {
          return status(422, { error: "mcp_static_secret only applies when mcp_auth_mode is static" });
        }

        const values = {
          instructions: body.instructions ?? "",
          mcpUrl: body.mcp_url ?? null,
          mcpAuthMode: mode,
          mcpStaticSecretEnc: secretEnc,
          allowedTools: body.allowed_tools ?? [],
          modelOverride: body.model_override ?? null,
        };
        const [row] = await db
          .insert(agentConfigs)
          .values({ appId: app.id, ...values })
          .onConflictDoUpdate({ target: agentConfigs.appId, set: { ...values, updatedAt: new Date() } })
          .returning();
        return toApi(row!);
      },
      {
        params: idParam,
        body: t.Object(
          {
            instructions: t.Optional(t.String()),
            mcp_url: t.Optional(t.Nullable(t.String({ pattern: "^https?://\\S+$", description: "http(s) URL of the tenant's MCP server" }))),
            mcp_auth_mode: t.Optional(t.Union([t.Literal("forward_user_token"), t.Literal("static")])),
            mcp_static_secret: t.Optional(t.String({ minLength: 1, description: "Write-only. Stored encrypted; never returned." })),
            allowed_tools: t.Optional(t.Array(t.String({ minLength: 1 }))),
            model_override: t.Optional(t.Nullable(t.String({ minLength: 1 }))),
          },
          { additionalProperties: false },
        ),
        response: { 200: Config, 401: Err, 404: Err, 422: Err, 500: Err },
        detail: detail("Set an app's agent config (replaces; omitted fields reset to defaults)"),
      },
    )
    .get(
      "/apps/:id/agent-config",
      async ({ params, status }) => {
        const [row] = await db.select().from(agentConfigs).where(eq(agentConfigs.appId, params.id));
        return row ? toApi(row) : status(404, { error: "Agent config not found" });
      },
      { params: idParam, response: { 200: Config, 401: Err, 404: Err }, detail: detail("Get an app's agent config (secret redacted)") },
    );
