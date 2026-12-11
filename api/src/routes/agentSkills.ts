import { Elysia, t } from "elysia";
import type { Deps } from "../app";
import { adminAuth } from "../auth/admin";
import { appExists, Err, idParam, respond, Skill, SkillBody, skillName, skillOps } from "./ops";

const params = t.Object({ id: idParam.properties.id, name: skillName });
const detail = (summary: string) => ({ summary, tags: ["Agent skills"], security: [{ bearerAuth: [] }], description: "Requires the admin secret as Bearer token." });

export const agentSkillsRoutes = ({ db, adminSecret }: Pick<Deps, "db" | "adminSecret">) => {
  const skills = skillOps(db);
  return new Elysia({ name: "agentSkills" })
    .use(adminAuth(adminSecret))
    .put(
      "/apps/:id/skills/:name",
      async ({ params, body, status }) => ((await appExists(db, params.id)) ? respond(await skills.put(params.id, params.name, body), status) : status(404, { error: "App not found" })),
      { params, body: SkillBody, response: { 200: Skill, 401: Err, 404: Err, 409: Err, 422: Err }, detail: detail("Create or replace a skill") },
    )
    .get(
      "/apps/:id/skills",
      async ({ params, status }) => ((await appExists(db, params.id)) ? skills.list(params.id) : status(404, { error: "App not found" })),
      { params: idParam, response: { 200: t.Array(Skill), 401: Err, 404: Err }, detail: detail("List an app's skills") },
    )
    .get("/apps/:id/skills/:name", async ({ params, status }) => respond(await skills.get(params.id, params.name), status), {
      params,
      response: { 200: Skill, 401: Err, 404: Err },
      detail: detail("Get one skill"),
    })
    .delete(
      "/apps/:id/skills/:name",
      async ({ params, status }) => {
        const r = await skills.remove(params.id, params.name);
        return "ok" in r ? status(204, undefined) : respond(r, status);
      },
      { params, response: { 204: t.Undefined(), 401: Err, 404: Err }, detail: detail("Delete a skill") },
    );
};
