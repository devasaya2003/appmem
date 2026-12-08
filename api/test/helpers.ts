import { migrate } from "drizzle-orm/postgres-js/migrator";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { makeDb } from "../src/db/client";
import * as schema from "../src/db/schema";
import { generateKey } from "../src/auth/keys";
import { apps, appApiKeys } from "../src/db/schema";

// Each parallel worker sets TEST_DB (e.g. appmem_test_conv) so test runs never collide.
const base = "postgres://appmem:appmem@localhost:5432";
export const testDb = async () => {
  const name = process.env.TEST_DB ?? "appmem_test";
  const admin = makeDb(`${base}/appmem`);
  const exists = await admin.execute(sql`select 1 from pg_database where datname = ${name}`);
  if (exists.length === 0) await admin.execute(sql.raw(`create database ${name}`));
  const db = makeDb(`${base}/${name}`);
  // Fresh migrations from the current schema files into a temp dir (real migration is generated once, separately).
  const out = mkdtempSync(join(tmpdir(), "appmem-mig-"));
  const gen = Bun.spawnSync(["bunx", "drizzle-kit", "generate", "--config", "drizzle.config.ts"], { env: { ...process.env, MIGRATIONS_OUT: out }, cwd: join(import.meta.dir, "..") });
  if (gen.exitCode !== 0) throw new Error(`drizzle-kit generate failed: ${gen.stderr}`);
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`create schema public`);
  await migrate(db, { migrationsFolder: out });
  return db;
};

/** Wipes all rows between tests. */
export const resetDb = async (db: Awaited<ReturnType<typeof testDb>>) => {
  const names = Object.values(schema).map((t: any) => t?.[Symbol.for("drizzle:Name")]).filter(Boolean);
  await db.execute(sql.raw(`truncate ${names.map((n) => `"${n}"`).join(",")} restart identity cascade`));
};

/** Creates an app plus a valid API key straight in the DB; returns the plaintext key for Authorization headers. */
export const createAppWithKey = async (db: Awaited<ReturnType<typeof testDb>>, slug = "test-app") => {
  const [app] = await db.insert(apps).values({ name: slug, slug }).returning();
  const { key, prefix, hash } = generateKey();
  await db.insert(appApiKeys).values({ appId: app.id, name: "test", keyPrefix: prefix, hash });
  return { app, key, headers: { authorization: `Bearer ${key}` } };
};
