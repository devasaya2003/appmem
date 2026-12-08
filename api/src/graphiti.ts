import { config } from "./config";

export type ProviderConfig = { name: "gemini" | "openrouter"; api_key: string; llm_model: string; small_llm_model: string; embedding_model: string };
export type IngestResult = { episode_id: string; nodes: number; edges: number; facts: string[] };
export type Fact = {
  uuid: string;
  name: string;
  fact: string;
  episodes: string[];
  valid_at: string | null;
  invalid_at: string | null;
  created_at: string | null;
  expired_at: string | null;
};

export interface GraphitiClient {
  ingest(req: { group_id: string; content: string; provider: ProviderConfig }): Promise<IngestResult>;
  search(req: { group_id: string; query: string; provider: ProviderConfig; limit?: number }): Promise<{ results: Fact[] }>;
}

/** Upstream failure carrying the HTTP status the Graphiti service answered with. */
export class GraphitiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// 125s: just above the wrapper's own 120s operation timeout, so its 504 reaches us first.
export const httpGraphiti = (baseUrl = config.graphitiUrl): GraphitiClient => {
  const call = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(125_000),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new GraphitiError(res.status, String(data.detail ?? data.error ?? "Graphiti request failed"));
    return data as T;
  };
  return { ingest: (r) => call("/ingest", r), search: (r) => call("/search", r) };
};
