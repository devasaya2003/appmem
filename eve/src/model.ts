import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";

type Env = Record<string, string | undefined>;

/** Server-held provider config. Callers never send LLM keys; a tenant may only override the model id. */
export function resolveModel(env: Env, override: string | null) {
  if (env.EVE_PROVIDER === "google") {
    return {
      model: createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY })(override ?? "gemini-3.5-flash"),
      reasoning: "low" as const,
      modelContextWindowTokens: 200_000,
      modelOptions: { providerOptions: { google: { thinkingConfig: { includeThoughts: true } } } },
    };
  }
  return {
    // @openrouter/ai-sdk-provider ignores AI SDK's top-level `reasoning`; it reads it from model settings.
    model: createOpenRouter({ apiKey: env.OPENROUTER_API_KEY }).chat(override ?? env.OPENROUTER_MODEL ?? "google/gemini-3.5-flash", { reasoning: { effort: "low" } }),
    modelContextWindowTokens: 200_000,
  };
}
