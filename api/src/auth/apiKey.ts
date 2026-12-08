import { Elysia } from "elysia";
import { timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { appApiKeys } from "../db/schema";
import { hashKey, parsePrefix } from "./keys";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Resolves `appId` from `Authorization: Bearer <key>`; 401 otherwise. Never trust client-supplied app ids. */
export const apiKeyAuth = (db: Db) =>
  new Elysia({ name: "apiKeyAuth" })
    .derive({ as: "scoped" }, async ({ headers, status }) => {
      const key = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      const prefix = key && parsePrefix(key);
      if (!key || !prefix) return status(401, { error: "Invalid API key" });
      const rows = await db.select().from(appApiKeys).where(eq(appApiKeys.keyPrefix, prefix));
      const row = rows.find((r) => same(r.hash, hashKey(key)));
      if (!row) return status(401, { error: "Invalid API key" });
      // Throttled to one write per minute, using the row we already fetched.
      if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
        void db.update(appApiKeys).set({ lastUsedAt: new Date() }).where(and(eq(appApiKeys.id, row.id))).catch(() => {});
      }
      return { appId: row.appId };
    })
    .onBeforeHandle({ as: "scoped" }, ({ appId, status }) => {
      if (!appId) return status(401, { error: "Invalid API key" });
    });
