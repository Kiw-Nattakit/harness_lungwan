# ── Harness_LungWan — web console. Contains NO AI, NO pi, NO model keys ──

# Stage 1: build the frontend
FROM node:24-bookworm-slim AS web-build
WORKDIR /build
COPY web/package.json web/package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY web/ ./
RUN npm run build

# Stage 2: runtime
FROM node:24-bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -u 1001 -m -s /usr/sbin/nologin harness \
    # AI provider config lives here (named volume). The directory must exist and
    # be owned by 1001 BEFORE the volume is mounted: Docker initialises an empty
    # named volume from the image path, including its ownership. Without this the
    # volume is root-owned, every write fails, and config silently becomes
    # in-memory (lost on restart).
    && mkdir -p /data \
    && chown 1001:1001 /data \
    && chmod 700 /data

WORKDIR /app

COPY server/package.json server/package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund

COPY server/src ./src
# Guard extension installed into target containers (git approvals). Plain JS, not
# part of the TypeScript build.
COPY server/assets ./assets
COPY server/tsconfig.json ./tsconfig.json
COPY --from=web-build /build/dist ./public

ENV NODE_ENV=production \
    PORT=2001 \
    # The proxy, never the unix socket (SECURITY G5).
    DOCKER_HOST=tcp://docker-proxy:2375

USER 1001:1001

EXPOSE 2001

# tini reaps the `docker exec` child streams so a dropped socket does not leak
# processes (the exec stream is a child of this process).
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--experimental-strip-types", "src/index.ts"]
