#!/usr/bin/env bash
# Local release orchestration (V2-61).
#
# Usage: .github/scripts/release.sh <X.Y.Z> [--dry-run]
#   --dry-run  print the version changes without writing, committing or tagging
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

VERSION="${1:-}"
DRY_RUN=false
if [ "${2:-}" = "--dry-run" ]; then DRY_RUN=true; fi

if [ -z "$VERSION" ]; then
  echo "Usage: .github/scripts/release.sh <version> [--dry-run]" >&2
  echo "Example: .github/scripts/release.sh 1.0.0" >&2
  exit 1
fi

if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Invalid version '$VERSION'. Expected X.Y.Z" >&2
  exit 1
fi

if [ "$DRY_RUN" = true ]; then
  node .github/scripts/version-bump.mjs "$VERSION" --dry-run
  echo "Dry run: no files changed, nothing committed or tagged."
  exit 0
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is dirty. Commit or stash changes first." >&2
  exit 1
fi

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "main" ]; then
  echo "Releases are cut from main (current: $BRANCH)." >&2
  exit 1
fi

node .github/scripts/version-bump.mjs "$VERSION"

git add -A
git commit -m "Release v$VERSION"
git tag -a "v$VERSION" -m "Release v$VERSION"
git push origin main
git push origin "v$VERSION"

echo "Release v$VERSION pushed. Watch the Release workflow in the Actions tab."
