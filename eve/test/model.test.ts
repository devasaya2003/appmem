import { describe, expect, it } from "bun:test";
import { resolveModel } from "../src/model";

describe("resolveModel", () => {
  it("google provider: gemini model, thoughts on", () => {
    const m = resolveModel({ EVE_PROVIDER: "google", GEMINI_API_KEY: "k" }, null);
    expect(m.modelContextWindowTokens).toBe(200_000);
    expect(m.reasoning).toBe("low");
    expect((m.modelOptions as any).providerOptions.google.thinkingConfig.includeThoughts).toBe(true);
    expect((m.model as any).modelId).toBe("gemini-3.5-flash");
  });
  it("openrouter default: reasoning goes through model settings, not top-level", () => {
    const m = resolveModel({ OPENROUTER_API_KEY: "k" }, null);
    expect((m.model as any).modelId).toBe("google/gemini-3.5-flash");
    expect((m.model as any).settings.reasoning).toEqual({ effort: "low" });
    expect(m.reasoning).toBeUndefined();
  });
  it("tenant override replaces the model id, OPENROUTER_MODEL is the default", () => {
    expect((resolveModel({ OPENROUTER_API_KEY: "k", OPENROUTER_MODEL: "x/y" }, null).model as any).modelId).toBe("x/y");
    expect((resolveModel({ OPENROUTER_API_KEY: "k" }, "a/b").model as any).modelId).toBe("a/b");
    expect((resolveModel({ EVE_PROVIDER: "google", GEMINI_API_KEY: "k" }, "gemini-x").model as any).modelId).toBe("gemini-x");
  });
});
