import type { MemoryScopeContext, MemoryToolsContext } from "eve/memory";
import { defineTool } from "eve/tools";
import type { GraphitiClient } from "./graphiti";
import { userGroupId } from "./groupId";

/** Memory is per tenant + user, from verified route auth only (never model input). */
export function userScope(ctx: Pick<MemoryScopeContext, "session">): [string, string] | null {
  const a = ctx.session.auth.current;
  const { tenantId, userId } = a?.attributes ?? {};
  if (a?.principalType !== "user" || typeof tenantId !== "string" || typeof userId !== "string") return null;
  return [tenantId, userId];
}

/** Tools bound to the slot's scope: the Graphiti group comes from `memory.scope.value`, not tool args. */
export function createMemoryTools(graphiti: GraphitiClient, ctx: Pick<MemoryToolsContext, "memory">) {
  const [tenantId, userId] = ctx.memory.scope.value as string[];
  const group_id = userGroupId(tenantId!, userId!);
  return {
    remember: defineTool({
      description:
        "Save a durable fact or preference about the signed-in user so later chats can use it, such as their role or preferred report format. Write one short self-contained sentence. Never save records read from tools, numbers from the API, or secrets.",
      inputSchema: {
        type: "object",
        properties: { fact: { type: "string", minLength: 1, maxLength: 500 } },
        required: ["fact"],
        additionalProperties: false,
      },
      async execute({ fact }: { fact: string }, tctx: { abortSignal: AbortSignal }) {
        await graphiti.ingest({ group_id, content: String(fact) }, tctx.abortSignal);
        return { saved: true };
      },
    }),
    recall_memory: defineTool({
      description: "Search what the signed-in user told you in earlier chats, such as preferences. Only returns facts about this user.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", minLength: 1 } },
        required: ["query"],
        additionalProperties: false,
      },
      async execute({ query }: { query: string }, tctx: { abortSignal: AbortSignal }) {
        const { results } = await graphiti.search({ group_id, query: String(query), limit: 8 }, tctx.abortSignal);
        return { facts: results.map((r) => r.fact) };
      },
    }),
  };
}
