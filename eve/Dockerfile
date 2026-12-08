# Build context is the repo root (eve depends on the shared workspace package): docker compose sets it.
FROM node:26-slim
RUN npm install -g bun@1
WORKDIR /app
COPY package.json bun.lock ./
COPY shared/package.json shared/
COPY api/package.json api/
COPY eve/package.json eve/
RUN bun install --frozen-lockfile --filter @appmem/eve
COPY shared/src shared/src
COPY eve/tsconfig.json eve/
COPY eve/agent eve/agent
COPY eve/src eve/src
COPY eve/docker-entrypoint.mjs eve/
WORKDIR /app/eve
RUN npx eve build
CMD ["node", "docker-entrypoint.mjs"]
