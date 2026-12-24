#!/usr/bin/env bash
# Starts (or reuses) a local coturn fixture that matches the shared-secret
# TURN credentials advertised by start-dev-server.sh / start-e2e-server.sh.
#
# The fixture runs on the host network so phones on the LAN can reach the
# advertised relay address. Override ATOLL_TURN_PORT / ATOLL_TURN_SHARED_SECRET
# / TURN_URL to match a custom dev setup.
set -euo pipefail

NAME="${ATOLL_TURN_CONTAINER:-atoll-dev-coturn}"
IMAGE="${ATOLL_TURN_IMAGE:-coturn/coturn:latest}"
PORT="${ATOLL_TURN_PORT:-3478}"
SECRET="${ATOLL_TURN_SHARED_SECRET:-dev-secret}"
REALM="${ATOLL_TURN_REALM:-atoll-chat}"
MIN_PORT="${ATOLL_TURN_MIN_PORT:-49200}"
MAX_PORT="${ATOLL_TURN_MAX_PORT:-49300}"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is required to start the dev TURN fixture" >&2
  exit 1
fi

if docker ps --format '{{.Names}}' | grep -qx "$NAME"; then
  cmd="$(docker inspect --format '{{join .Config.Cmd " "}}' "$NAME")"
  if [[ "$cmd" == *"--static-auth-secret=$SECRET"* ]] && [[ "$cmd" == *"--listening-port=$PORT"* ]]; then
    echo "TURN fixture already ready on :$PORT"
    exit 0
  fi
  docker rm -f "$NAME" >/dev/null 2>&1 || true
fi
docker rm -f "$NAME" >/dev/null 2>&1 || true

docker run -d --name "$NAME" --network host "$IMAGE" \
  -n --lt-cred-mech --use-auth-secret --static-auth-secret="$SECRET" \
  --realm="$REALM" --listening-port="$PORT" \
  --min-port="$MIN_PORT" --max-port="$MAX_PORT" --no-tls --no-dtls >/dev/null

for _ in $(seq 1 30); do
  if ss -lun 2>/dev/null | grep -q ":$PORT "; then
    echo "TURN fixture ready on :$PORT"
    exit 0
  fi
  sleep 0.5
done
docker logs "$NAME" 2>&1 | tail -20 >&2 || true
echo "TURN fixture did not bind :$PORT" >&2
exit 1
