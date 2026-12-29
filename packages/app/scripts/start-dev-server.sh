#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DB_PATH="${ATOLL_DEV_DB_PATH:-/tmp/opencode/atoll-dev.db}"

export APP_ENV=development
export APP_URL=http://127.0.0.1:8080
export SERVER_BIND=127.0.0.1:8080
export DB_PATH="$DB_PATH"
export ALTCHA_ENABLED=false
export STORAGE_BACKEND=fs
export STORAGE_FS_PATH=/tmp/opencode/atoll-dev-attachments
export ATTACHMENT_BUCKET_SIZES=65536,524288,4194304,16777216,33554432,67108864,134217728
export ATTACHMENT_TOLERANCE_BYTES=256
export MAX_FILE_SIZE_BYTES=157286400
export CALLING_ENABLED=true
export TURN_URL="${TURN_URL:-turn:127.0.0.1:3478}"
export TURN_SHARED_SECRET="${TURN_SHARED_SECRET:-dev-secret}"
export TURN_TTL_SECONDS=3600
export MODEL_HOSTING_ENABLED=false
export MODEL_STORAGE_PATH=/tmp/opencode/atoll-dev-models
export STT_MODELS_PATH=/tmp/opencode/atoll-dev-models/stt
export TTS_MODELS_PATH=/tmp/opencode/atoll-dev-models/tts
export KEY_TRANSPARENCY_LOG_PATH=/tmp/opencode/atoll-dev-kt
export SESSION_TYPES_CONFIG_PATH=/tmp/opencode/atoll-dev-session-types.toml
export BACKUP_ENABLED=false
export CLEANUP_ENABLED=false
export PUSH_ENABLED=false
export PUSH_DELIVERY_ENABLED=false
export LINK_PREVIEW_PROXY_ENABLED=true
export LINK_PREVIEW_PROXY_KEY_PATH=/tmp/opencode/atoll-dev-link-preview.key

# TURN relay (opt-in): start/reuse a host-network coturn fixture whose shared
# secret matches TURN_URL / TURN_SHARED_SECRET so dev callers receive usable
# relay credentials. Leave off by default for environments without Docker.
if [ "${ATOLL_DEV_TURN:-0}" = "1" ]; then
  ATOLL_TURN_SHARED_SECRET="$TURN_SHARED_SECRET" bash "$ROOT/packages/app/scripts/start-dev-turn.sh"
fi

# Realtime relay (opt-in): ATOLL_DEV_REALTIME=1 starts/reuses the same fixed
# Sockudo fixture as the E2E suite and points the dev server at it. Leave it
# off by default so local startup stays lightweight and offline-usable.
if [ "${ATOLL_DEV_REALTIME:-0}" = "1" ]; then
  bash "$ROOT/packages/app/scripts/start-e2e-sockudo.sh"
  export WEBSOCKET_URL=http://127.0.0.1:6001
  export PUSHER_APP_ID=chat
  export PUSHER_APP_KEY=e2e-key
  export PUSHER_APP_SECRET=e2e-secret
fi

printf 'session_type = []\n' > "$SESSION_TYPES_CONFIG_PATH"
mkdir -p "$STORAGE_FS_PATH" "$STT_MODELS_PATH" "$TTS_MODELS_PATH" "$(dirname "$KEY_TRANSPARENCY_LOG_PATH")"

cd "$ROOT/server"
exec cargo run --bin server
