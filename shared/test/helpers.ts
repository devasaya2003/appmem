import postgres from "postgres";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { generateKey } from "../src";

// Applies the real migrations from api/drizzle so shared code is tested against the production schema.
const base = "postgres://appmem:appmem@localhost:5432";
const dir = join(import.meta.dir, "../../api/drizzle");

export const testSql = async () => {
  const name = process.env.TEST_DB ?? "appmem_test_shared";
  const admin = postgres(`${base}/appmem`, { max: 1 });
  if ((await admin`select 1 from pg_database where datname = ${name}`).length === 0) await admin.unsafe(`create database ${name}`);
  await admin.end();
  const sql = postgres(`${base}/${name}`, { onnotice: () => {} });
  await sql.unsafe("drop schema if exists public cascade; create schema public");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const stmt of readFileSync(join(dir, f), "utf8").split("--> statement-breakpoint")) if (stmt.trim()) await sql.unsafe(stmt);
  }
  return sql;
};

export const createApp = async (sql: postgres.Sql, slug = "app") => {
  const [app] = await sql`insert into apps (name, slug) values (${slug}, ${slug}) returning id`;
  const { key, prefix, hash } = generateKey();
  await sql`insert into app_api_keys (app_id, name, key_prefix, hash) values (${app!.id}, 'k', ${prefix}, ${hash})`;
  return { appId: app!.id as string, key };
};
