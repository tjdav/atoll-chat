# syntax=docker/dockerfile:1
#
# Atoll Chat image: server binary + built SPA.
#
#   docker build -t atoll-chat .
#   docker run -p 8080:8080 -v atoll-data:/data --env-file .env atoll-chat
#
# Works standalone (bundled local Sockudo or external) and on the PaaS
# (external Sockudo, S3 attachments) with the same image and env config.

# --- client ---------------------------------------------------------------
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node

FROM rust:1.99-bookworm@sha256:e6f2cff35d0f309acf8433b4f05878ed77092602c5065cc81801177da0bb3a9c AS client
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
 && ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && corepack enable \
 && rustup target add wasm32-unknown-unknown
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages ./packages
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
RUN pnpm --filter @atoll/app build

# --- server ---------------------------------------------------------------
FROM rust:1.99-bookworm@sha256:e6f2cff35d0f309acf8433b4f05878ed77092602c5065cc81801177da0bb3a9c AS server
RUN apt-get update \
 && apt-get install -y --no-install-recommends pkg-config libssl-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src/server
COPY server/Cargo.toml server/Cargo.lock ./
COPY server/crates ./crates
COPY server/vendor ./vendor
# Pre-build dependencies against a dummy target so source changes reuse
# the cached dependency layer.
RUN mkdir -p src && printf 'fn main() {}\n' > src/main.rs \
 && cargo build --release --locked \
 && rm -rf src target/release/deps/server-* target/release/server
COPY server ./
RUN cargo build --release --locked

# --- runtime --------------------------------------------------------------
FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libssl3 curl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 1000 --home-dir /data --shell /usr/sbin/nologin atoll \
 && mkdir -p /data/models/stt /data/models/tts /data/attachments /data/backups \
 && chown -R atoll:atoll /data

COPY --from=server /src/server/target/release/server /usr/local/bin/atoll-server
COPY --from=client /src/packages/app/dist /app/client

ENV SERVER_BIND=0.0.0.0:8080 \
    CLIENT_STATIC_DIR=/app/client \
    DB_PATH=/data/app.db \
    STORAGE_FS_PATH=/data/attachments \
    BACKUP_PATH=/data/backups

USER atoll
EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD sh -c 'port="${SERVER_BIND##*:}"; curl -fsS "http://127.0.0.1:${port:-8080}/health" || exit 1'

ENTRYPOINT ["/usr/local/bin/atoll-server"]
