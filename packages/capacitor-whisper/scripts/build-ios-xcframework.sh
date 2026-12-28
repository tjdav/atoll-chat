#!/usr/bin/env bash
# Build the pinned whisper.cpp iOS XCFramework (Metal + CPU) used by the plugin.
set -euo pipefail
VERSION="${WHISPER_VERSION:-v1.9.6}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${WORK:-/tmp/atoll-whisper-xcframework}"
rm -rf "$WORK"
git clone --depth 1 --branch "$VERSION" https://github.com/ggml-org/whisper.cpp.git "$WORK"
cd "$WORK"
./build-xcframework.sh
rm -rf "$ROOT/ios/Whisper.xcframework"
cp -R build-apple/whisper.xcframework "$ROOT/ios/Whisper.xcframework"
echo "Built $ROOT/ios/Whisper.xcframework from $VERSION"
