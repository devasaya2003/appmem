import { Elysia } from "elysia";
import { openapi } from "@elysiajs/openapi";
import { appsRoutes } from "./routes/apps";
import { agentConfigRoutes } from "./routes/agentConfig";
import { agentSkillsRoutes } from "./routes/agentSkills";
import { tenantRoutes } from "./routes/tenant";
import { config } from "./config";
import { makeDb, type Db } from "./db/client";
import { conversationRoutes } from "./routes/conversations";
import { memoryRoutes } from "./routes/memories";
import { httpGraphiti, type GraphitiClient } from "./graphiti";

export type Deps = { db: Db; adminSecret: string; graphiti: GraphitiClient };

export const buildApp = ({ db = makeDb(), adminSecret = config.adminSecret, graphiti = httpGraphiti() }: Partial<Deps> = {}) =>
  // normalize:false — the default silently coerces e.g. "x" into {"0":"x"} for object schemas instead of returning 422.
  new Elysia({ prefix: "/api/v1", normalize: false })
    .use(
      openapi({
        path: "/docs",
        specPath: "/openapi.json",
        documentation: {
          info: { title: "appmem API", version: "0.1.0", description: "Chat persistence and Graphiti-backed agent memory." },
          components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", description: "Application API key (agent_...)" } } },
        },
      }),
    )
    .get("/health", () => ({ status: "ok" }), { detail: { summary: "Health check", tags: ["System"] } })
    .use(appsRoutes({ db, adminSecret }))
    .use(agentConfigRoutes({ db, adminSecret }))
    .use(agentSkillsRoutes({ db, adminSecret }))
    .use(tenantRoutes({ db }))
    .use(conversationRoutes(db))
    .use(memoryRoutes(db, graphiti))
    // ROUTES: each slice adds one `.use(...)` line here, using { db, adminSecret }.
    ;
