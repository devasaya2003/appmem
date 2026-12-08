import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { buildApp } from "../src/app";
import { conversations, messages } from "../src/db/schema";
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

const setup = async (slug = "a") => {
  const k = await createAppWithKey(db, slug);
  const [conv] = await db.insert(conversations).values({ appId: k.app.id }).returning();
  return { ...k, conv: conv!, url: `/conversations/${conv!.id}/messages` };
};
const msg = (text: string) => ({ role: "user", content: { text } });

describe("messages", () => {
  it("401 without key", async () => {
    const { url } = await setup();
    expect((await req(url)).status).toBe(401);
    expect((await req(url, {}, msg("x"))).status).toBe(401);
  });

  it("creates messages with server-assigned increasing sequence", async () => {
    const { headers, url, conv } = await setup();
    const m1 = await (await req(url, headers, { ...msg("one"), metadata: { k: 1 } })).json();
    const m2 = await (await req(url, headers, msg("two"))).json();
    expect(m1).toMatchObject({ conversation_id: conv.id, role: "user", content: { text: "one" }, sequence: 1, metadata: { k: 1 } });
    expect(m2.sequence).toBe(2);
  });

  it("rejects a client-supplied sequence (server owns ordering)", async () => {
    const { headers, url } = await setup();
    expect((await req(url, headers, { ...msg("x"), sequence: 99 })).status).toBe(422);
    expect((await db.select().from(messages)).length).toBe(0);
  });

  it("validates role and content", async () => {
    const { headers, url } = await setup();
    expect((await req(url, headers, { role: "robot", content: {} })).status).toBe(422);
    expect((await req(url, headers, { role: "user", content: "hi" })).status).toBe(422);
    expect((await req(url, headers, { role: "user" })).status).toBe(422);
    for (const role of ["user", "assistant", "system", "tool"]) expect((await req(url, headers, { role, content: {} })).status).toBe(200);
  });

  it("20 concurrent inserts yield gapless unique sequences", async () => {
    const { headers, url } = await setup();
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => req(url, headers, msg(`m${i}`))));
    expect(res.every((r) => r.status === 200)).toBe(true);
    const list = await (await req(`${url}?limit=100`, headers)).json();
    expect(list.data.map((m: any) => m.sequence)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("DB rejects duplicate (conversation_id, sequence)", async () => {
    const { conv } = await setup();
    const row = { conversationId: conv.id, role: "user", content: {}, sequence: 1 };
    await db.insert(messages).values(row);
    await expect((async () => { await db.insert(messages).values(row); })()).rejects.toThrow();
  });

  it("lists in sequence order with cursor pagination", async () => {
    const { headers, url } = await setup();
    for (let i = 1; i <= 5; i++) await req(url, headers, msg(`m${i}`));
    const p1 = await (await req(`${url}?limit=2`, headers)).json();
    expect(p1.data.map((m: any) => m.sequence)).toEqual([1, 2]);
    expect(p1.next_cursor).toBe(2);
    const p2 = await (await req(`${url}?limit=2&cursor=${p1.next_cursor}`, headers)).json();
    expect(p2.data.map((m: any) => m.sequence)).toEqual([3, 4]);
    const p3 = await (await req(`${url}?limit=2&cursor=${p2.next_cursor}`, headers)).json();
    expect(p3.data.map((m: any) => m.sequence)).toEqual([5]);
    expect(p3.next_cursor).toBeNull();
  });

  it("validates limit, cursor and conversation id", async () => {
    const { headers, url } = await setup();
    expect((await req(`${url}?limit=101`, headers)).status).toBe(422);
    expect((await req(`${url}?cursor=abc`, headers)).status).toBe(422);
    expect((await req("/conversations/not-a-uuid/messages", headers)).status).toBe(422);
  });

  it("404 for unknown conversation and for another app's conversation", async () => {
    const a = await setup("a");
    const b = await createAppWithKey(db, "b");
    expect((await req(a.url, b.headers)).status).toBe(404);
    expect((await req(a.url, b.headers, msg("x"))).status).toBe(404);
    expect((await req("/conversations/00000000-0000-4000-8000-000000000000/messages", a.headers)).status).toBe(404);
    expect((await db.select().from(messages)).length).toBe(0);
  });
});
