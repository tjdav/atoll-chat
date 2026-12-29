# @atoll/capacitor-whisper

Native local speech-to-text for Atoll Android and iOS apps, backed by
[whisper.cpp](https://github.com/ggml-org/whisper.cpp) v1.9.6 (MIT).

- Android builds a JNI library from the vendored source in
  `third_party/whisper.cpp` (NDK 27, CMake, `arm64-v8a`).
- iOS bundles the official `whisper-b5907` XCFramework in
  `ios/Whisper.xcframework` (Metal + CPU, iOS device + simulator).
  `scripts/build-ios-xcframework.sh` and
  `.github/workflows/build-whisper-xcframework.yml` can rebuild the XCFramework
  from pinned whisper.cpp `v1.9.6` source on a macOS runner.
- Models are the official GGML `whisper-small` `q5_1` file, downloaded by the
  native plugin to app-private, non-backed-up storage and SHA-256 verified.
- Audio never leaves the device. JS decodes voice messages to 16 kHz mono
  Float32 PCM and writes a temporary PCM file; the plugin runs whisper.cpp in
  a background thread/queue and returns text plus detected language.
