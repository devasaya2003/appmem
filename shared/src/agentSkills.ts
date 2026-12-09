import type postgres from "postgres";

export type AgentSkill = { name: string; description: string; content: string; deferred: boolean };

/** The tenant's skills, ordered by name. */
export async function getAgentSkills(sql: postgres.Sql, appId: string): Promise<AgentSkill[]> {
  const rows = await sql`select name, description, content, deferred from agent_skills where app_id = ${appId} order by name`;
  return rows.map((r) => ({ name: r.name, description: r.description, content: r.content, deferred: r.deferred }));
}
