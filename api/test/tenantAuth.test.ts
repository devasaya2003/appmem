import { describe, expect, it } from "bun:test";
import { buildApp } from "../src/app";
import { generateKey } from "../src/auth/keys";

// No Postgres needed: a fake sql client returns the one stored key row, and none of these requests reach a handler.
const ADMIN = "admin-secret-for-tests";
const APP_A = "11111111-1111-4111-8111-111111111111";
const { key, hash } = generateKey();
const sql: any = async (strings: TemplateStringsArray) => (strings[0]!.includes("select") ? [{ id: "k1", app_id: APP_A, hash, last_used_at: new Date() }] : []);
const app = buildApp({ db: { $client: sql } as any, adminSecret: ADMIN });
const call = (method: string, path: string, auth?: string, body?: unknown) =>
  app.handle(
    new Request(`http://localhost/api/v1${path}`, {
      method,
      headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const keyRoutes: [string, string][] = [
  ["GET", "/app"],
  ["GET", "/agent-config"],
  ["PUT", "/agent-config"],
  ["DELETE", "/agent-config"],
  ["GET", "/skills"],
  ["PUT", "/skills/s"],
  ["GET", "/skills/s"],
  ["DELETE", "/skills/s"],
  ["GET", "/keys"],
  ["POST", "/keys"],
  ["DELETE", `/keys/${crypto.randomUUID()}`],
];

describe("key-scoped routes (/app, /agent-config, /skills, /keys)", () => {
  it("401 with no token, a wrong token, a tampered key, or the admin secret", async () => {
    for (const [method, path] of keyRoutes) {
      for (const auth of [undefined, "wrong", `${key.slice(0, -1)}x`, ADMIN]) {
        expect((await call(method, path, auth)).status, `${method} ${path} with ${auth ?? "no token"}`).toBe(401);
      }
    }
  });
});

describe("admin routes (/apps/:id/...)", () => {
  it("reject an app API key and need the admin secret", async () => {
    // Valid bodies: Elysia validates the body before the admin check runs.
    const adminRoutes: [string, string, unknown?][] = [
      ["POST", "/apps", { name: "n", slug: "n" }],
      ["POST", `/apps/${APP_A}/keys`, { name: "k" }],
      ["PUT", `/apps/${APP_A}/skills/s`, { description: "d", content: "c" }],
      ["GET", `/apps/${APP_A}/skills`],
      ["PUT", `/apps/${APP_A}/agent-config`, {}],
      ["GET", `/apps/${APP_A}/agent-config`],
    ];
    for (const [method, path, body] of adminRoutes) expect((await call(method, path, key, body)).status, `${method} ${path}`).toBe(401);
  });
});

describe("OpenAPI", () => {
  it("lists every key-scoped route under the Tenant API tag", async () => {
    const spec = (await (await call("GET", "/openapi.json")).json()) as { paths: Record<string, Record<string, { tags?: string[] }>> };
    for (const [method, path] of keyRoutes) {
      const templated = path.replace(/\/[0-9a-f-]{36}$/, "/{keyId}").replace("/skills/s", "/skills/{name}");
      const op = spec.paths[`/api/v1${templated}`]?.[method.toLowerCase()];
      expect(op?.tags, `${method} ${path}`).toContain("Tenant API");
    }
  });
});
