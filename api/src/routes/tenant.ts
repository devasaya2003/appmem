// Key-scoped API: the app comes from the Bearer API key, never from the URL, so there is no app id to mismatch.
// The admin secret is not accepted here (it resolves to no app, so 401).
import { Elysia, t } from "elysia";
import { and, eq } from "drizzle-orm";
import type { Deps } from "../app";
import { apiKeyAuth } from "../auth/apiKey";
import { hashKey } from "../auth/keys";
import { agentConfigs, appApiKeys, apps } from "../db/schema";
import { Config, ConfigBody, configOps, createKey, Err, KeyBody, KeyCreated, respond, Skill, SkillBody, skillName, skillOps } from "./ops";

const detail = (summary: string) => ({ summary, tags: ["Tenant API"], security: [{ bearerAuth: [] }], description: "Requires this app's API key as Bearer token." });
const App = t.Object({ id: t.String(), name: t.String(), slug: t.String(), created_at: t.String() });
const KeyInfo = t.Object({ id: t.String(), name: t.String(), key_prefix: t.String(), created_at: t.String(), last_used_at: t.Nullable(t.String()) });
const nameParam = t.Object({ name: skillName });

export const tenantRoutes = ({ db }: Pick<Deps, "db">) => {
  const skills = skillOps(db);
  const config = configOps(db);
  return new Elysia({ name: "tenant" })
    .use(apiKeyAuth(db))
    .get(
      "/app",
      async ({ appId, status }) => {
        const [app] = await db.select().from(apps).where(eq(apps.id, appId));
        return app ? { id: app.id, name: app.name, slug: app.slug, created_at: app.createdAt.toISOString() } : status(404, { error: "App not found" });
      },
      { response: { 200: App, 401: Err, 404: Err }, detail: detail("Get the app this API key belongs to") },
    )
    .get("/agent-config", async ({ appId, status }) => respond(await config.get(appId), status), {
      response: { 200: Config, 401: Err, 404: Err },
      detail: detail("Get the agent config / instructions (secret redacted)"),
    })
    .put("/agent-config", async ({ appId, body, status }) => respond(await config.put(appId, body), status), {
      body: ConfigBody,
      response: { 200: Config, 401: Err, 422: Err, 500: Err },
      detail: detail("Set the agent config / instructions (replaces; omitted fields reset to defaults)"),
    })
    .delete(
      "/agent-config",
      async ({ appId, status }) => {
        const deleted = await db.delete(agentConfigs).where(eq(agentConfigs.appId, appId)).returning({ appId: agentConfigs.appId });
        return deleted.length ? status(204, undefined) : status(404, { error: "Agent config not found" });
      },
      { response: { 204: t.Undefined(), 401: Err, 404: Err }, detail: detail("Delete the agent config") },
    )
    .get("/skills", async ({ appId }) => skills.list(appId), { response: { 200: t.Array(Skill), 401: Err }, detail: detail("List skills") })
    .put("/skills/:name", async ({ appId, params, body, status }) => respond(await skills.put(appId, params.name, body), status), {
      params: nameParam,
      body: SkillBody,
      response: { 200: Skill, 401: Err, 409: Err, 422: Err },
      detail: detail("Create or replace a skill"),
    })
    .get("/skills/:name", async ({ appId, params, status }) => respond(await skills.get(appId, params.name), status), {
      params: nameParam,
      response: { 200: Skill, 401: Err, 404: Err },
      detail: detail("Get one skill"),
    })
    .delete(
      "/skills/:name",
      async ({ appId, params, status }) => {
        const r = await skills.remove(appId, params.name);
        return "ok" in r ? status(204, undefined) : respond(r, status);
      },
      { params: nameParam, response: { 204: t.Undefined(), 401: Err, 404: Err }, detail: detail("Delete a skill") },
    )
    .get(
      "/keys",
      async ({ appId }) =>
        (await db.select().from(appApiKeys).where(eq(appApiKeys.appId, appId)).orderBy(appApiKeys.createdAt)).map((k) => ({
          id: k.id,
          name: k.name,
          key_prefix: k.keyPrefix,
          created_at: k.createdAt.toISOString(),
          last_used_at: k.lastUsedAt?.toISOString() ?? null,
        })),
      { response: { 200: t.Array(KeyInfo), 401: Err }, detail: detail("List API keys (metadata only, never the key)") },
    )
    .post("/keys", async ({ appId, body, status }) => respond(await createKey(db, appId, body.name), status), {
      body: KeyBody,
      response: { 200: KeyCreated, 401: Err, 409: Err },
      detail: detail("Create an API key (shown once; max 20 per app)"),
    })
    .delete(
      "/keys/:keyId",
      async ({ appId, params, headers, status }) => {
        const [row] = await db.select().from(appApiKeys).where(and(eq(appApiKeys.id, params.keyId), eq(appApiKeys.appId, appId)));
        if (!row) return status(404, { error: "Key not found" });
        const token = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
        if (token && hashKey(token) === row.hash) return status(409, { error: "Cannot revoke the API key you are using; create another key and use it" });
        await db.delete(appApiKeys).where(eq(appApiKeys.id, row.id));
        return status(204, undefined);
      },
      {
        params: t.Object({ keyId: t.String({ format: "uuid" }) }),
        response: { 204: t.Undefined(), 401: Err, 404: Err, 409: Err },
        detail: detail("Revoke an API key (not the one in use)"),
      },
    );
};
