# Build stage: also used by `docker compose run migrate` (it has the dev
# dependencies, the TypeScript sources and knexfile.ts).
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# Encoding worker: needs FFmpeg and opens no port.
# Build it with `--target worker` (docker-compose does) or use Dockerfile.worker.
FROM node:22-alpine AS worker
RUN apk add --no-cache ffmpeg
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# scratch space for downloads and encodes; a volume mounted here inherits this owner
RUN mkdir -p /app/runtime && chown node:node /app/runtime
USER node
CMD ["node", "dist/worker/encode.js"]

# API: must stay the LAST stage, because hosts that build without a target
# (Render, plain `docker build`) use the last stage, and the API is the only
# image that listens on a port.
FROM node:22-alpine AS api
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-5000}/health" >/dev/null || exit 1
CMD ["node", "dist/server.js"]
