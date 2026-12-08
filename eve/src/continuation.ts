import { HttpError } from "eve/channels/auth";

type Msg = { role: "user" | "assistant"; text: string };
type Deps = {
  getConversationForUser(a: { appId: string; userId: string; conversationId: string }): Promise<{ sessionId: string | null; title: string | null } | null>;
  readTranscript(sessionId: string): Promise<Msg[]>;
};

/** Continuing a conversation in a new session (e.g. after a stranded one): authorize, then seed from the old session's text. */
export function createContinuation({ getConversationForUser, readTranscript }: Deps, now = Date.now) {
  // Creates carry no id into `session.started`, so pass it through a short per-principal FIFO.
  // shortcut: two simultaneous creates by the same user could swap ids; upgrade if that happens in practice.
  const queue = new Map<string, { id: string | null; exp: number }[]>();
  const enqueue = (principalId: string, id: string | null) => {
    const q = queue.get(principalId) ?? [];
    q.push({ id, exp: now() + 60_000 });
    queue.set(principalId, q);
  };
  return {
    /** Authorizes an optional conversation, queues its id for `session.started`, and returns history/title to seed. */
    async prepare(caller: { appId: string; userId: string; principalId: string }, conversationId: string | null) {
      if (!conversationId) {
        enqueue(caller.principalId, null);
        return {};
      }
      const conv = await getConversationForUser({ appId: caller.appId, userId: caller.userId, conversationId });
      if (!conv) throw new HttpError(404, { code: "conversation_not_found", message: "Conversation not found." });
      let history: Msg[] | undefined;
      if (conv.sessionId) {
        const msgs = (await readTranscript(conv.sessionId).catch(() => [])).filter((m) => m.text.trim());
        if (msgs.length) history = msgs;
      }
      enqueue(caller.principalId, conversationId); // only after authorization, so a rejected request leaves no stale entry
      return { ...(history ? { history } : {}), ...(conv.title ? { title: conv.title } : {}) };
    },
    takeExpected(principalId: string): string | undefined {
      const q = queue.get(principalId);
      while (q?.length) {
        const e = q.shift()!;
        if (e.exp > now()) return e.id ?? undefined;
      }
      queue.delete(principalId);
      return undefined;
    },
  };
}
