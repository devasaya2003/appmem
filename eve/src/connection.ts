import type { AgentConfig } from "@appmem/shared";
import { defineMcpClientConnection } from "eve/connections";
import type { TokenStore } from "./tokenStore";

const jwtExpMs = (jwt: string) => {
  try {
    const exp = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString()).exp;
    return typeof exp === "number" ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
};

/** The tenant's MCP connection, or null when none is configured/usable. Forward mode fails closed. */
export function connectionFor(tenantId: string, cfg: AgentConfig | null, tokens: TokenStore) {
  if (!cfg?.mcpUrl) return null;
  const secret = cfg.mcpStaticSecret;
  if (cfg.mcpAuthMode === "static" && !secret) return null;
  return defineMcpClientConnection({
    url: cfg.mcpUrl,
    description: "The application's own tools. Calls run with the signed-in user's access.",
    instanceKey: `${tenantId}:${cfg.mcpUrl}`,
    ...(cfg.allowedTools.length ? { tools: { allow: cfg.allowedTools } } : {}),
    auth:
      cfg.mcpAuthMode === "static"
        ? { getToken: async () => ({ token: secret! }) }
        : {
            principalType: "user",
            async getToken({ principal }) {
              const token = principal.type === "user" ? tokens.get(principal.id) : undefined;
              if (!token) throw new Error("No user token available; send x-user-token with the message");
              const expiresAt = jwtExpMs(token);
              if (expiresAt !== undefined && expiresAt <= Date.now()) throw new Error("User token expired; send a fresh x-user-token with the next message");
              return { token, expiresAt };
            },
          },
  });
}
