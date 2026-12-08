import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";
import { resolveModel } from "../src/model";
import { getAgentConfig } from "../src/runtime";

export default defineAgent({
  defaultTools: false, // no bash/file tools: the agent only gets the tenant's MCP tools and memory
  // Model and keys are server-held. A tenant may only override the model id (agent_configs.model_override).
  model: defineDynamic(async (ctx) => {
    const tenantId = ctx.session.auth.current?.attributes.tenantId;
    const override =
      typeof tenantId === "string" ? await ctx.memo(["model", tenantId], async () => (await getAgentConfig(tenantId))?.modelOverride ?? null) : null;
    return resolveModel(process.env, override);
  }),
  experimental: {
    // Postgres world: WORKFLOW_POSTGRES_URL, run `bootstrap` before first start. Keep all run data (no prune).
    workflow: { world: "@workflow/world-postgres", retention: "default" },
  },
});
