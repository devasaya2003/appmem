import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { buildApp } from "../src/app";
import { createAppWithKey, resetDb, testDb } from "./helpers";

// Needs Postgres (see helpers.ts). Key-scoped routes: the app comes from the Bearer key, never from the URL.
const ADMIN = "admin-secret-for-tests";
let db: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => { db = await testDb(); app = buildApp({ db, adminSecret: ADMIN }); });
beforeEach(() => resetDb(db));

const call = (method: string, path: string, auth: string | null, body?: unknown) =>
  app.handle(new Request(`http://localhost/api/v1${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(auth === null ? {} : { authorization: `Bearer ${auth}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
const json = async (res: Response) => (await res.json()) as any;
const skill = { description: "Use when the user asks to review a quote.", content: "1. Open the quote.\n2. Check margins." };

describe("skills", () => {
  it("full CRUD without an app id; deferred defaults to false", async () => {
    const { key } = await createAppWithKey(db);
    expect(await json(await call("GET", "/skills", key))).toEqual([]);
    const put = await call("PUT", "/skills/quote-review", key, skill);
    expect(put.status).toBe(200);
    expect(await json(put)).toMatchObject({ name: "quote-review", ...skill, deferred: false });
    expect((await json(await call("GET", "/skills", key))).map((s: any) => s.name)).toEqual(["quote-review"]);
    expect(await json(await call("GET", "/skills/quote-review", key))).toMatchObject({ name: "quote-review" });
    expect((await call("PUT", "/skills/quote-review", key, { ...skill, content: "v2", deferred: true })).status).toBe(200);
    expect(await json(await call("GET", "/skills/quote-review", key))).toMatchObject({ content: "v2", deferred: true });
    expect((await call("DELETE", "/skills/quote-review", key)).status).toBe(204);
    expect((await call("GET", "/skills/quote-review", key)).status).toBe(404);
    expect((await call("DELETE", "/skills/quote-review", key)).status).toBe(404);
  });
  it("422 for a bad name or body", async () => {
    const { key } = await createAppWithKey(db);
    expect((await call("PUT", "/skills/bad name!", key, skill)).status).toBe(422);
    expect((await call("PUT", "/skills/ok", key, { description: "", content: "x" })).status).toBe(422);
  });
  it("caps an app at 50 skills; replacing an existing one at the cap still works", async () => {
    const { key } = await createAppWithKey(db);
    for (let i = 0; i < 50; i++) expect((await call("PUT", `/skills/s${i}`, key, skill)).status).toBe(200);
    expect((await call("PUT", "/skills/one-too-many", key, skill)).status).toBe(409);
    expect((await call("PUT", "/skills/s0", key, { ...skill, content: "updated" })).status).toBe(200);
  });
});

describe("agent config (instructions)", () => {
  it("GET 404 until set, then PUT / GET / DELETE", async () => {
    const { key } = await createAppWithKey(db);
    expect((await call("GET", "/agent-config", key)).status).toBe(404);
    const put = await call("PUT", "/agent-config", key, { instructions: "Be proactive.", allowed_tools: ["search_tools"] });
    expect(put.status).toBe(200);
    expect(await json(put)).toMatchObject({ instructions: "Be proactive.", allowed_tools: ["search_tools"], has_static_secret: false });
    expect(await json(await call("GET", "/agent-config", key))).toMatchObject({ instructions: "Be proactive." });
    expect((await call("DELETE", "/agent-config", key)).status).toBe(204);
    expect((await call("GET", "/agent-config", key)).status).toBe(404);
    expect((await call("DELETE", "/agent-config", key)).status).toBe(404);
  });
  it("422 for static mode without a secret and for a secret outside static mode", async () => {
    const { key } = await createAppWithKey(db);
    expect((await call("PUT", "/agent-config", key, { mcp_auth_mode: "static" })).status).toBe(422);
    expect((await call("PUT", "/agent-config", key, { mcp_static_secret: "x" })).status).toBe(422);
  });
});

describe("app", () => {
  it("returns the app that owns the key", async () => {
    const { key, app: owned } = await createAppWithKey(db, "fuinno");
    expect(await json(await call("GET", "/app", key))).toMatchObject({ id: owned.id, slug: "fuinno" });
  });
});

describe("keys", () => {
  it("lists metadata only: never the hash or the full key", async () => {
    const { key } = await createAppWithKey(db);
    const res = await call("GET", "/keys", key);
    const text = await res.text();
    expect(text).not.toContain(key);
    expect(text).not.toContain("hash");
    expect(JSON.parse(text)[0]).toMatchObject({ name: "test" });
    expect(Object.keys(JSON.parse(text)[0]).sort()).toEqual(["created_at", "id", "key_prefix", "last_used_at", "name"]);
  });
  it("creates a key that authenticates, and revoking it stops it", async () => {
    const { key } = await createAppWithKey(db);
    const created = await json(await call("POST", "/keys", key, { name: "second" }));
    expect(created.api_key).toStartWith("agent_");
    expect((await call("GET", "/app", created.api_key)).status).toBe(200);
    expect((await call("DELETE", `/keys/${created.id}`, key)).status).toBe(204);
    expect((await call("GET", "/app", created.api_key)).status).toBe(401);
    expect((await json(await call("GET", "/keys", key))).map((k: any) => k.id)).not.toContain(created.id);
  });
  it("409 when revoking the key in use, 404 for an unknown key", async () => {
    const { key } = await createAppWithKey(db);
    const mine = (await json(await call("GET", "/keys", key)))[0].id;
    expect((await call("DELETE", `/keys/${mine}`, key)).status).toBe(409);
    expect((await call("GET", "/app", key)).status).toBe(200);
    expect((await call("DELETE", `/keys/${crypto.randomUUID()}`, key)).status).toBe(404);
  });
  it("caps an app at 20 keys", async () => {
    const { key } = await createAppWithKey(db);
    for (let i = 0; i < 19; i++) expect((await call("POST", "/keys", key, { name: `k${i}` })).status).toBe(200);
    expect((await call("POST", "/keys", key, { name: "one-too-many" })).status).toBe(409);
  });
});

describe("tenant isolation", () => {
  it("key A never sees or touches app B's skills, config or keys", async () => {
    const a = await createAppWithKey(db, "tenant-a");
    const b = await createAppWithKey(db, "tenant-b");
    await call("PUT", "/skills/b-secret", b.key, skill);
    await call("PUT", "/agent-config", b.key, { instructions: "B only" });
    const bKeyId = (await json(await call("GET", "/keys", b.key)))[0].id;

    expect(await json(await call("GET", "/skills", a.key))).toEqual([]);
    expect((await call("GET", "/skills/b-secret", a.key)).status).toBe(404);
    expect((await call("DELETE", "/skills/b-secret", a.key)).status).toBe(404);
    expect((await call("GET", "/agent-config", a.key)).status).toBe(404);
    expect((await json(await call("GET", "/keys", a.key))).map((k: any) => k.id)).not.toContain(bKeyId);
    expect((await call("DELETE", `/keys/${bKeyId}`, a.key)).status).toBe(404);

    expect((await call("GET", "/app", b.key)).status).toBe(200); // B's key is untouched
    expect(await json(await call("GET", "/skills/b-secret", b.key))).toMatchObject({ name: "b-secret" });
    expect(await json(await call("GET", "/app", a.key))).toMatchObject({ id: a.app.id });
  });
});

describe("auth", () => {
  it("401 for no token, an invalid key, and the admin secret on key routes", async () => {
    for (const auth of [null, "agent_nope", ADMIN]) {
      expect((await call("GET", "/skills", auth)).status).toBe(401);
      expect((await call("GET", "/keys", auth)).status).toBe(401);
      expect((await call("GET", "/agent-config", auth)).status).toBe(401);
    }
  });
  it("admin /apps/:id/... still works with the admin secret and rejects an app key; POST /apps is admin-only", async () => {
    const { key, app: owned } = await createAppWithKey(db);
    expect((await call("PUT", `/apps/${owned.id}/skills/s`, ADMIN, skill)).status).toBe(200);
    expect((await call("PUT", `/apps/${owned.id}/skills/s`, key, skill)).status).toBe(401);
    expect((await call("GET", `/apps/${owned.id}/agent-config`, key)).status).toBe(401);
    expect((await call("POST", "/apps", key, { name: "x", slug: "x" })).status).toBe(401);
    expect((await call("POST", "/apps", ADMIN, { name: "x", slug: "x" })).status).toBe(200);
    expect(await json(await call("GET", "/skills", key))).toMatchObject([{ name: "s" }]); // admin-written skill is visible to the tenant
  });
});
