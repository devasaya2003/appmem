import { defineDynamic, defineInstructions } from "eve/instructions";
import { getAgentConfig } from "../../src/runtime";

export default defineDynamic(async (ctx) => {
  const tenantId = ctx.session.auth.current?.attributes.tenantId;
  if (typeof tenantId !== "string") return null;
  const cfg = await ctx.memo(["agent-config", tenantId], () => getAgentConfig(tenantId));
  return cfg?.instructions ? defineInstructions({ content: cfg.instructions }) : null;
});
