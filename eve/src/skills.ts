import type { AgentSkill } from "@appmem/shared";
import { defineSkill } from "eve/skills";

/** A tenant's skills as eve skill definitions keyed by name, or null when it has none. */
export function skillsFor(rows: AgentSkill[]) {
  if (!rows.length) return null;
  return Object.fromEntries(rows.map((r) => [r.name, defineSkill({ description: r.description, content: r.content, deferred: r.deferred })]));
}
