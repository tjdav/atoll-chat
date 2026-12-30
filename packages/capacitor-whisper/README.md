# @atoll/capacitor-whisper

Native local speech-to-text for Atoll Android and iOS apps, backed by
[TinyASR](https://github.com/dkaraush/tinyasr) (Apache-2.0) on Android and
[whisper.cpp](https://github.com/ggml-org/whisper.cpp) v1.9.6 (MIT) as the
fallback/iOS engine.

- Android builds a JNI library from the vendored TinyASR Rust source in
  `third_party/tinyasr` and the vendored whisper.cpp source in
  `third_party/whisper.cpp` (NDK 27, CMake, `arm64-v8a`). TinyASR runs
  per-language quantized models on the CPU, with built-in Silero VAD and
  TinyLID language detection.
- Android selects a TinyASR language pack from the native model manifest
  (`tinyasr-<langs>`) when the plugin reports TinyASR support; Whisper remains
  available for iOS and as a fallback for languages without a TinyASR pack.
- iOS bundles the official `whisper-b5907` XCFramework in
  `ios/Whisper.xcframework` (Metal + CPU, iOS device + simulator).
  `scripts/build-ios-xcframework.sh` and
  `.github/workflows/build-whisper-xcframework.yml` can rebuild the XCFramework
  from pinned whisper.cpp `v1.9.6` source on a macOS runner.
- Models are downloaded by the native plugin to app-private, non-backed-up
  storage and SHA-256 verified: TinyASR `.tzf` packs plus `silero_vad.onnx`,
  `tinylid.bin` and optional `tinypar.tpar`, and the GGML `whisper-small`
  `q5_1` file as fallback.
- Audio never leaves the device. JS decodes voice messages to 16 kHz mono
  Float32 PCM and writes a temporary PCM file; the plugin runs whisper.cpp in
  a background thread/queue and returns text plus detected language.
