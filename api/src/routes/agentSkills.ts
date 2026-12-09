import { Elysia, t } from "elysia";
import { and, count, eq } from "drizzle-orm";
import type { Deps } from "../app";
import { adminAuth } from "../auth/admin";
import { agentSkills, apps } from "../db/schema";

const MAX_SKILLS_PER_APP = 50;
const Err = t.Object({ error: t.String() });
const Skill = t.Object({ name: t.String(), description: t.String(), content: t.String(), deferred: t.Boolean(), created_at: t.String(), updated_at: t.String() });
// Same rule eve enforces for skill names (letters, digits, _ and -, starts with a letter or digit, max 64).
const params = t.Object({ id: t.String({ format: "uuid" }), name: t.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$" }) });
const appParams = t.Object({ id: t.String({ format: "uuid" }) });
const detail = (summary: string) => ({ summary, tags: ["Agent skills"], security: [{ bearerAuth: [] }], description: "Requires the admin secret as Bearer token." });

const toApi = (s: typeof agentSkills.$inferSelect) => ({
  name: s.name,
  description: s.description,
  content: s.content,
  deferred: s.deferred,
  created_at: s.createdAt.toISOString(),
  updated_at: s.updatedAt.toISOString(),
});

export const agentSkillsRoutes = ({ db, adminSecret }: Pick<Deps, "db" | "adminSecret">) => {
  const appExists = async (id: string) => (await db.select({ id: apps.id }).from(apps).where(eq(apps.id, id))).length > 0;
  return new Elysia({ name: "agentSkills" })
    .use(adminAuth(adminSecret))
    .put(
      "/apps/:id/skills/:name",
      async ({ params, body, status }) => {
        if (!(await appExists(params.id))) return status(404, { error: "App not found" });
        const key = and(eq(agentSkills.appId, params.id), eq(agentSkills.name, params.name));
        const [existing] = await db.select({ name: agentSkills.name }).from(agentSkills).where(key);
        // shortcut: count-then-insert can overshoot the cap under concurrent creates; fine for an admin-only endpoint.
        if (!existing) {
          const [{ n }] = (await db.select({ n: count() }).from(agentSkills).where(eq(agentSkills.appId, params.id))) as [{ n: number }];
          if (n >= MAX_SKILLS_PER_APP) return status(409, { error: `An app can have at most ${MAX_SKILLS_PER_APP} skills` });
        }
        const values = { description: body.description, content: body.content, deferred: body.deferred ?? false };
        const [row] = await db
          .insert(agentSkills)
          .values({ appId: params.id, name: params.name, ...values })
          .onConflictDoUpdate({ target: [agentSkills.appId, agentSkills.name], set: { ...values, updatedAt: new Date() } })
          .returning();
        return toApi(row!);
      },
      {
        params,
        body: t.Object(
          {
            description: t.String({ minLength: 1, maxLength: 500, description: "Tells the model when to load the skill. Write it as the task that should trigger it." }),
            content: t.String({ minLength: 1, maxLength: 20_000, description: "Markdown procedure the model reads when it loads the skill." }),
            deferred: t.Optional(t.Boolean({ description: "Keep out of the system prompt; the model finds it by search. Use when an app has many skills." })),
          },
          { additionalProperties: false },
        ),
        response: { 200: Skill, 401: Err, 404: Err, 409: Err, 422: Err },
        detail: detail("Create or replace a skill"),
      },
    )
    .get(
      "/apps/:id/skills",
      async ({ params, status }) => {
        if (!(await appExists(params.id))) return status(404, { error: "App not found" });
        return (await db.select().from(agentSkills).where(eq(agentSkills.appId, params.id)).orderBy(agentSkills.name)).map(toApi);
      },
      { params: appParams, response: { 200: t.Array(Skill), 401: Err, 404: Err }, detail: detail("List an app's skills") },
    )
    .get(
      "/apps/:id/skills/:name",
      async ({ params, status }) => {
        const [row] = await db.select().from(agentSkills).where(and(eq(agentSkills.appId, params.id), eq(agentSkills.name, params.name)));
        return row ? toApi(row) : status(404, { error: "Skill not found" });
      },
      { params, response: { 200: Skill, 401: Err, 404: Err }, detail: detail("Get one skill") },
    )
    .delete(
      "/apps/:id/skills/:name",
      async ({ params, status }) => {
        const deleted = await db.delete(agentSkills).where(and(eq(agentSkills.appId, params.id), eq(agentSkills.name, params.name))).returning({ name: agentSkills.name });
        return deleted.length ? status(204, undefined) : status(404, { error: "Skill not found" });
      },
      { params, response: { 204: t.Undefined(), 401: Err, 404: Err }, detail: detail("Delete a skill") },
    );
};
