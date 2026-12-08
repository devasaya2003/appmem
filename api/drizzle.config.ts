import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: process.env.MIGRATIONS_OUT ?? "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://appmem:appmem@localhost:5432/appmem" },
});
