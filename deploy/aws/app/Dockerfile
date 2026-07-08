# Build the emdash site into a standalone Node server. Multi-stage: the build
# stage has the native toolchain (for any node-gyp fallback); the runtime image
# is slim and carries only dist + node_modules.
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
# Native build deps in case a prebuilt binary is unavailable for the platform.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml* ./
RUN pnpm install --no-frozen-lockfile

COPY . .
RUN pnpm build

# ---- runtime ----
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4321

COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./

EXPOSE 4321
CMD ["node", "./dist/server/entry.mjs"]
