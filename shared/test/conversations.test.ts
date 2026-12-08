import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type postgres from "postgres";
import { getConversationForUser, linkConversation } from "../src";
import { createApp, testSql } from "./helpers";

let sql: postgres.Sql;
beforeAll(async () => { sql = await testSql(); });
afterAll(() => sql.end());

describe("linkConversation", () => {
  it("creates a conversation for a new session, idempotently", async () => {
    const { appId } = await createApp(sql, "l1");
    const first = await linkConversation(sql, { appId, userId: "u1", sessionId: "wrun_1", title: "Hello" });
    const again = await linkConversation(sql, { appId, userId: "u1", sessionId: "wrun_1" });
    expect(again.id).toBe(first.id);
    const found = await getConversationForUser(sql, { appId, userId: "u1", conversationId: first.id });
    expect(found).toEqual({ id: first.id, sessionId: "wrun_1", title: "Hello" });
  });
  it("points an existing conversation at a replacement session", async () => {
    const { appId } = await createApp(sql, "l2");
    const { id } = await linkConversation(sql, { appId, userId: "u1", sessionId: "wrun_old", title: "Chat" });
    const res = await linkConversation(sql, { appId, userId: "u1", sessionId: "wrun_new", conversationId: id });
    expect(res.id).toBe(id);
    expect((await getConversationForUser(sql, { appId, userId: "u1", conversationId: id }))!.sessionId).toBe("wrun_new");
  });
  it("refuses another user's or app's conversation and leaves it untouched", async () => {
    const a = await createApp(sql, "l3a");
    const b = await createApp(sql, "l3b");
    const { id } = await linkConversation(sql, { appId: a.appId, userId: "u1", sessionId: "wrun_a" });
    await expect(linkConversation(sql, { appId: a.appId, userId: "u2", sessionId: "wrun_x", conversationId: id })).rejects.toThrow(/not found/i);
    await expect(linkConversation(sql, { appId: b.appId, userId: "u1", sessionId: "wrun_y", conversationId: id })).rejects.toThrow(/not found/i);
    expect((await getConversationForUser(sql, { appId: a.appId, userId: "u1", conversationId: id }))!.sessionId).toBe("wrun_a");
  });
  it("refuses to adopt a session that belongs to someone else", async () => {
    const { appId } = await createApp(sql, "l4");
    await linkConversation(sql, { appId, userId: "u1", sessionId: "wrun_shared" });
    await expect(linkConversation(sql, { appId, userId: "u2", sessionId: "wrun_shared" })).rejects.toThrow();
  });
  it("is safe under concurrent creation for the same session", async () => {
    const { appId } = await createApp(sql, "l5");
    const ids = await Promise.all(Array.from({ length: 8 }, () => linkConversation(sql, { appId, userId: "u1", sessionId: "wrun_race" })));
    expect(new Set(ids.map((r) => r.id)).size).toBe(1);
  });
});

describe("getConversationForUser", () => {
  it("returns null for unknown, malformed, and other users' or apps' ids", async () => {
    const a = await createApp(sql, "g1a");
    const b = await createApp(sql, "g1b");
    const { id } = await linkConversation(sql, { appId: a.appId, userId: "u1", sessionId: "wrun_g" });
    expect(await getConversationForUser(sql, { appId: a.appId, userId: "u1", conversationId: crypto.randomUUID() })).toBeNull();
    expect(await getConversationForUser(sql, { appId: a.appId, userId: "u1", conversationId: "not-a-uuid" })).toBeNull();
    expect(await getConversationForUser(sql, { appId: a.appId, userId: "u2", conversationId: id })).toBeNull();
    expect(await getConversationForUser(sql, { appId: b.appId, userId: "u1", conversationId: id })).toBeNull();
  });
});
