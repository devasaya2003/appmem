import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type postgres from "postgres";
import { getAgentSkills } from "../src";
import { createApp, testSql } from "./helpers";

let sql: postgres.Sql;
beforeAll(async () => { sql = await testSql(); });
afterAll(() => sql.end());

describe("getAgentSkills", () => {
  it("returns an empty list when the app has none", async () => {
    const { appId } = await createApp(sql, "no-skills");
    expect(await getAgentSkills(sql, appId)).toEqual([]);
  });
  it("returns only that app's skills, ordered by name", async () => {
    const a = await createApp(sql, "a");
    const b = await createApp(sql, "b");
    await sql`insert into agent_skills (app_id, name, description, content, deferred) values
      (${a.appId}, 'zeta', 'Z skill', 'do z', false), (${a.appId}, 'alpha', 'A skill', 'do a', true), (${b.appId}, 'other', 'O', 'o', false)`;
    expect(await getAgentSkills(sql, a.appId)).toEqual([
      { name: "alpha", description: "A skill", content: "do a", deferred: true },
      { name: "zeta", description: "Z skill", content: "do z", deferred: false },
    ]);
  });
});
