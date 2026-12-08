import { transcriptOf } from "eve/client";
import { sessions } from "eve/server";

/** Text of a session's recorded conversation (bounded read; works on stranded sessions). Input tokens only, no summarizing. */
export async function readTranscript(sessionId: string, maxMessages = 40) {
  const events = [];
  for await (const e of sessions.attach(sessionId).stream({ startIndex: -2000, follow: false, signal: AbortSignal.timeout(5_000) })) events.push(e);
  return [...transcriptOf(events, { maxMessages }).messages];
}
