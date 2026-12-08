import { describe, expect, it } from "bun:test";
import { buildApp } from "../src/app";

const app = buildApp();

describe("docs", () => {
  it("serves OpenAPI JSON with bearer auth scheme", async () => {
    const res = await app.handle(new Request("http://localhost/api/v1/openapi.json"));
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.openapi).toBeDefined();
    expect(spec.components.securitySchemes.bearerAuth.scheme).toBe("bearer");
    expect(spec.paths["/api/v1/health"]).toBeDefined();
  });

  it("serves interactive docs as HTML", async () => {
    const res = await app.handle(new Request("http://localhost/api/v1/docs"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });

  it("health returns ok", async () => {
    const res = await app.handle(new Request("http://localhost/api/v1/health"));
    expect(await res.json()).toEqual({ status: "ok" });
  });
});
