# syntax=docker/dockerfile:1.7
# Vigilia backend (NestJS). Multi-stage: build with devDependencies, ship only
# compiled output + production dependencies. Native deps: bcrypt (prebuilt
# binaries cover linux arm64/x64 glibc; build tools are not needed).

ARG NODE_IMAGE=node:22-bookworm-slim

# ---------- deps: production-only node_modules ----------
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --no-audit --no-fund

# ---------- build ----------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

# ---------- runtime ----------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
# Operational scripts (seed-admin.js, backfill-memberships.js, retention-run.js).
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node docker-entrypoint.sh ./docker-entrypoint.sh

# Firmware directory for ESP32 OTA binaries (mounted as a volume in compose).
RUN mkdir -p /data/firmware && chown -R node:node /data \
    && chmod +x /app/docker-entrypoint.sh

USER node
EXPOSE 3000

# GET /api/v1/health answers 200 only when the server is serving and the
# database replies to a trivial query (503 while the database is down or the
# process is shutting down). deploy/docker-compose.prod.yml repeats this probe.
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
