import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { config } from "../config";

export const makeDb = (url = config.databaseUrl) => drizzle(postgres(url), { schema });
export type Db = ReturnType<typeof makeDb>;
