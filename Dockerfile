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
FROM node:24-bookworm-slim AS client
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages ./packages
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
RUN pnpm --filter @atoll/app build

# --- server ---------------------------------------------------------------
FROM rust:1.99-bookworm AS server
RUN apt-get update \
 && apt-get install -y --no-install-recommends pkg-config libssl-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src/server
COPY server/Cargo.toml server/Cargo.lock ./
# Pre-build dependencies against a dummy target so source changes reuse
# the cached dependency layer.
RUN mkdir -p src && printf 'fn main() {}\n' > src/main.rs \
 && cargo build --release --locked \
 && rm -rf src target/release/deps/server-* target/release/server
COPY server ./
RUN cargo build --release --locked

# --- runtime --------------------------------------------------------------
FROM debian:bookworm-slim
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
  CMD curl -fsS http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["/usr/local/bin/atoll-server"]
