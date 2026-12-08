import { beforeEach, describe, expect, it } from "bun:test";
import { createAuth } from "../src/auth";
import { createTokenStore } from "../src/tokenStore";

const APP = "11111111-2222-3333-4444-555555555555";
let store = createTokenStore();
const resolveKey = async (bearer: string) => (bearer === "agent_good" ? { appId: APP } : null);
const call = (headers: Record<string, string>) =>
  createAuth({ resolveKey, tokenStore: store })(new Request("http://localhost/eve/v1/session", { headers }));

beforeEach(() => { store = createTokenStore(); });

describe("createAuth", () => {
  it("rejects missing, malformed and unknown keys", async () => {
    expect(await call({ "x-user-id": "u1" })).toBeNull();
    expect(await call({ authorization: "Basic abc", "x-user-id": "u1" })).toBeNull();
    expect(await call({ authorization: "Bearer agent_bad", "x-user-id": "u1" })).toBeNull();
  });
  it("rejects a valid key without x-user-id (or with an oversized one)", async () => {
    expect(await call({ authorization: "Bearer agent_good" })).toBeNull();
    expect(await call({ authorization: "Bearer agent_good", "x-user-id": "  " })).toBeNull();
    expect(await call({ authorization: "Bearer agent_good", "x-user-id": "x".repeat(300) })).toBeNull();
  });
  it("returns a tenant-scoped user principal", async () => {
    const r = await call({ authorization: "Bearer agent_good", "x-user-id": "user_1" });
    expect(r).toEqual({
      authenticator: "appmem",
      issuer: "appmem",
      principalType: "user",
      principalId: `${APP}:user_1`,
      subject: "user_1",
      attributes: { tenantId: APP, userId: "user_1" },
    });
  });
  it("keeps x-user-token in the store only, never in the principal", async () => {
    const r = await call({ authorization: "Bearer agent_good", "x-user-id": "user_1", "x-user-token": "clerk.jwt.value" });
    expect(JSON.stringify(r)).not.toContain("clerk.jwt.value");
    expect(store.get(`${APP}:user_1`)).toBe("clerk.jwt.value");
  });
  it("does not store a token for a rejected request", async () => {
    await call({ authorization: "Bearer agent_bad", "x-user-id": "user_1", "x-user-token": "t" });
    expect(store.get(`${APP}:user_1`)).toBeUndefined();
  });
});
