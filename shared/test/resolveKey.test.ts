import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type postgres from "postgres";
import { resolveKey } from "../src";
import { createApp, testSql } from "./helpers";

let sql: postgres.Sql;
beforeAll(async () => { sql = await testSql(); });
afterAll(() => sql.end());

describe("resolveKey", () => {
  it("resolves the app for a valid key (raw or with Bearer prefix)", async () => {
    const { appId, key } = await createApp(sql, "a");
    expect(await resolveKey(sql, key)).toEqual({ appId });
    expect(await resolveKey(sql, `Bearer ${key}`)).toEqual({ appId });
  });
  it("returns null for missing, malformed, unknown and tampered keys", async () => {
    const { key } = await createApp(sql, "b");
    for (const k of ["", "nope", "Bearer ", `${key.slice(0, -1)}x`]) expect(await resolveKey(sql, k)).toBeNull();
  });
  it("sets last_used_at once and does not rewrite it within a minute", async () => {
    const { key, appId } = await createApp(sql, "c");
    const last = async () => (await sql`select last_used_at from app_api_keys where app_id = ${appId}`)[0]!.last_used_at as Date | null;
    expect(await last()).toBeNull();
    await resolveKey(sql, key);
    await Bun.sleep(50); // fire-and-forget update
    const first = await last();
    expect(first).toBeInstanceOf(Date);
    await resolveKey(sql, key);
    await Bun.sleep(50);
    expect((await last())!.getTime()).toBe(first!.getTime());
  });
});

describe("resolveKey with a string-timestamp client (as drizzle configures postgres-js)", () => {
  it("does not throw when last_used_at comes back as a string", async () => {
    const { key } = await createApp(sql, "str");
    const postgres = (await import("postgres")).default;
    const strSql = postgres(`postgres://appmem:appmem@localhost:5432/${process.env.TEST_DB ?? "appmem_test_shared"}`, { types: { date: { to: 1184, from: [1082, 1083, 1114, 1184], serialize: (x: unknown) => String(x), parse: (x: string) => x } } });
    await resolveKey(strSql, key);
    await Bun.sleep(50);
    expect(await resolveKey(strSql, key)).not.toBeNull(); // 2nd call reads the stored timestamp
    await strSql.end();
  });
});
