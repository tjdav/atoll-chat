#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
ATOLL_E2E_DIR="${ATOLL_E2E_DIR:-${TMPDIR:-/tmp}/atoll-e2e}"
DB_PATH="${ATOLL_E2E_DB_PATH:-$ATOLL_E2E_DIR/atoll.db}"
STORAGE_FS_PATH="${ATOLL_E2E_STORAGE_FS_PATH:-$ATOLL_E2E_DIR/attachments}"
MODEL_STORAGE_PATH="${ATOLL_E2E_MODEL_STORAGE_PATH:-$ATOLL_E2E_DIR/models}"
STT_MODELS_PATH="${ATOLL_E2E_STT_MODELS_PATH:-$MODEL_STORAGE_PATH/stt}"
TTS_MODELS_PATH="${ATOLL_E2E_TTS_MODELS_PATH:-$MODEL_STORAGE_PATH/tts}"
KEY_TRANSPARENCY_LOG_PATH="${ATOLL_E2E_KEY_TRANSPARENCY_LOG_PATH:-$ATOLL_E2E_DIR/kt}"
SESSION_TYPES_CONFIG_PATH="${ATOLL_E2E_SESSION_TYPES_CONFIG_PATH:-$ATOLL_E2E_DIR/session-types.toml}"

mkdir -p "$ATOLL_E2E_DIR" "$STORAGE_FS_PATH" "$STT_MODELS_PATH" "$TTS_MODELS_PATH" "$KEY_TRANSPARENCY_LOG_PATH"
rm -f "$DB_PATH" "$DB_PATH-wal" "$DB_PATH-shm"

export APP_ENV=development
export APP_URL=http://127.0.0.1:8080
export SERVER_BIND=127.0.0.1:8080
export DB_PATH
export ALTCHA_ENABLED=false
# Every E2E test logs in from a fresh browser context, i.e. a new device:
# the default 20-device cap would fail the later tests in a full run.
export SERVER_MAX_DEVICES_PER_USER=500
export CLIENT_STATIC_DIR="$ROOT/packages/app/dist"
export STORAGE_BACKEND=fs
export STORAGE_FS_PATH
export ATTACHMENT_BUCKET_SIZES=65536,524288,2097152,4194304,16777216,33554432,67108864,134217728
export ATTACHMENT_TOLERANCE_BYTES=256
export MAX_FILE_SIZE_BYTES=157286400
export CALLING_ENABLED=true
export TURN_URL="${TURN_URL:-turn:127.0.0.1:3478}"
export TURN_SHARED_SECRET="${TURN_SHARED_SECRET:-e2e-secret}"
export TURN_TTL_SECONDS=3600
export MODEL_HOSTING_ENABLED=false
export MODEL_STORAGE_PATH
export STT_MODELS_PATH
export TTS_MODELS_PATH
export KEY_TRANSPARENCY_LOG_PATH
export SESSION_TYPES_CONFIG_PATH
export BACKUP_ENABLED=false
export CLEANUP_ENABLED=false
export PUSH_ENABLED=false
export PUSH_DELIVERY_ENABLED=false
export LINK_PREVIEW_PROXY_ENABLED="${LINK_PREVIEW_PROXY_ENABLED:-true}"
export LINK_PREVIEW_PROXY_KEY_PATH="${LINK_PREVIEW_PROXY_KEY_PATH:-$ATOLL_E2E_DIR/link-preview.key}"

# Bot platform (opt-in): ATOLL_E2E_BOTS=1 makes global-setup build/start the
# engine and runtime services and points the server at them (see tests/e2e/README.md).
if [ "${ATOLL_E2E_BOTS:-0}" = "1" ]; then
  export BOTS_ENABLED=true
  export CAPSULES_ENABLED=true
  export BOT_ENGINE_AVAILABLE=true
  export BOT_ENGINE_URL="${BOT_ENGINE_URL:-http://127.0.0.1:18090}"
  export BOT_ENGINE_PROFILE=test
  export BOT_ENGINE_SERVICE_TOKEN="${BOT_ENGINE_SERVICE_TOKEN:-e2e-engine-token}"
  export BOT_RUNTIME_ENROLLMENT_TOKEN="${BOT_RUNTIME_ENROLLMENT_TOKEN:-e2e-runtime-token}"
  export BOT_OPERATOR_QUEUE_ENABLED="${BOT_OPERATOR_QUEUE_ENABLED:-true}"
  export BOT_SERVER_SIGNING_KEY_PATH="${BOT_SERVER_SIGNING_KEY_PATH:-$ATOLL_E2E_DIR/bot-server-signing.key}"
  export BOT_MLS_CONTENT_ENABLED="${BOT_MLS_CONTENT_ENABLED:-true}"
  export BOT_MLS_DOMAIN="${BOT_MLS_DOMAIN:-127.0.0.1}"
fi

# Realtime relay (opt-in): with ATOLL_E2E_REALTIME=1 and a local Sockudo
# (scripts/start-e2e-sockudo.sh), point the server at it with the fixture's
# app credentials so realtime specs can run. Without it the app stays in its
# offline-usable mode.
if [ "${ATOLL_E2E_REALTIME:-0}" = "1" ] && curl -sf -o /dev/null http://127.0.0.1:6001/up 2>/dev/null; then
  export WEBSOCKET_URL=http://127.0.0.1:6001
  export PUSHER_APP_ID=chat
  export PUSHER_APP_KEY=e2e-key
  export PUSHER_APP_SECRET=e2e-secret
fi

cat <<'EOF' > "$SESSION_TYPES_CONFIG_PATH"
[[session_type]]
type = "voice"
extension_id = "core.hangouts"
max_participants = 16
max_per_room = 3
EOF

cd "$ROOT/server"
TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/server/target}"
if [ -x "$TARGET_DIR/debug/server" ]; then
  exec "$TARGET_DIR/debug/server"
fi
exec cargo run --bin server
