#!/usr/bin/env bash
# Shared web build for the deploy and preview workflows (V2-60).
# Runs from the repository root.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

pnpm install --frozen-lockfile

# Lint/validate the app (Coralite component, plugin and page contracts).
pnpm --filter @atoll/app check

# Unit tests (the browser suites run in CI's build-web job).
pnpm --filter @atoll/app test:unit

# Production build (includes the SQLite worker asset).
pnpm --filter @atoll/app build

DIST="$ROOT/packages/app/dist"

if ! grep -q "Content-Security-Policy" "$DIST/_headers"; then
  echo "CSP headers missing from build output" >&2
  exit 1
fi

if [ ! -f "$DIST/sw.js" ]; then
  echo "Service worker missing from build output" >&2
  exit 1
fi

if [ ! -f "$DIST/_redirects" ]; then
  echo "SPA redirects missing from build output" >&2
  exit 1
fi

echo "Web build succeeded: $DIST"
