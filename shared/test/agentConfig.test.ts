import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type postgres from "postgres";
import { encryptSecret, getAgentConfig } from "../src";
import { createApp, testSql } from "./helpers";

process.env.APPMEM_ENCRYPTION_KEY = "00".repeat(31) + "01";
let sql: postgres.Sql;
beforeAll(async () => { sql = await testSql(); });
afterAll(() => sql.end());

describe("getAgentConfig", () => {
  it("returns null when the app has no config", async () => {
    const { appId } = await createApp(sql, "none");
    expect(await getAgentConfig(sql, appId)).toBeNull();
  });
  it("returns the config with the static secret decrypted", async () => {
    const { appId } = await createApp(sql, "cfg");
    await sql`insert into agent_configs (app_id, instructions, mcp_url, mcp_auth_mode, mcp_static_secret_enc, allowed_tools, model_override)
      values (${appId}, 'Be brief', 'https://mcp.example.com', 'static', ${encryptSecret("tok")}, ${["a", "b"]}, 'm1')`;
    expect(await getAgentConfig(sql, appId)).toEqual({
      instructions: "Be brief", mcpUrl: "https://mcp.example.com", mcpAuthMode: "static", mcpStaticSecret: "tok", allowedTools: ["a", "b"], modelOverride: "m1",
    });
  });
  it("applies defaults and returns a null secret in forward mode", async () => {
    const { appId } = await createApp(sql, "def");
    await sql`insert into agent_configs (app_id) values (${appId})`;
    expect(await getAgentConfig(sql, appId)).toEqual({
      instructions: "", mcpUrl: null, mcpAuthMode: "forward_user_token", mcpStaticSecret: null, allowedTools: [], modelOverride: null,
    });
  });
  it("does not leak another app's config", async () => {
    const a = await createApp(sql, "iso-a");
    const b = await createApp(sql, "iso-b");
    await sql`insert into agent_configs (app_id, instructions) values (${a.appId}, 'A only')`;
    expect(await getAgentConfig(sql, b.appId)).toBeNull();
  });
});
