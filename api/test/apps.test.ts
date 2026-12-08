import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import { eq } from "drizzle-orm";
import { buildApp } from "../src/app";
import { apiKeyAuth } from "../src/auth/apiKey";
import { appApiKeys } from "../src/db/schema";
import { resetDb, testDb } from "./helpers";

const ADMIN = "admin-secret-for-tests";
let db: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  db = await testDb();
  app = buildApp({ db, adminSecret: ADMIN });
});
beforeEach(() => resetDb(db));

const post = (path: string, body: unknown, auth: string | null = ADMIN) =>
  app.handle(
    new Request(`http://localhost/api/v1${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth === null ? {} : { authorization: `Bearer ${auth}` }) },
      body: JSON.stringify(body),
    }),
  );
const mkApp = async (slug = "buildforms") => (await (await post("/apps", { name: "BuildForms", slug })).json()) as any;

describe("POST /apps", () => {
  it("creates an app", async () => {
    const res = await post("/apps", { name: "BuildForms", slug: "buildforms" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ name: "BuildForms", slug: "buildforms" });
    expect(body.id).toBeString();
  });
  it("401 without or with wrong admin secret", async () => {
    expect((await post("/apps", { name: "a", slug: "a" }, null)).status).toBe(401);
    expect((await post("/apps", { name: "a", slug: "a" }, "wrong")).status).toBe(401);
  });
  it("401 for everything when ADMIN_SECRET is empty", async () => {
    const noAdmin = buildApp({ db, adminSecret: "" });
    const res = await noAdmin.handle(
      new Request("http://localhost/api/v1/apps", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " }, body: JSON.stringify({ name: "a", slug: "a" }) }),
    );
    expect(res.status).toBe(401);
  });
  it("422 on invalid body", async () => {
    expect((await post("/apps", { name: "", slug: "ok" })).status).toBe(422);
    expect((await post("/apps", { name: "x", slug: "Bad Slug" })).status).toBe(422);
    expect((await post("/apps", { name: "x" })).status).toBe(422);
  });
  it("409 on duplicate slug", async () => {
    await mkApp();
    expect((await post("/apps", { name: "Other", slug: "buildforms" })).status).toBe(409);
  });
});

describe("POST /apps/:id/keys", () => {
  it("returns the key once, stores only hash + prefix, and the key authenticates", async () => {
    const { id } = await mkApp();
    const res = await post(`/apps/${id}/keys`, { name: "Production" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ name: "Production", message: "Save this API key now. It will only be shown once and cannot be retrieved later." });
    expect(body.api_key).toStartWith("agent_");
    const [row] = await db.select().from(appApiKeys).where(eq(appApiKeys.id, body.id));
    expect(row.hash).not.toBe(body.api_key);
    expect(JSON.stringify(row)).not.toContain(body.api_key);
    expect(body.api_key).toContain(row.keyPrefix);
    const probe = new Elysia().use(apiKeyAuth(db)).get("/me", ({ appId }) => ({ appId }));
    const me = await probe.handle(new Request("http://localhost/me", { headers: { authorization: `Bearer ${body.api_key}` } }));
    expect(((await me.json()) as any).appId).toBe(id);
  });
  it("401 without admin secret", async () => {
    const { id } = await mkApp();
    expect((await post(`/apps/${id}/keys`, { name: "k" }, null)).status).toBe(401);
  });
  it("404 for unknown app", async () => {
    expect((await post("/apps/00000000-0000-4000-8000-000000000000/keys", { name: "k" })).status).toBe(404);
  });
  it("422 on invalid name or non-uuid id", async () => {
    const { id } = await mkApp();
    expect((await post(`/apps/${id}/keys`, { name: "" })).status).toBe(422);
    expect((await post("/apps/not-a-uuid/keys", { name: "k" })).status).toBe(422);
  });
});
