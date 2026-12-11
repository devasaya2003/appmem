// Handler bodies shared by the admin routes (/apps/:id/...) and the key-scoped routes (/skills, /agent-config, /keys).
// Every function takes the app id; callers decide where it comes from (path param for admin, API key for tenants).
import { t, type Static } from "elysia";
import { and, count, eq } from "drizzle-orm";
import { encryptSecret } from "@appmem/shared";
import { generateKey } from "../auth/keys";
import type { Db } from "../db/client";
import { agentConfigs, agentSkills, appApiKeys, apps } from "../db/schema";

export const MAX_SKILLS_PER_APP = 50;
export const MAX_KEYS_PER_APP = 20;

export const Err = t.Object({ error: t.String() });
export const idParam = t.Object({ id: t.String({ format: "uuid" }) });

export const Skill = t.Object({ name: t.String(), description: t.String(), content: t.String(), deferred: t.Boolean(), created_at: t.String(), updated_at: t.String() });
// Same rule eve enforces for skill names (letters, digits, _ and -, starts with a letter or digit, max 64).
export const skillName = t.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$" });
export const SkillBody = t.Object(
  {
    description: t.String({ minLength: 1, maxLength: 500, description: "Tells the model when to load the skill. Write it as the task that should trigger it." }),
    content: t.String({ minLength: 1, maxLength: 20_000, description: "Markdown procedure the model reads when it loads the skill." }),
    deferred: t.Optional(t.Boolean({ description: "Keep out of the system prompt; the model finds it by search. Use when an app has many skills." })),
  },
  { additionalProperties: false },
);

export const Config = t.Object({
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
export const ConfigBody = t.Object(
  {
    instructions: t.Optional(t.String()),
    mcp_url: t.Optional(t.Nullable(t.String({ pattern: "^https?://\\S+$", description: "http(s) URL of the tenant's MCP server" }))),
    mcp_auth_mode: t.Optional(t.Union([t.Literal("forward_user_token"), t.Literal("static")])),
    mcp_static_secret: t.Optional(t.String({ minLength: 1, description: "Write-only. Stored encrypted; never returned." })),
    allowed_tools: t.Optional(t.Array(t.String({ minLength: 1 }))),
    model_override: t.Optional(t.Nullable(t.String({ minLength: 1 }))),
  },
  { additionalProperties: false },
);

export const KeyBody = t.Object({ name: t.String({ minLength: 1 }) });
export const KeyCreated = t.Object({ id: t.String(), name: t.String(), api_key: t.String(), message: t.String() });

type Result<T> = { ok: T } | { fail: readonly [number, string] };
/** Turns an op result into the handler's return value: the data, or `status(code, { error })`. */
export const respond = <T>(r: Result<T>, status: (code: any, body?: any) => any) => ("ok" in r ? r.ok : status(r.fail[0], { error: r.fail[1] }));

export const appExists = async (db: Db, id: string) => (await db.select({ id: apps.id }).from(apps).where(eq(apps.id, id))).length > 0;

const skillRow = (s: typeof agentSkills.$inferSelect) => ({
  name: s.name,
  description: s.description,
  content: s.content,
  deferred: s.deferred,
  created_at: s.createdAt.toISOString(),
  updated_at: s.updatedAt.toISOString(),
});

export const skillOps = (db: Db) => ({
  async put(appId: string, name: string, body: Static<typeof SkillBody>): Promise<Result<ReturnType<typeof skillRow>>> {
    const key = and(eq(agentSkills.appId, appId), eq(agentSkills.name, name));
    const [existing] = await db.select({ name: agentSkills.name }).from(agentSkills).where(key);
    // shortcut: count-then-insert can overshoot the cap under concurrent creates; fine at this scale.
    if (!existing) {
      const [{ n }] = (await db.select({ n: count() }).from(agentSkills).where(eq(agentSkills.appId, appId))) as [{ n: number }];
      if (n >= MAX_SKILLS_PER_APP) return { fail: [409, `An app can have at most ${MAX_SKILLS_PER_APP} skills`] };
    }
    const values = { description: body.description, content: body.content, deferred: body.deferred ?? false };
    const [row] = await db
      .insert(agentSkills)
      .values({ appId, name, ...values })
      .onConflictDoUpdate({ target: [agentSkills.appId, agentSkills.name], set: { ...values, updatedAt: new Date() } })
      .returning();
    return { ok: skillRow(row!) };
  },
  async list(appId: string) {
    return (await db.select().from(agentSkills).where(eq(agentSkills.appId, appId)).orderBy(agentSkills.name)).map(skillRow);
  },
  async get(appId: string, name: string): Promise<Result<ReturnType<typeof skillRow>>> {
    const [row] = await db.select().from(agentSkills).where(and(eq(agentSkills.appId, appId), eq(agentSkills.name, name)));
    return row ? { ok: skillRow(row) } : { fail: [404, "Skill not found"] };
  },
  async remove(appId: string, name: string): Promise<Result<undefined>> {
    const deleted = await db.delete(agentSkills).where(and(eq(agentSkills.appId, appId), eq(agentSkills.name, name))).returning({ name: agentSkills.name });
    return deleted.length ? { ok: undefined } : { fail: [404, "Skill not found"] };
  },
});

// The encrypted secret is never exposed: only whether one is set.
const configRow = (c: typeof agentConfigs.$inferSelect) => ({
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

export const configOps = (db: Db) => ({
  async put(appId: string, body: Static<typeof ConfigBody>): Promise<Result<ReturnType<typeof configRow>>> {
    const [existing] = await db.select().from(agentConfigs).where(eq(agentConfigs.appId, appId));
    const mode = body.mcp_auth_mode ?? "forward_user_token";

    let secretEnc: string | null = null;
    if (mode === "static") {
      if (body.mcp_static_secret) {
        try {
          secretEnc = encryptSecret(body.mcp_static_secret);
        } catch {
          return { fail: [500, "Server encryption key (APPMEM_ENCRYPTION_KEY) is not configured"] };
        }
      } else if (existing?.mcpStaticSecretEnc) secretEnc = existing.mcpStaticSecretEnc; // write-only: omitted keeps the stored one
      else return { fail: [422, "mcp_static_secret is required when mcp_auth_mode is static"] };
    } else if (body.mcp_static_secret) {
      return { fail: [422, "mcp_static_secret only applies when mcp_auth_mode is static"] };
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
      .values({ appId, ...values })
      .onConflictDoUpdate({ target: agentConfigs.appId, set: { ...values, updatedAt: new Date() } })
      .returning();
    return { ok: configRow(row!) };
  },
  async get(appId: string): Promise<Result<ReturnType<typeof configRow>>> {
    const [row] = await db.select().from(agentConfigs).where(eq(agentConfigs.appId, appId));
    return row ? { ok: configRow(row) } : { fail: [404, "Agent config not found"] };
  },
});

export const createKey = async (db: Db, appId: string, name: string): Promise<Result<Static<typeof KeyCreated>>> => {
  const [{ n }] = (await db.select({ n: count() }).from(appApiKeys).where(eq(appApiKeys.appId, appId))) as [{ n: number }];
  if (n >= MAX_KEYS_PER_APP) return { fail: [409, `An app can have at most ${MAX_KEYS_PER_APP} API keys`] };
  const { key, prefix, hash } = generateKey();
  const [row] = await db.insert(appApiKeys).values({ appId, name, keyPrefix: prefix, hash }).returning({ id: appApiKeys.id, name: appApiKeys.name });
  return { ok: { ...row!, api_key: key, message: "Save this API key now. It will only be shown once and cannot be retrieved later." } };
};
