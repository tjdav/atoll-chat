#!/usr/bin/env bash
# Build the TinyASR static library XCFramework (device + simulator) used by the iOS plugin.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TINYASR_ROOT="$ROOT/third_party/tinyasr"
OUT="$ROOT/ios/TinyAsr.xcframework"
WORK="${WORK:-/tmp/atoll-tinyasr-ios-xcframework}"
TARGET_DIR="${CARGO_TARGET_DIR:-$WORK/target}"
CARGO_BIN="${CARGO:-cargo}"
XCODEBUILD_BIN="${XCODEBUILD:-xcodebuild}"
LIPO_BIN="${LIPO:-lipo}"

rm -rf "$WORK"
mkdir -p "$WORK/headers"

HEADERS_SRC="$TINYASR_ROOT/include"
cp "$HEADERS_SRC/tinyasr.h" "$HEADERS_SRC/tinylid.h" "$WORK/headers/"
mkdir -p "$ROOT/ios/Sources/WhisperPlugin/include"
cp "$HEADERS_SRC/tinyasr.h" "$HEADERS_SRC/tinylid.h" "$ROOT/ios/Sources/WhisperPlugin/include/"

export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.4}"

for target in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
    echo "Building TinyASR for $target"
    CARGO_TARGET_DIR="$TARGET_DIR" "$CARGO_BIN" build \
        --release \
        --features c-api \
        --target "$target" \
        --manifest-path "$TINYASR_ROOT/Cargo.toml"
done

DEVICE_LIB="$TARGET_DIR/aarch64-apple-ios/release/libtinyasr.a"
SIM_ARM64_LIB="$TARGET_DIR/aarch64-apple-ios-sim/release/libtinyasr.a"
SIM_X86_64_LIB="$TARGET_DIR/x86_64-apple-ios/release/libtinyasr.a"
SIM_UNIVERSAL_LIB="$WORK/libtinyasr-simulator.a"

"$LIPO_BIN" -create "$SIM_ARM64_LIB" "$SIM_X86_64_LIB" -output "$SIM_UNIVERSAL_LIB"

rm -rf "$OUT"
mkdir -p "$ROOT/ios"
"$XCODEBUILD_BIN" -create-xcframework \
    -library "$DEVICE_LIB" -headers "$WORK/headers" \
    -library "$SIM_UNIVERSAL_LIB" -headers "$WORK/headers" \
    -output "$OUT"

echo "Built $OUT"
