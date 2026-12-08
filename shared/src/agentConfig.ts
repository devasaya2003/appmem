import type postgres from "postgres";
import { decryptSecret } from "./crypto";

export type AgentConfig = {
  instructions: string;
  mcpUrl: string | null;
  mcpAuthMode: "forward_user_token" | "static";
  mcpStaticSecret: string | null;
  allowedTools: string[];
  modelOverride: string | null;
};

/** The tenant's agent settings, or null when none are configured. The static MCP secret is returned decrypted. */
export async function getAgentConfig(sql: postgres.Sql, appId: string): Promise<AgentConfig | null> {
  const [r] = await sql`select instructions, mcp_url, mcp_auth_mode, mcp_static_secret_enc, allowed_tools, model_override
    from agent_configs where app_id = ${appId}`;
  if (!r) return null;
  return {
    instructions: r.instructions,
    mcpUrl: r.mcp_url,
    mcpAuthMode: r.mcp_auth_mode,
    mcpStaticSecret: r.mcp_static_secret_enc ? decryptSecret(r.mcp_static_secret_enc) : null,
    allowedTools: r.allowed_tools,
    modelOverride: r.model_override,
  };
}
