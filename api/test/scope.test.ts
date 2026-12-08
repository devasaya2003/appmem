import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { buildApp } from "../src/app";
import type { GraphitiClient } from "../src/graphiti";
import { createAppWithKey, resetDb, testDb } from "./helpers";

// The x-user-id requirement belongs to /conversations only; it must not leak to sibling routes.
const ADMIN = "admin-secret-for-tests";
const graphiti: GraphitiClient = {
  async ingest() { return { episode_id: "ep", nodes: 0, edges: 0, facts: [] }; },
  async search() { return { results: [] }; },
};
let db: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => { db = await testDb(); app = buildApp({ db, adminSecret: ADMIN, graphiti }); });
beforeEach(() => resetDb(db));

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  app.handle(new Request(`http://localhost/api/v1${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));

describe("x-user-id scoping", () => {
  it("is required on /conversations but not on /memories, /memories/search or /apps", async () => {
    const { headers } = await createAppWithKey(db);
    expect((await post("/conversations", {}, headers)).status).toBe(400);
    expect((await post("/memories", { content: "x" }, headers)).status).toBe(200);
    expect((await post("/memories/search", { query: "x" }, headers)).status).toBe(200);
    expect((await post("/apps", { name: "n", slug: "n" }, { authorization: `Bearer ${ADMIN}` })).status).toBe(200);
  });
});
