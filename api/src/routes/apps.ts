import { Elysia, t } from "elysia";
import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Deps } from "../app";
import { generateKey } from "../auth/keys";
import { appApiKeys, apps } from "../db/schema";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const err = t.Object({ error: t.String() });
const detail = (summary: string) => ({ summary, tags: ["Apps"], security: [{ bearerAuth: [] }], description: "Requires the admin secret as Bearer token." });

export const appsRoutes = ({ db, adminSecret }: Pick<Deps, "db" | "adminSecret">) =>
  new Elysia({ name: "apps" })
    .onBeforeHandle(({ headers, status }) => {
      const token = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      if (!adminSecret || !token || !same(token, adminSecret)) return status(401, { error: "Unauthorized" });
    })
    .post(
      "/apps",
      async ({ body, status }) => {
        const [created] = await db.insert(apps).values(body).onConflictDoNothing({ target: apps.slug }).returning();
        return created ?? status(409, { error: "Slug already exists" });
      },
      {
        body: t.Object({ name: t.String({ minLength: 1 }), slug: t.String({ pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", description: "lowercase-kebab-case" }) }),
        response: {
          200: t.Object({ id: t.String(), name: t.String(), slug: t.String(), createdAt: t.Date(), updatedAt: t.Date() }),
          401: err,
          409: err,
        },
        detail: detail("Create an application"),
      },
    )
    .post(
      "/apps/:id/keys",
      async ({ params, body, status }) => {
        const [app] = await db.select({ id: apps.id }).from(apps).where(eq(apps.id, params.id));
        if (!app) return status(404, { error: "App not found" });
        const { key, prefix, hash } = generateKey();
        const [row] = await db.insert(appApiKeys).values({ appId: app.id, name: body.name, keyPrefix: prefix, hash }).returning({ id: appApiKeys.id, name: appApiKeys.name });
        return { ...row, api_key: key, message: "Save this API key now. It will only be shown once and cannot be retrieved later." };
      },
      {
        params: t.Object({ id: t.String({ format: "uuid" }) }),
        body: t.Object({ name: t.String({ minLength: 1 }) }),
        response: { 200: t.Object({ id: t.String(), name: t.String(), api_key: t.String(), message: t.String() }), 401: err, 404: err },
        detail: detail("Generate an API key (shown once)"),
      },
    );
