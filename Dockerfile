FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 BUILD_STANDALONE=true
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN npm run build


# The durable consumer runs on the same persistent host/volume as the app.
# Keep this a separate target: the standalone web image has no TS worker loader.
FROM dependencies AS worker
ENV NODE_ENV=production AGENTOS_DATA_DIR=/data
COPY --chown=node:node src ./src
COPY --chown=node:node scripts/workflow-worker.ts scripts/check-worker-health.ts ./scripts/
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node tsconfig.json ./
RUN mkdir -p /data && chown node:node /data
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["node", "--import", "tsx", "scripts/check-worker-health.ts"]
CMD ["node", "--conditions=react-server", "--import", "tsx", "scripts/workflow-worker.ts"]

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    AGENTOS_DATA_DIR=/data
RUN mkdir -p /data && chown node:node /app /data
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
