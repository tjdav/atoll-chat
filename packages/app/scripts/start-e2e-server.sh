#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DB_PATH="${ATOLL_E2E_DB_PATH:-/tmp/opencode/atoll-e2e.db}"

rm -f "$DB_PATH" "$DB_PATH-wal" "$DB_PATH-shm"

export APP_ENV=development
export APP_URL=http://127.0.0.1:8080
export SERVER_BIND=127.0.0.1:8080
export DB_PATH="$DB_PATH"
export ALTCHA_ENABLED=false
export CLIENT_STATIC_DIR="$ROOT/packages/app/dist"
export STORAGE_BACKEND=fs
export STORAGE_FS_PATH=/tmp/opencode/atoll-e2e-attachments
export ATTACHMENT_BUCKET_SIZES=65536,524288,4194304,16777216,33554432,67108864,134217728
export ATTACHMENT_TOLERANCE_BYTES=256
export MAX_FILE_SIZE_BYTES=157286400
export CALLING_ENABLED=true
export TURN_URL=turn:127.0.0.1:3478
export TURN_SHARED_SECRET=e2e-secret
export TURN_TTL_SECONDS=3600
export MODEL_HOSTING_ENABLED=false
export MODEL_STORAGE_PATH=/tmp/opencode/atoll-e2e-models
export STT_MODELS_PATH=/tmp/opencode/atoll-e2e-models/stt
export TTS_MODELS_PATH=/tmp/opencode/atoll-e2e-models/tts
export KEY_TRANSPARENCY_LOG_PATH=/tmp/opencode/atoll-e2e-kt
export SESSION_TYPES_CONFIG_PATH=/tmp/opencode/atoll-e2e-session-types.toml
export BACKUP_ENABLED=false
export CLEANUP_ENABLED=false
export PUSH_ENABLED=false
export PUSH_DELIVERY_ENABLED=false

printf 'session_type = []\n' > /tmp/opencode/atoll-e2e-session-types.toml
mkdir -p /tmp/opencode/atoll-e2e-attachments /tmp/opencode/atoll-e2e-models/stt /tmp/opencode/atoll-e2e-models/tts /tmp/opencode/atoll-e2e-kt

cd "$ROOT/server"
exec cargo run --bin server
