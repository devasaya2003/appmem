import * as shared from "@appmem/shared";
import postgres from "postgres";

// One small lazy pool for the appmem DB (api keys, agent configs, conversation index).
const KEY = Symbol.for("appmem.eve.sql");
const sql = () => ((globalThis as any)[KEY] ??= postgres(process.env.DATABASE_URL ?? "", { max: 4 })) as postgres.Sql;

export const resolveKey = (bearer: string) => shared.resolveKey(sql(), bearer);
export const getAgentConfig = (appId: string) => shared.getAgentConfig(sql(), appId);
export const getAgentSkills = (appId: string) => shared.getAgentSkills(sql(), appId);
export const linkConversation = (a: Parameters<typeof shared.linkConversation>[1]) => shared.linkConversation(sql(), a);
export const getConversationForUser = (a: Parameters<typeof shared.getConversationForUser>[1]) => shared.getConversationForUser(sql(), a);
