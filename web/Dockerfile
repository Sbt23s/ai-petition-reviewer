# syntax=docker/dockerfile:1.7
# =============================================================================
# Application 3 — citizen-petition-ai — FRONTEND (React + Vite -> nginx)
#
# BUILD FROM THE REPOSITORY ROOT, for the same reason as the backend: the only
# package-lock.json lives there and npm workspaces resolve from the root.
#
#     docker build -f web/Dockerfile -t citizen-petition-ai-web .
#
# The SPA calls the API on the RELATIVE path /api (pocApi.ts), so this image
# serves static files only and contains no proxy. The host nginx splits:
#     /      -> 127.0.0.1:8200  (this container)
#     /api/  -> 127.0.0.1:8201  (the api container)
#
# vite.config.ts sets no build.outDir and no base, so Vite's defaults apply:
# output to web/dist, asset base "/".
# =============================================================================

ARG NODE_IMAGE=node:22-bookworm-slim
ARG NGINX_IMAGE=nginx:1.27-alpine


# ---------------------------------------------------------------------------
# builder
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS builder

WORKDIR /app

# Manifests + the single root lockfile first, so the install layer is cached
# independently of the sources.
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json

# Scoped to the web workspace: the frontend build has no use for better-sqlite3
# or canvas, and skipping them avoids compiling native modules for a bundle
# that never loads them.
RUN npm ci --workspace=web --include-workspace-root \
    || npm ci

COPY web/tsconfig.json ./web/tsconfig.json
COPY web/vite.config.ts ./web/vite.config.ts
COPY web/index.html ./web/index.html
COPY web/src ./web/src
COPY web/public ./web/public

# web/tsconfig.tsbuildinfo is tracked in the repository and records TypeScript
# 5.9.3 while package.json pins ^5.7.2. A stale, matching buildinfo lets
# `tsc -b` skip type-checking entirely. The .dockerignore already keeps it out
# of the context; this is the second line of defence for a build that overrides
# the ignore file.
RUN rm -f web/tsconfig.tsbuildinfo

# tsc -b (type-check only; tsconfig sets noEmit) && vite build -> web/dist
RUN npm run build --workspace=web

RUN test -f web/dist/index.html


# ---------------------------------------------------------------------------
# runtime
# ---------------------------------------------------------------------------
FROM ${NGINX_IMAGE} AS runtime

COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/web/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]
