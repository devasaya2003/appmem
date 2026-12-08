import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { buildApp } from "../src/app";
import { createAppWithKey, resetDb, testDb } from "./helpers";

let db: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => { db = await testDb(); app = buildApp({ db }); });
beforeEach(() => resetDb(db));

const req = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
  app.handle(new Request(`http://localhost/api/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));

describe("conversations", () => {
  it("401 without key", async () => {
    expect((await req("/conversations")).status).toBe(401);
    expect((await req("/conversations", {}, {})).status).toBe(401);
  });

  it("creates a conversation scoped to the authed app", async () => {
    const { app: a, headers } = await createAppWithKey(db);
    const res = await req("/conversations", headers, { external_id: "e1", user_id: "u1", title: "Hi", metadata: { a: 1 } });
    expect(res.status).toBe(200);
    const c = await res.json();
    expect(c).toMatchObject({ app_id: a.id, external_id: "e1", user_id: "u1", title: "Hi", status: "active", metadata: { a: 1 } });
    expect(c.id).toBeString();
  });

  it("creates with empty body and rejects invalid fields", async () => {
    const { headers } = await createAppWithKey(db);
    expect((await req("/conversations", headers, {})).status).toBe(200);
    expect((await req("/conversations", headers, { title: 5 })).status).toBe(422);
    expect((await req("/conversations", headers, { metadata: "x" })).status).toBe(422);
  });

  it("paginates newest first with cursor", async () => {
    const { headers } = await createAppWithKey(db);
    for (let i = 0; i < 5; i++) await req("/conversations", headers, { title: `c${i}` });
    const p1 = await (await req("/conversations?limit=2", headers)).json();
    expect(p1.data.map((c: any) => c.title)).toEqual(["c4", "c3"]);
    const p2 = await (await req(`/conversations?limit=2&cursor=${p1.next_cursor}`, headers)).json();
    expect(p2.data.map((c: any) => c.title)).toEqual(["c2", "c1"]);
    const p3 = await (await req(`/conversations?limit=2&cursor=${p2.next_cursor}`, headers)).json();
    expect(p3.data.map((c: any) => c.title)).toEqual(["c0"]);
    expect(p3.next_cursor).toBeNull();
  });

  it("validates limit and cursor", async () => {
    const { headers } = await createAppWithKey(db);
    expect((await req("/conversations?limit=101", headers)).status).toBe(422);
    expect((await req("/conversations?limit=0", headers)).status).toBe(422);
    expect((await req("/conversations?cursor=garbage", headers)).status).toBe(400);
  });

  it("isolates conversations between apps", async () => {
    const a = await createAppWithKey(db, "a");
    const b = await createAppWithKey(db, "b");
    await req("/conversations", a.headers, { title: "secret" });
    const list = await (await req("/conversations", b.headers)).json();
    expect(list.data).toEqual([]);
  });
});
