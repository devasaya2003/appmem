process.env.TEST_DB = "appmem_test_mem";
import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { buildApp } from "../src/app";
import { GraphitiError, type GraphitiClient } from "../src/graphiti";
import { createAppWithKey, resetDb, testDb } from "./helpers";

const KEY = "AIza-super-secret-provider-key";
const provider = { name: "gemini", api_key: KEY, llm_model: "gemini-3.5-flash", small_llm_model: "gemini-3.5-flash-lite", embedding_model: "gemini-embedding-001" };
const nodash = (id: string) => id.replaceAll("-", "");
const userHash = (u: string) => createHash("sha256").update(u).digest("hex").slice(0, 16);

let db: Awaited<ReturnType<typeof testDb>>;
let calls: { op: string; req: any }[];
let fail: Error | null;

const graphiti: GraphitiClient = {
  async ingest(req) {
    calls.push({ op: "ingest", req });
    if (fail) throw fail;
    return { episode_id: "ep-1", nodes: 2, edges: 1, facts: ["User prefers concise reports"] };
  },
  async search(req) {
    calls.push({ op: "search", req });
    if (fail) throw fail;
    return { results: [{ uuid: "e1", name: "PREFERS", fact: "User prefers concise reports", episodes: ["ep-1"], valid_at: null, invalid_at: null, created_at: "2026-01-01T00:00:00Z", expired_at: null }] };
  },
};

beforeAll(async () => { db = await testDb(); });
beforeEach(async () => { await resetDb(db); calls = []; fail = null; });
afterEach(() => { fail = null; });

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  buildApp({ db, graphiti }).handle(
    new Request(`http://localhost/api/v1/memories${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
  );

describe("auth + validation", () => {
  it("401 without a valid key", async () => {
    expect((await post("", { content: "x", provider })).status).toBe(401);
    expect((await post("/search", { query: "x", provider }, { authorization: "Bearer nope" })).status).toBe(401);
    expect(calls).toHaveLength(0);
  });
  it("422 on bad body", async () => {
    const { headers } = await createAppWithKey(db);
    expect((await post("", { content: "", provider }, headers)).status).toBe(422);
    expect((await post("", { content: "x", provider: { ...provider, name: "openai" } }, headers)).status).toBe(422);
    expect((await post("", { content: "x", provider: { ...provider, api_key: "" } }, headers)).status).toBe(422);
    const { small_llm_model: _omit, ...noSmall } = provider;
    expect((await post("", { content: "x", provider: noSmall }, headers)).status).toBe(422);
    expect((await post("/search", { query: "x", provider: noSmall }, headers)).status).toBe(422);
    expect((await post("/search", { provider }, headers)).status).toBe(422);
    expect(calls).toHaveLength(0);
  });
});

describe("ingest", () => {
  it("uses the app group when no user_id and returns the result", async () => {
    const { app, headers } = await createAppWithKey(db);
    const res = await post("", { content: "The user prefers concise reports.", provider }, headers);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ episode_id: "ep-1", nodes: 2, edges: 1, facts: ["User prefers concise reports"] });
    expect(calls[0]!.req.group_id).toBe(`app_${nodash(app.id)}`);
    expect(calls[0]!.req.provider).toEqual(provider);
  });
  it("uses a user-scoped group when user_id is given", async () => {
    const { app, headers } = await createAppWithKey(db);
    await post("", { user_id: "user_123", content: "x", provider }, headers);
    expect(calls[0]!.req.group_id).toBe(`app_${nodash(app.id)}__u_${userHash("user_123")}`);
  });
  it("rejects a client-supplied app_id and isolates two apps by their own key", async () => {
    const a = await createAppWithKey(db, "a");
    const b = await createAppWithKey(db, "b");
    expect((await post("", { content: "x", provider, app_id: b.app.id }, a.headers)).status).toBe(422);
    expect(calls).toHaveLength(0);
    await post("", { content: "x", provider }, a.headers);
    await post("", { content: "x", provider }, b.headers);
    expect(calls[0]!.req.group_id).toBe(`app_${nodash(a.app.id)}`);
    expect(calls[1]!.req.group_id).toBe(`app_${nodash(b.app.id)}`);
  });
});

describe("search", () => {
  it("app-level search queries only the app group; user search only the user group", async () => {
    const { app, headers } = await createAppWithKey(db);
    const res = await post("/search", { query: "prefs", provider }, headers);
    expect(res.status).toBe(200);
    expect((await res.json()).results[0].fact).toBe("User prefers concise reports");
    await post("/search", { user_id: "user_123", query: "prefs", provider }, headers);
    expect(calls[0]!.req.group_id).toBe(`app_${nodash(app.id)}`);
    expect(calls[1]!.req.group_id).toBe(`app_${nodash(app.id)}__u_${userHash("user_123")}`);
  });
});

describe("upstream errors + secrecy", () => {
  it.each([409, 422, 502, 504])("passes through %i", async (status) => {
    const { headers } = await createAppWithKey(db);
    fail = new GraphitiError(status, "nope");
    const res = await post("", { content: "x", provider }, headers);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: "nope" });
  });
  it("maps unexpected failures (graphiti down) to 502", async () => {
    const { headers } = await createAppWithKey(db);
    fail = new TypeError("fetch failed");
    expect((await post("/search", { query: "x", provider }, headers)).status).toBe(502);
  });
  it("never echoes or logs the provider api_key", async () => {
    const { headers } = await createAppWithKey(db);
    const spies = [spyOn(console, "log"), spyOn(console, "error"), spyOn(console, "warn")];
    fail = new GraphitiError(502, `401 invalid key ${KEY}`);
    const res = await post("", { content: "x", provider }, headers);
    const ok = await (async () => { fail = null; return post("/search", { query: "x", provider }, headers); })();
    const text = (await res.text()) + (await ok.text()) + spies.map((s) => JSON.stringify(s.mock.calls)).join("");
    spies.forEach((s) => s.mockRestore());
    expect(text).not.toContain(KEY);
  });
});
