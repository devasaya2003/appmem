import { describe, expect, it } from "bun:test";
import { createContinuation } from "../src/continuation";

type Conv = { id: string; sessionId: string | null; title: string | null };
const conv: Conv = { id: "c1", sessionId: "old-session", title: "Q3 review" };
const make = (found: Conv | null, msgs = [{ role: "user" as const, text: "hi" }, { role: "assistant" as const, text: "hello" }]) => {
  const asked: unknown[] = [];
  const c = createContinuation({
    getConversationForUser: async (a) => { asked.push(a); return found; },
    readTranscript: async () => msgs,
  });
  return { c, asked };
};
const caller = { appId: "app1", userId: "u1", principalId: "app1:u1" };

describe("continuation", () => {
  it("denies a conversation the user does not own (no history read)", async () => {
    const { c, asked } = make(null);
    await expect(c.prepare(caller, "c1")).rejects.toThrow(/not found/i);
    expect(asked).toEqual([{ appId: "app1", userId: "u1", conversationId: "c1" }]);
  });
  it("seeds history and title from the old session", async () => {
    const { c } = make(conv);
    expect(await c.prepare(caller, "c1")).toEqual({
      history: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }],
      title: "Q3 review",
    });
  });
  it("no history for a conversation without a session yet", async () => {
    const { c } = make({ ...conv, sessionId: null });
    expect(await c.prepare(caller, "c1")).toEqual({ title: "Q3 review" });
  });
  it("drops empty messages and survives an unreadable old session", async () => {
    const { c } = make(conv, [{ role: "user", text: "" }, { role: "assistant", text: "ok" }]);
    expect((await c.prepare(caller, "c1")).history).toEqual([{ role: "assistant", text: "ok" }]);
    const bad = createContinuation({ getConversationForUser: async () => conv, readTranscript: async () => { throw new Error("gone"); } });
    expect(await bad.prepare(caller, "c1")).toEqual({ title: "Q3 review" });
  });
  it("hands the conversation id to the next session.started of the same principal, in order", async () => {
    const { c } = make(conv);
    await c.prepare(caller, "c1");
    await c.prepare(caller, null);
    await c.prepare({ ...caller, userId: "u2", principalId: "app1:u2" }, "c1");
    expect(c.takeExpected("app1:u1")).toBe("c1");
    expect(c.takeExpected("app1:u1")).toBeUndefined(); // null entry => create without a conversation id
    expect(c.takeExpected("app1:u2")).toBe("c1");
    expect(c.takeExpected("app1:u3")).toBeUndefined();
  });
  it("a rejected request leaves nothing queued for the next real session", async () => {
    let found: Conv | null = null;
    const c = createContinuation({ getConversationForUser: async () => found, readTranscript: async () => [] });
    await expect(c.prepare(caller, "bad")).rejects.toThrow();
    found = conv;
    await c.prepare(caller, "c1");
    expect(c.takeExpected("app1:u1")).toBe("c1");
  });
});
