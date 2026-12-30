# @atoll/capacitor-whisper

Native local speech-to-text for Atoll Android and iOS apps, backed by
[TinyASR](https://github.com/dkaraush/tinyasr) (Apache-2.0). The web/desktop app
uses the same vendored TinyASR engine compiled to WebAssembly.

- Android builds a JNI library from the vendored TinyASR Rust source in
  `third_party/tinyasr` (NDK 27, CMake, `arm64-v8a`). TinyASR runs
  per-language quantized models on the CPU, with built-in Silero VAD and
  TinyLID language detection.
- iOS builds a TinyASR static-library XCFramework from the same source via
  `scripts/build-ios-tinyasr-xcframework.sh` and bridges the C API in Swift.
  `.github/workflows/build-tinyasr-ios.yml` can rebuild the XCFramework on a
  macOS runner.
- Models are downloaded by the native plugin to app-private, non-backed-up
  storage and SHA-256 verified: TinyASR `.tzf` packs plus `silero_vad.onnx`,
  `tinylid.bin` and optional `tinypar.tpar`.
- Audio never leaves the device. JS decodes voice messages to 16 kHz mono
  Float32 PCM and writes a temporary PCM file; the plugin streams chunks
  through `tinyasr_file_*`, emits partial text, and resolves the final
  transcript plus language.
- The plugin keeps its historical Capacitor name `Whisper` /
  `@atoll/capacitor-whisper` for compatibility; Whisper itself is no longer
  used.
