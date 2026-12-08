import { defineDynamic } from "eve/connections";
import { connectionFor } from "../../src/connection";
import { getAgentConfig } from "../../src/runtime";
import { tokenStore } from "../../src/tokenStore";

// The tenant's MCP server (url, allowed tools, auth mode) comes from agent_configs, resolved once per tenant per session.
export default defineDynamic(async (ctx) => {
  const tenantId = ctx.session.auth.current?.attributes.tenantId;
  if (typeof tenantId !== "string") return null;
  const cfg = await ctx.memo(["agent-config", tenantId], () => getAgentConfig(tenantId));
  return connectionFor(tenantId, cfg, tokenStore);
});
