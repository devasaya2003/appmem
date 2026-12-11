import { Elysia } from "elysia";
import type { Deps } from "../app";
import { adminAuth } from "../auth/admin";
import { appExists, Config, ConfigBody, configOps, Err, idParam, respond } from "./ops";

const detail = (summary: string) => ({ summary, tags: ["Agent config"], security: [{ bearerAuth: [] }], description: "Requires the admin secret as Bearer token." });

export const agentConfigRoutes = ({ db, adminSecret }: Pick<Deps, "db" | "adminSecret">) => {
  const config = configOps(db);
  return new Elysia({ name: "agentConfig" })
    .use(adminAuth(adminSecret))
    .put(
      "/apps/:id/agent-config",
      async ({ params, body, status }) => ((await appExists(db, params.id)) ? respond(await config.put(params.id, body), status) : status(404, { error: "App not found" })),
      {
        params: idParam,
        body: ConfigBody,
        response: { 200: Config, 401: Err, 404: Err, 422: Err, 500: Err },
        detail: detail("Set an app's agent config (replaces; omitted fields reset to defaults)"),
      },
    )
    .get("/apps/:id/agent-config", async ({ params, status }) => respond(await config.get(params.id), status), {
      params: idParam,
      response: { 200: Config, 401: Err, 404: Err },
      detail: detail("Get an app's agent config (secret redacted)"),
    });
};
