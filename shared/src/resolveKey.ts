import { timingSafeEqual } from "node:crypto";
import type postgres from "postgres";
import { hashKey, parsePrefix } from "./keys";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Resolves the owning app for an API key (raw, or with a leading "Bearer "). Null when invalid. */
export async function resolveKey(sql: postgres.Sql, bearer: string): Promise<{ appId: string } | null> {
  const key = bearer.replace(/^Bearer\s+/, "");
  const prefix = parsePrefix(key);
  if (!prefix) return null;
  const rows = await sql<{ id: string; app_id: string; hash: string; last_used_at: Date | string | null }[]>`
    select id, app_id, hash, last_used_at from app_api_keys where key_prefix = ${prefix}`;
  const hash = hashKey(key);
  const row = rows.find((r) => same(r.hash, hash));
  if (!row) return null;
  // Throttled to one write per minute, using the row we already fetched.
  // new Date(): drizzle's postgres client returns timestamps as strings, a plain one as Dates.
  if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 60_000) {
    void sql`update app_api_keys set last_used_at = now() where id = ${row.id}`.then(
      () => {},
      () => {},
    );
  }
  return { appId: row.app_id };
}
