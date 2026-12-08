import { describe, expect, it } from "bun:test";
import { userGroupId } from "../src/groupId";
import { createMemoryTools, userScope } from "../src/memory";

const APP = "11111111-2222-3333-4444-555555555555";
const auth = (attributes: Record<string, unknown>) => ({ session: { id: "s1", auth: { current: { principalType: "user", attributes } } } }) as never;

describe("userScope", () => {
  it("scopes to [tenantId, userId] from verified auth", () => {
    expect(userScope(auth({ tenantId: APP, userId: "u1" }))).toEqual([APP, "u1"]);
  });
  it("turns memory off without tenant/user attributes", () => {
    expect(userScope(auth({}))).toBeNull();
    expect(userScope(auth({ tenantId: APP }))).toBeNull();
    expect(userScope({ session: { id: "s", auth: { current: null } } } as never)).toBeNull();
  });
});

describe("memory tools", () => {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const graphiti = {
    ingest: async (b: Record<string, unknown>) => { calls.push({ path: "ingest", body: b }); return {}; },
    search: async (b: Record<string, unknown>) => { calls.push({ path: "search", body: b }); return { results: [{ fact: "likes concise reports" }] }; },
  };
  const ctx = (tenant: string, user: string) => ({ memory: { scope: { value: [tenant, user] } }, abortSignal: new AbortController().signal }) as never;

  it("uses the group id derived from the scope, never from tool input", async () => {
    calls.length = 0;
    const tools = createMemoryTools(graphiti as never, ctx(APP, "u1"));
    await tools.remember.execute({ fact: "prefers concise reports", group_id: "app_evil" } as never, { abortSignal: new AbortController().signal } as never);
    const out = await tools.recall_memory.execute({ query: "prefs" } as never, { abortSignal: new AbortController().signal } as never);
    expect(calls.map((c) => c.body.group_id)).toEqual([userGroupId(APP, "u1"), userGroupId(APP, "u1")]);
    expect(out).toEqual({ facts: ["likes concise reports"] });
  });
  it("two users get different groups", async () => {
    calls.length = 0;
    await createMemoryTools(graphiti as never, ctx(APP, "u1")).remember.execute({ fact: "x" } as never, { abortSignal: new AbortController().signal } as never);
    await createMemoryTools(graphiti as never, ctx(APP, "u2")).remember.execute({ fact: "x" } as never, { abortSignal: new AbortController().signal } as never);
    expect(calls[0]!.body.group_id).not.toBe(calls[1]!.body.group_id);
  });
});
