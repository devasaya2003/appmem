import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import { eq } from "drizzle-orm";
import { appApiKeys } from "../src/db/schema";
import { apiKeyAuth } from "../src/auth/apiKey";
import { createAppWithKey, resetDb, testDb } from "./helpers";

let db: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => { db = await testDb(); });
beforeEach(() => resetDb(db));

const probe = () => new Elysia().use(apiKeyAuth(db)).get("/me", ({ appId }) => ({ appId }));
const call = (h: Record<string, string> = {}) => probe().handle(new Request("http://localhost/me", { headers: h }));

describe("apiKeyAuth", () => {
  it("resolves appId for a valid key", async () => {
    const { app, headers } = await createAppWithKey(db);
    const res = await call(headers);
    expect(res.status).toBe(200);
    expect((await res.json()).appId).toBe(app.id);
  });
  it("401 on missing, malformed, unknown and tampered keys", async () => {
    const { key } = await createAppWithKey(db);
    for (const h of [{} as Record<string, string>, { authorization: "Bearer nope" }, { authorization: "Basic abc" }, { authorization: `Bearer ${key.slice(0, -1)}x` }]) {
      expect((await call(h)).status).toBe(401);
    }
  });
  it("sets last_used_at and does not rewrite it within a minute", async () => {
    const { headers } = await createAppWithKey(db);
    const lastUsed = async () => (await db.select().from(appApiKeys))[0].lastUsedAt;
    expect(await lastUsed()).toBeNull();
    await call(headers);
    await Bun.sleep(50); // update is fire-and-forget
    const first = await lastUsed();
    expect(first).toBeInstanceOf(Date);
    await call(headers);
    await Bun.sleep(50);
    expect((await lastUsed())!.getTime()).toBe(first!.getTime());
  });
});
