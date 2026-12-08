import type postgres from "postgres";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new Error("Conversation not found");

type Row = { id: string; session_id: string | null; title: string | null; app_id: string; user_id: string | null };

/**
 * Links an eve session to a conversation of (appId, userId).
 * With `conversationId`: points that conversation at the (replacement) session; it must belong to the caller.
 * Without: creates a conversation for the session, or returns the existing one. Idempotent per session id.
 */
export async function linkConversation(
  sql: postgres.Sql,
  a: { appId: string; userId: string; sessionId: string; title?: string; conversationId?: string },
): Promise<{ id: string }> {
  if (a.conversationId) {
    if (!UUID.test(a.conversationId)) throw notFound();
    const [row] = await sql<Row[]>`update conversations set session_id = ${a.sessionId}, updated_at = now()
      where id = ${a.conversationId} and app_id = ${a.appId} and user_id = ${a.userId} returning *`;
    if (!row) throw notFound();
    return { id: row.id };
  }
  const [created] = await sql<Row[]>`insert into conversations (app_id, user_id, session_id, title)
    values (${a.appId}, ${a.userId}, ${a.sessionId}, ${a.title ?? null}) on conflict (session_id) do nothing returning *`;
  if (created) return { id: created.id };
  const [existing] = await sql<Row[]>`select * from conversations where session_id = ${a.sessionId}`;
  if (!existing || existing.app_id !== a.appId || existing.user_id !== a.userId) throw new Error("Session belongs to another conversation");
  return { id: existing.id };
}

export async function getConversationForUser(
  sql: postgres.Sql,
  a: { appId: string; userId: string; conversationId: string },
): Promise<{ id: string; sessionId: string | null; title: string | null } | null> {
  if (!UUID.test(a.conversationId)) return null;
  const [row] = await sql<Row[]>`select * from conversations where id = ${a.conversationId} and app_id = ${a.appId} and user_id = ${a.userId}`;
  return row ? { id: row.id, sessionId: row.session_id, title: row.title } : null;
}
