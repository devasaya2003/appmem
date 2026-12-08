export type GraphitiClient = {
  ingest(body: { group_id: string; content: string }, signal?: AbortSignal): Promise<unknown>;
  search(body: { group_id: string; query: string; limit?: number }, signal?: AbortSignal): Promise<{ results: { fact: string }[] }>;
};

/** Thin client for the internal Graphiti service (provider keys live in that service, not here). */
export const graphitiClient = (baseUrl = process.env.GRAPHITI_URL ?? "http://graphiti:8000"): GraphitiClient => {
  const post = async (path: string, body: object, signal?: AbortSignal) => {
    const res = await fetch(`${baseUrl}${path}`, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`Memory service returned ${res.status}`); // status only: never echo bodies
    return res.json();
  };
  return {
    ingest: (b, s) => post("/ingest", b, s),
    search: (b, s) => post("/search", b, s) as never,
  };
};
