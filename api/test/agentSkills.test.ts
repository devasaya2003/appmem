import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { getAgentSkills } from "@appmem/shared";
import { buildApp } from "../src/app";
import { resetDb, testDb } from "./helpers";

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
const skill = { description: "Use when the user asks to review a quote.", content: "1. Open the quote.\n2. Check margins." };
const put = (id: string, name: string, body: unknown = skill, auth: string | null = ADMIN) => call("PUT", `/apps/${id}/skills/${name}`, body, auth);

describe("auth and lookup", () => {
  it("401 without or with the wrong admin secret on every verb", async () => {
    const id = await mkApp();
    for (const a of [null, "wrong"]) {
      expect((await put(id, "s", skill, a)).status).toBe(401);
      expect((await call("GET", `/apps/${id}/skills`, undefined, a)).status).toBe(401);
      expect((await call("GET", `/apps/${id}/skills/s`, undefined, a)).status).toBe(401);
      expect((await call("DELETE", `/apps/${id}/skills/s`, undefined, a)).status).toBe(401);
    }
  });
  it("404 for an unknown app, 422 for a non-uuid id", async () => {
    const missing = crypto.randomUUID();
    expect((await put(missing, "s")).status).toBe(404);
    expect((await call("GET", `/apps/${missing}/skills`)).status).toBe(404);
    expect((await put("nope", "s")).status).toBe(422);
  });
});

describe("create, read, update, delete", () => {
  it("creates a skill, defaulting deferred to false", async () => {
    const id = await mkApp();
    const res = await put(id, "quote-review");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: "quote-review", ...skill, deferred: false });
    expect(await getAgentSkills(db.$client, id)).toEqual([{ name: "quote-review", ...skill, deferred: false }]);
  });
  it("PUT again replaces the skill instead of duplicating it", async () => {
    const id = await mkApp();
    await put(id, "s");
    await put(id, "s", { description: "New", content: "New body", deferred: true });
    expect(await getAgentSkills(db.$client, id)).toEqual([{ name: "s", description: "New", content: "New body", deferred: true }]);
  });
  it("lists and fetches skills, 404 for a missing one", async () => {
    const id = await mkApp();
    await put(id, "b"); await put(id, "a");
    const list = (await (await call("GET", `/apps/${id}/skills`)).json()) as any[];
    expect(list.map((s) => s.name)).toEqual(["a", "b"]);
    expect((await (await call("GET", `/apps/${id}/skills/a`)).json()) as any).toMatchObject({ name: "a", ...skill });
    expect((await call("GET", `/apps/${id}/skills/missing`)).status).toBe(404);
  });
  it("deletes a skill, 404 when it does not exist", async () => {
    const id = await mkApp();
    await put(id, "s");
    expect((await call("DELETE", `/apps/${id}/skills/s`)).status).toBe(204);
    expect(await getAgentSkills(db.$client, id)).toEqual([]);
    expect((await call("DELETE", `/apps/${id}/skills/s`)).status).toBe(404);
  });
});

describe("validation", () => {
  it("rejects names eve would refuse", async () => {
    const id = await mkApp();
    for (const bad of ["-lead", "has space", "dot.name", "a".repeat(65), "ünï"]) expect((await put(id, encodeURIComponent(bad))).status).toBe(422);
    for (const ok of ["a", "Quote_Review-2", "9lives", "a".repeat(64)]) expect((await put(id, ok)).status).toBe(200);
  });
  it("requires a description and content, rejects empty, oversized and unknown fields", async () => {
    const id = await mkApp();
    expect((await put(id, "s", { content: "x" })).status).toBe(422);
    expect((await put(id, "s", { description: "d" })).status).toBe(422);
    expect((await put(id, "s", { description: "", content: "x" })).status).toBe(422);
    expect((await put(id, "s", { description: "d", content: "" })).status).toBe(422);
    expect((await put(id, "s", { description: "d".repeat(501), content: "x" })).status).toBe(422);
    expect((await put(id, "s", { description: "d", content: "x".repeat(20_001) })).status).toBe(422);
    expect((await put(id, "s", { ...skill, files: { "references/a.md": "x" } })).status).toBe(422);
  });
  it("caps skills per app at 50 but still allows updating an existing one", async () => {
    const id = await mkApp();
    for (let i = 0; i < 50; i++) expect((await put(id, `s${i}`)).status).toBe(200);
    expect((await put(id, "one-too-many")).status).toBe(409);
    expect((await put(id, "s0", { ...skill, description: "changed" })).status).toBe(200);
  });
});

describe("isolation", () => {
  it("one app never sees or deletes another app's skills", async () => {
    const a = await mkApp("a"); const b = await mkApp("b");
    await put(a, "secret-playbook");
    expect(((await (await call("GET", `/apps/${b}/skills`)).json()) as any[])).toEqual([]);
    expect((await call("GET", `/apps/${b}/skills/secret-playbook`)).status).toBe(404);
    expect((await call("DELETE", `/apps/${b}/skills/secret-playbook`)).status).toBe(404);
    expect(await getAgentSkills(db.$client, a)).toHaveLength(1);
  });
});
