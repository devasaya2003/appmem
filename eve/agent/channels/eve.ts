import { eveChannel } from "eve/channels/eve";
import { createAuth } from "../../src/auth";
import { createContinuation } from "../../src/continuation";
import { getConversationForUser, linkConversation, resolveKey } from "../../src/runtime";
import { tokenStore } from "../../src/tokenStore";
import { readTranscript } from "../../src/transcript";

// Process-wide so the channel's hooks share one queue even if bundled in separate chunks.
const KEY = Symbol.for("appmem.eve.continuation");
const continuation = ((globalThis as any)[KEY] ??= createContinuation({ getConversationForUser, readTranscript })) as ReturnType<typeof createContinuation>;

export default eveChannel({
  // Only app API keys: no localDev(), no Vercel OIDC. Session routes are members-only by default (creator principal),
  // so another tenant's or user's principal can never open this session.
  auth: [createAuth({ resolveKey: (bearer) => resolveKey(bearer), tokenStore })],

  async onMessage(ctx) {
    const caller = ctx.eve.caller;
    if (!caller || ctx.eve.sessionId) return { auth: caller }; // follow-ups continue the existing session
    const { tenantId: appId, userId } = caller.attributes as { tenantId: string; userId: string };
    const conversationId = ctx.eve.request.headers.get("x-conversation-id")?.trim() || null;
    // With x-conversation-id this continues a conversation in a new session (e.g. after `409 session_stranded`):
    // authorize, then seed history. Without it, a new conversation row is created at session.started.
    return { auth: caller, ...(await continuation.prepare({ appId, userId, principalId: caller.principalId }, conversationId)) };
  },

  events: {
    // Link the new eve session to the appmem conversation index (creates a row, or attaches to x-conversation-id).
    async "session.started"(_event, ctx) {
      if (ctx.session.parent) return;
      const a = ctx.session.auth.current;
      const { tenantId: appId, userId } = (a?.attributes ?? {}) as { tenantId?: string; userId?: string };
      if (!a || !appId || !userId) return;
      await linkConversation({ appId, userId, sessionId: ctx.session.id, conversationId: continuation.takeExpected(a.principalId) });
    },
  },
});
