#!/usr/bin/env bash
# Starts (or reuses) a local Sockudo relay for the realtime E2E specs and the
# opt-in dev server realtime mode.
#
# The Rust server advertises this relay when it is reachable on :6001
# (start-e2e-server.sh / start-dev-server.sh wire the matching app
# credentials), so the app can exercise typing indicators and other realtime
# events end to end.
set -euo pipefail

NAME=atoll-e2e-sockudo
ATOLL_E2E_DIR="${ATOLL_E2E_DIR:-${TMPDIR:-/tmp}/atoll-e2e}"
CONFIG="${ATOLL_E2E_SOCKUDO_CONFIG:-$ATOLL_E2E_DIR/sockudo.json}"
IMAGE=sockudo/sockudo:latest

if docker ps --format '{{.Names}}' | grep -qx "$NAME" && curl -sf -o /dev/null http://127.0.0.1:6001/up 2>/dev/null; then
  echo "Sockudo relay already ready on :6001"
  exit 0
fi

mkdir -p "$(dirname "$CONFIG")"
docker rm -f "$NAME" >/dev/null 2>&1 || true

# Start from the image's own default config so it keeps working across
# Sockudo releases, then swap in the E2E app.
docker run --rm --entrypoint cat "$IMAGE" /app/config/config.json > "$CONFIG"
python3 - "$CONFIG" <<'PY'
import json
import sys

path = sys.argv[1]
with open(path) as handle:
    config = json.load(handle)

config['mode'] = 'development'
config['app_manager']['driver'] = 'memory'
config['app_manager']['array']['apps'] = [{
    'id': 'chat',
    'key': 'e2e-key',
    'secret': 'e2e-secret',
    'enabled': True,
    'policy': {
        'limits': {'max_connections': 1000, 'max_client_events_per_second': 1000},
        'features': {'enable_client_messages': True, 'enable_user_authentication': True},
        'channels': {
            'allowed_origins': ['*'],
            'channel_namespaces': [{
                'name': 'atoll',
                'channel_name_pattern': '^.*$',
                'allow_subscribe_for_client': True,
                'allow_publish_for_client': True,
                'allow_presence_for_client': True,
                'max_channel_name_length': 200,
                'allow_user_limited_channels': True
            }]
        }
    }
}]

with open(path, 'w') as handle:
    json.dump(config, handle, indent=1)
PY

# The image logs at debug level by default, which is heavy I/O during a run.
docker run -d --name "$NAME" -e RUST_LOG=warn -p 6001:6001 \
  -v "$CONFIG:/app/config/config.json" "$IMAGE" >/dev/null

for _ in $(seq 1 30); do
  if curl -sf -o /dev/null http://127.0.0.1:6001/up; then
    echo "Sockudo relay ready on :6001"
    exit 0
  fi
  sleep 1
done
echo "Sockudo relay did not become healthy" >&2
exit 1
