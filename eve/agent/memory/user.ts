import { defineMemory, defineMemoryProvider } from "eve/memory";
import { graphitiClient } from "../../src/graphiti";
import { createMemoryTools, userScope } from "../../src/memory";

const graphiti = graphitiClient();

// Tools appear to the model as `user__remember` and `user__recall_memory`.
export default defineMemory({
  description: "Durable facts and preferences about the signed-in user, kept across chats.",
  scope: userScope,
  provider: defineMemoryProvider({
    recall: { "turn.started": async () => null }, // on demand via recall_memory, no per-turn token cost
    tools: async (ctx) => createMemoryTools(graphiti, ctx),
  }),
});
