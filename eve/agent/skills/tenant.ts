import { defineDynamic } from "eve/skills";
import { getAgentSkills } from "../../src/runtime";
import { skillsFor } from "../../src/skills";

// Per turn, so a saved or edited skill applies from the user's next message without restarting anything.
export default defineDynamic(async (ctx) => {
  const tenantId = ctx.session.auth.current?.attributes.tenantId;
  if (typeof tenantId !== "string") return null;
  const rows = await ctx.memo(["skills", tenantId, ctx.turn?.id ?? null], () => getAgentSkills(tenantId));
  return skillsFor(rows);
});
