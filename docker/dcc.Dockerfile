# DCC, the social media governance platform: its API and its web part in one image. They run together in one container
# (scripts/container/dcc-run.mjs) because the API listens on 127.0.0.1 only, on purpose: nothing but its own web part can reach it.
# Build context: the dcc-saas repository root (compose.yml sets it).
#
# The web part's base path and its way to the API are fixed when Next.js builds, not when it starts, so they are build arguments here
# and the same constants everywhere else (platform.json: dcc.basePath, the API's own port).

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY portal/contracts/package.json portal/contracts/
COPY portal/engine-client/package.json portal/engine-client/
COPY portal/backend/package.json portal/backend/
COPY portal/frontend/package.json portal/frontend/
RUN npm ci
COPY tsconfig.base.json ./
COPY portal/ portal/
# The seed and the maintenance tools load the destructive-script guard from scripts/db at run time (portal/backend/src/platform/database/seed.ts).
COPY scripts/db/guard-lib.cjs scripts/db/guard-lib.cjs
ARG DCC_WEB_BASE_PATH=/dcc
ARG DCC_API_INTERNAL_URL=http://127.0.0.1:7716
ENV DCC_WEB_BASE_PATH=$DCC_WEB_BASE_PATH \
    DCC_API_INTERNAL_URL=$DCC_API_INTERNAL_URL \
    NEXT_TELEMETRY_DISABLED=1
RUN npm run build:packages \
 && npm run build -w @dcc/backend \
 && npm run build -w @dcc/frontend \
 && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app /app
# Uploaded pictures and videos, and the audit checkpoints, live on a volume.
RUN mkdir -p /data/media /data/audit-checkpoints && chown -R node:node /data
USER node
WORKDIR /app/portal/backend
EXPOSE 7717
CMD ["node", "dist/main.js"]
