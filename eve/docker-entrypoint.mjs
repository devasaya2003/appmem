// Creates the workflow database if missing, applies the world's schema, then starts eve.
import { spawnSync, spawn } from "node:child_process";
import postgres from "postgres";

const workflowUrl = new URL(process.env.WORKFLOW_POSTGRES_URL ?? "");
const dbName = decodeURIComponent(workflowUrl.pathname.slice(1));
if (!/^[a-z0-9_]+$/i.test(dbName)) throw new Error("WORKFLOW_POSTGRES_URL database name must be alphanumeric/underscore");

const admin = new URL(workflowUrl);
admin.pathname = "/postgres";
const sql = postgres(admin.toString(), { max: 1 });
const exists = await sql`select 1 from pg_database where datname = ${dbName}`;
if (exists.length === 0) await sql.unsafe(`create database ${dbName}`);
await sql.end();

// Run again after every @workflow/world-postgres upgrade (it is part of every start, so upgrades are covered).
const boot = spawnSync("node_modules/.bin/bootstrap", { stdio: "inherit" });
if (boot.status !== 0) process.exit(boot.status ?? 1);

const port = process.env.PORT ?? "3000";
const server = spawn("npx", ["eve", "start", "--host", "0.0.0.0", "--port", port], { stdio: "inherit" });
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.kill(sig));
server.on("exit", (code) => process.exit(code ?? 0));
