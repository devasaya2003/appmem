export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://appmem:appmem@localhost:5432/appmem",
  adminSecret: process.env.ADMIN_SECRET ?? "",
  graphitiUrl: process.env.GRAPHITI_URL ?? "http://graphiti:8000",
};
