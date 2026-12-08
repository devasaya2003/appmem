# Build context is the repo root (api depends on the shared workspace package): docker compose sets it.
FROM oven/bun:1
WORKDIR /app
COPY package.json bun.lock ./
COPY shared/package.json shared/
COPY api/package.json api/
COPY eve/package.json eve/
RUN bun install --frozen-lockfile --production --filter appmem-api
COPY shared/src shared/src
COPY api/tsconfig.json api/drizzle.config.ts api/
COPY api/src api/src
COPY api/drizzle api/drizzle
WORKDIR /app/api
CMD ["bun", "src/index.ts"]
