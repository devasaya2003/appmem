// In-memory only on purpose: the user's token is never written to the workflow DB or logs.
// shortcut: single eve process; a restart drops tokens and MCP calls fail closed until the next message.
export type TokenStore = {
  set(principalId: string, token: string): void;
  get(principalId: string): string | undefined;
};

export function createTokenStore({ ttlMs = 15 * 60_000, max = 10_000, now = Date.now } = {}): TokenStore {
  const m = new Map<string, { token: string; exp: number }>();
  return {
    set(id, token) {
      m.delete(id); // re-insert so Map order = recency
      m.set(id, { token, exp: now() + ttlMs });
      if (m.size > max) m.delete(m.keys().next().value!);
    },
    get(id) {
      const e = m.get(id);
      if (!e) return undefined;
      if (e.exp <= now()) return void m.delete(id);
      return e.token;
    },
  };
}

// The channel and the workflow steps may be bundled separately; share one store per process.
const KEY = Symbol.for("appmem.eve.tokenStore");
export const tokenStore: TokenStore = ((globalThis as any)[KEY] ??= createTokenStore());
