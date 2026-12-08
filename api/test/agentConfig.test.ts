import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { getAgentConfig } from "@appmem/shared";
import { sql as dsql } from "drizzle-orm";
import { buildApp } from "../src/app";
import { resetDb, testDb } from "./helpers";

process.env.APPMEM_ENCRYPTION_KEY = "00".repeat(31) + "01";
const ADMIN = "admin-secret-for-tests";
let db: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => { db = await testDb(); app = buildApp({ db, adminSecret: ADMIN }); });
beforeEach(() => resetDb(db));

const call = (method: string, path: string, body?: unknown, auth: string | null = ADMIN) =>
  app.handle(new Request(`http://localhost/api/v1${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(auth === null ? {} : { authorization: `Bearer ${auth}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
const mkApp = async (slug = "fuinno") => ((await (await call("POST", "/apps", { name: slug, slug })).json()) as any).id as string;
const put = (id: string, body: unknown, auth: string | null = ADMIN) => call("PUT", `/apps/${id}/agent-config`, body, auth);

describe("auth and lookup", () => {
  it("401 without or with the wrong admin secret, on both verbs", async () => {
    const id = await mkApp();
    for (const a of [null, "wrong"]) {
      expect((await put(id, {}, a)).status).toBe(401);
      expect((await call("GET", `/apps/${id}/agent-config`, undefined, a)).status).toBe(401);
    }
  });
  it("404 for an unknown app, 422 for a non-uuid id", async () => {
    const missing = crypto.randomUUID();
    expect((await put(missing, {})).status).toBe(404);
    expect((await call("GET", `/apps/${missing}/agent-config`)).status).toBe(404);
    expect((await put("nope", {})).status).toBe(422);
  });
  it("GET is 404 until a config is set", async () => {
    const id = await mkApp();
    expect((await call("GET", `/apps/${id}/agent-config`)).status).toBe(404);
  });
});

describe("PUT/GET", () => {
  it("stores a forward-token config and returns it", async () => {
    const id = await mkApp();
    const res = await put(id, { instructions: "Be brief", mcp_url: "https://erp.example.com/mcp/v1", allowed_tools: ["search_tools"], model_override: "m1" });
    expect(res.status).toBe(200);
    const want = { app_id: id, instructions: "Be brief", mcp_url: "https://erp.example.com/mcp/v1", mcp_auth_mode: "forward_user_token", has_static_secret: false, allowed_tools: ["search_tools"], model_override: "m1" };
    expect(await res.json()).toMatchObject(want);
    expect(await (await call("GET", `/apps/${id}/agent-config`)).json()).toMatchObject(want);
  });
  it("PUT replaces: omitted fields go back to defaults", async () => {
    const id = await mkApp();
    await put(id, { instructions: "x", allowed_tools: ["a"], model_override: "m" });
    expect(await (await put(id, {})).json()).toMatchObject({ instructions: "", mcp_url: null, allowed_tools: [], model_override: null, mcp_auth_mode: "forward_user_token" });
  });
  it("encrypts the static secret, never returns it, and getAgentConfig decrypts it", async () => {
    const id = await mkApp();
    const res = await put(id, { mcp_url: "http://mcp.internal", mcp_auth_mode: "static", mcp_static_secret: "s3cr3t-token" });
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json()) + (await (await call("GET", `/apps/${id}/agent-config`)).text());
    expect(text).not.toContain("s3cr3t-token");
    expect(text).toContain('"has_static_secret":true');
    const [raw] = await db.execute(dsql`select mcp_static_secret_enc from agent_configs where app_id = ${id}`);
    expect(String(raw!.mcp_static_secret_enc)).not.toContain("s3cr3t-token");
    expect((await getAgentConfig(db.$client, id))!.mcpStaticSecret).toBe("s3cr3t-token");
  });
  it("keeps the stored secret when a later PUT omits it, and rotates when given a new one", async () => {
    const id = await mkApp();
    await put(id, { mcp_auth_mode: "static", mcp_static_secret: "one" });
    await put(id, { mcp_auth_mode: "static", instructions: "changed" });
    expect((await getAgentConfig(db.$client, id))!.mcpStaticSecret).toBe("one");
    await put(id, { mcp_auth_mode: "static", mcp_static_secret: "two" });
    expect((await getAgentConfig(db.$client, id))!.mcpStaticSecret).toBe("two");
  });
  it("switching to forward_user_token clears the stored secret", async () => {
    const id = await mkApp();
    await put(id, { mcp_auth_mode: "static", mcp_static_secret: "one" });
    expect(await (await put(id, { mcp_auth_mode: "forward_user_token" })).json()).toMatchObject({ has_static_secret: false });
    expect((await getAgentConfig(db.$client, id))!.mcpStaticSecret).toBeNull();
  });
});

describe("validation", () => {
  it("static mode needs a secret on first set; forward mode refuses one", async () => {
    const id = await mkApp();
    expect((await put(id, { mcp_auth_mode: "static" })).status).toBe(422);
    expect((await put(id, { mcp_auth_mode: "forward_user_token", mcp_static_secret: "x" })).status).toBe(422);
  });
  it("rejects non-http(s) urls, bad modes, empty tool names and unknown fields", async () => {
    const id = await mkApp();
    for (const body of [{ mcp_url: "ftp://x" }, { mcp_url: "javascript:alert(1)" }, { mcp_auth_mode: "magic" }, { allowed_tools: [""] }, { allowed_tools: "a" }, { app_id: "x" }]) {
      expect((await put(id, body)).status).toBe(422);
    }
  });
  it("500 with a generic message (no secret) when the encryption key is not configured", async () => {
    const id = await mkApp();
    const saved = process.env.APPMEM_ENCRYPTION_KEY;
    delete process.env.APPMEM_ENCRYPTION_KEY;
    const res = await put(id, { mcp_auth_mode: "static", mcp_static_secret: "leak-me" });
    process.env.APPMEM_ENCRYPTION_KEY = saved;
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("leak-me");
  });
});
