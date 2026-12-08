import { Elysia } from "elysia";
import { timingSafeEqual } from "node:crypto";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Requires `Authorization: Bearer <ADMIN_SECRET>`. Rejects everything when no admin secret is configured. */
export const adminAuth = (adminSecret: string) =>
  new Elysia({ name: "adminAuth" }).onBeforeHandle({ as: "scoped" }, ({ headers, status }) => {
    const token = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (!adminSecret || !token || !same(token, adminSecret)) return status(401, { error: "Unauthorized" });
  });
