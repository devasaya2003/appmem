import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { buildApp } from "../src/app";
import { conversationRoutes } from "../src/routes/conversations";
import { conversations } from "../src/db/schema";
import { Elysia } from "elysia";
import { createAppWithKey, resetDb, testDb } from "./helpers";

let db: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => { db = await testDb(); app = buildApp({ db }); });
beforeEach(() => resetDb(db));

const U1 = { "x-user-id": "u1" };
const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown, a: { handle: typeof app.handle } = app) =>
  a.handle(new Request(`http://localhost/api/v1${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
const create = async (h: Record<string, string>, body: unknown = {}) => (await (await call("POST", "/conversations", h, body)).json()) as any;

describe("auth and identity", () => {
  it("401 without api key", async () => {
    expect((await call("GET", "/conversations", U1)).status).toBe(401);
    expect((await call("POST", "/conversations", U1, {})).status).toBe(401);
  });
  it("400 without x-user-id", async () => {
    const { headers } = await createAppWithKey(db);
    for (const [m, p, b] of [["GET", "/conversations"], ["POST", "/conversations", {}], ["GET", `/conversations/${crypto.randomUUID()}`]] as const) {
      const res = await call(m, p, headers, b);
      expect(res.status).toBe(400);
    }
  });
});

describe("create", () => {
  it("creates scoped to app and user from the header", async () => {
    const { app: a, headers } = await createAppWithKey(db);
    const res = await call("POST", "/conversations", { ...headers, ...U1 }, { external_id: "e1", title: "Hi", metadata: { a: 1 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ app_id: a.id, user_id: "u1", external_id: "e1", title: "Hi", status: "active", metadata: { a: 1 }, session_id: null });
  });
  it("rejects a body user_id/session_id and invalid fields", async () => {
    const { headers } = await createAppWithKey(db);
    const h = { ...headers, ...U1 };
    expect((await call("POST", "/conversations", h, { user_id: "evil" })).status).toBe(422);
    expect((await call("POST", "/conversations", h, { session_id: "x" })).status).toBe(422);
    expect((await call("POST", "/conversations", h, { title: 5 })).status).toBe(422);
  });
});

describe("list", () => {
  it("paginates newest first with cursor", async () => {
    const { headers } = await createAppWithKey(db);
    const h = { ...headers, ...U1 };
    for (let i = 0; i < 5; i++) await create(h, { title: `c${i}` });
    const p1 = (await (await call("GET", "/conversations?limit=2", h)).json()) as any;
    expect(p1.data.map((c: any) => c.title)).toEqual(["c4", "c3"]);
    const p2 = (await (await call("GET", `/conversations?limit=2&cursor=${p1.next_cursor}`, h)).json()) as any;
    expect(p2.data.map((c: any) => c.title)).toEqual(["c2", "c1"]);
    const p3 = (await (await call("GET", `/conversations?limit=2&cursor=${p2.next_cursor}`, h)).json()) as any;
    expect(p3.data.map((c: any) => c.title)).toEqual(["c0"]);
    expect(p3.next_cursor).toBeNull();
  });
  it("validates limit and cursor", async () => {
    const { headers } = await createAppWithKey(db);
    const h = { ...headers, ...U1 };
    expect((await call("GET", "/conversations?limit=101", h)).status).toBe(422);
    expect((await call("GET", "/conversations?limit=0", h)).status).toBe(422);
    expect((await call("GET", "/conversations?cursor=garbage", h)).status).toBe(400);
  });
  it("lists only the caller's own conversations (app AND user)", async () => {
    const a = await createAppWithKey(db, "a");
    const b = await createAppWithKey(db, "b");
    await create({ ...a.headers, ...U1 }, { title: "mine" });
    await create({ ...a.headers, "x-user-id": "u2" }, { title: "other user" });
    await create({ ...b.headers, ...U1 }, { title: "other app" });
    const mine = (await (await call("GET", "/conversations", { ...a.headers, ...U1 })).json()) as any;
    expect(mine.data.map((c: any) => c.title)).toEqual(["mine"]);
  });
});

describe("get / patch / delete", () => {
  it("gets, renames and deletes own conversation", async () => {
    const { headers } = await createAppWithKey(db);
    const h = { ...headers, ...U1 };
    const c = await create(h, { title: "old" });
    expect(((await (await call("GET", `/conversations/${c.id}`, h)).json()) as any).title).toBe("old");
    const patched = await call("PATCH", `/conversations/${c.id}`, h, { title: "new" });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as any).title).toBe("new");
    expect((await call("PATCH", `/conversations/${c.id}`, h, { title: "" })).status).toBe(422);
    expect((await call("PATCH", `/conversations/${c.id}`, h, { title: "x", user_id: "u9" })).status).toBe(422);
    expect((await call("DELETE", `/conversations/${c.id}`, h)).status).toBe(200);
    expect((await call("GET", `/conversations/${c.id}`, h)).status).toBe(404);
  });
  it("404 for another user's or another app's conversation on every route, and leaves it intact", async () => {
    const a = await createAppWithKey(db, "a");
    const b = await createAppWithKey(db, "b");
    const c = await create({ ...a.headers, ...U1 }, { title: "private" });
    const intruders = [{ ...a.headers, "x-user-id": "u2" }, { ...b.headers, ...U1 }];
    for (const h of intruders) {
      expect((await call("GET", `/conversations/${c.id}`, h)).status).toBe(404);
      expect((await call("PATCH", `/conversations/${c.id}`, h, { title: "pwn" })).status).toBe(404);
      expect((await call("DELETE", `/conversations/${c.id}`, h)).status).toBe(404);
    }
    const [row] = await db.select().from(conversations).where(eq(conversations.id, c.id));
    expect(row?.title).toBe("private");
  });
  it("404 for unknown id, 422 for non-uuid id", async () => {
    const { headers } = await createAppWithKey(db);
    const h = { ...headers, ...U1 };
    expect((await call("GET", `/conversations/${crypto.randomUUID()}`, h)).status).toBe(404);
    expect((await call("GET", "/conversations/not-a-uuid", h)).status).toBe(422);
  });
  it("calls onDelete with the conversation before deleting; a failing callback keeps the row (502)", async () => {
    const { headers } = await createAppWithKey(db);
    const h = { ...headers, ...U1 };
    const c = await create(h);
    await db.update(conversations).set({ sessionId: "wrun_1" }).where(eq(conversations.id, c.id));
    const seen: any[] = [];
    const ok = new Elysia({ prefix: "/api/v1" }).use(conversationRoutes(db, { onDelete: async (x) => { seen.push(x); } }));
    expect((await call("DELETE", `/conversations/${c.id}`, h, undefined, ok)).status).toBe(200);
    expect(seen).toEqual([{ id: c.id, appId: expect.any(String), userId: "u1", sessionId: "wrun_1" }]);

    const c2 = await create(h);
    const bad = new Elysia({ prefix: "/api/v1" }).use(conversationRoutes(db, { onDelete: async () => { throw new Error("boom"); } }));
    expect((await call("DELETE", `/conversations/${c2.id}`, h, undefined, bad)).status).toBe(502);
    expect((await call("GET", `/conversations/${c2.id}`, h)).status).toBe(200);
  });
});
