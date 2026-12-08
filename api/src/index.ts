import { migrate } from "drizzle-orm/postgres-js/migrator";
import { buildApp } from "./app";
import { config } from "./config";
import { makeDb } from "./db/client";

const db = makeDb();
await migrate(db, { migrationsFolder: "./drizzle" });
buildApp({ db }).listen({ port: config.port, hostname: "0.0.0.0" });
console.log("appmem api listening");
