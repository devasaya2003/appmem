import { Elysia } from "elysia";
import { resolveKey } from "@appmem/shared";
import type { Db } from "../db/client";

/** Resolves `appId` from `Authorization: Bearer <key>`; 401 otherwise. Never trust client-supplied app ids. */
export const apiKeyAuth = (db: Db) =>
  new Elysia({ name: "apiKeyAuth" })
    .derive({ as: "scoped" }, async ({ headers, status }) => {
      const key = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      const app = key ? await resolveKey(db.$client, key) : null;
      return app ?? status(401, { error: "Invalid API key" });
    })
    .onBeforeHandle({ as: "scoped" }, ({ appId, status }) => {
      if (!appId) return status(401, { error: "Invalid API key" });
    });
