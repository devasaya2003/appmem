import { describe, expect, it } from "bun:test";
import { connectionFor } from "../src/connection";
import { createTokenStore } from "../src/tokenStore";

const base = { instructions: "", mcpUrl: "https://erp.example.com/mcp/v1", mcpAuthMode: "forward_user_token" as const, mcpStaticSecret: null, allowedTools: ["search_tools"], modelOverride: null };
const jwt = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;

describe("connectionFor", () => {
  it("returns null with no config or no mcp url", () => {
    const store = createTokenStore();
    expect(connectionFor("t", null, store)).toBeNull();
    expect(connectionFor("t", { ...base, mcpUrl: null }, store)).toBeNull();
  });
  it("forward mode: uses the caller's stored token, fails closed without one", async () => {
    const store = createTokenStore();
    const c = connectionFor("t", base, store)!;
    expect(c.url).toBe(base.mcpUrl);
    expect(c.tools).toEqual({ allow: ["search_tools"] });
    const auth = c.auth as { principalType: string; getToken: (a: { principal: { type: string; id: string } }) => Promise<{ token: string }> };
    expect(auth.principalType).toBe("user");
    await expect(auth.getToken({ principal: { type: "user", id: "t:u1" } })).rejects.toThrow(/token/i);
    store.set("t:u1", jwt(Math.floor(Date.now() / 1000) + 600));
    expect((await auth.getToken({ principal: { type: "user", id: "t:u1" } })).token).toContain("h.");
    // another user's token is never used
    await expect(auth.getToken({ principal: { type: "user", id: "t:u2" } })).rejects.toThrow();
  });
  it("forward mode: refuses an expired token", async () => {
    const store = createTokenStore();
    store.set("t:u1", jwt(Math.floor(Date.now() / 1000) - 10));
    const auth = connectionFor("t", base, store)!.auth as { getToken: (a: { principal: { type: string; id: string } }) => Promise<unknown> };
    await expect(auth.getToken({ principal: { type: "user", id: "t:u1" } })).rejects.toThrow(/expired/i);
  });
  it("static mode: sends the decrypted secret and omits the tool filter when none allowed", async () => {
    const c = connectionFor("t", { ...base, mcpAuthMode: "static", mcpStaticSecret: "s3cret", allowedTools: [] }, createTokenStore())!;
    expect(c.tools).toBeUndefined();
    expect(await (c.auth as { getToken: () => Promise<{ token: string }> }).getToken()).toEqual({ token: "s3cret" });
  });
  it("static mode without a secret is not usable", () => {
    expect(connectionFor("t", { ...base, mcpAuthMode: "static", mcpStaticSecret: null }, createTokenStore())).toBeNull();
  });
});
