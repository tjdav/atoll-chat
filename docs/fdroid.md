# F-Droid publishing

Atoll Chat targets the main F-Droid repository. The Android app is a single
UnifiedPush-only build: Firebase/FCM, Google Play Services and the Capacitor
PushNotifications Android plugin are excluded from the Android project.

## Build inputs

- One Android app (`chat.atoll.app`), normal F-Droid signing.
- `PUSH_NTFY_URL` is configured per Atoll server instance. The official
  deployment uses `https://ntfy.atoll.chat`. If the variable is unset, the
  server advertises UnifiedPush as unavailable and does not accept
  `unifiedpush` subscriptions. The app displays the connected instance's
  advertised `push_providers.unifiedpush_server_url` in notification settings.
- Android background push uses `org.unifiedpush.android:connector` with the
  user's distributor (for example ntfy). The distributor must be configured for
  the same ntfy server as the Atoll instance; the server rejects endpoints that
  do not match its configured `PUSH_NTFY_URL`.

## GigaEdge source mirror

F-Droid builds both the native Android GigaEdge SDK/model modules and the web
SDK/WASM from the packaging-only source mirror at
`github.com/tjdav/giga-edge-enhance-source`, mounted in this repository at
`packages/gigaedge-source`.

The mirror is not a behaviour fork and has no upstream issue/PR requirement.
The first snapshot is published as tag `v1.0.0-atoll.1` and pinned by the
`packages/gigaedge-source` submodule. Its maintenance tooling lives in
`tools/gigaedge-source-mirror/` and is mirrored under `scripts/` in the source
repository. The mirror snapshot contains:

- upstream GigaEdge v1.0.0 source as normal files, with all Git LFS assets
  materialized (no LFS pointers);
- `vendor-sources/` containing extracted, pinned C/C++ dependency source trees
  (RNNoise, dsplib, SpeexDSP, yaml-cpp, spdlog, pocketfft, CTPL, soxr, the
  TensorFlow Lite source tree with its patch, and the ONNX Runtime source tree
  with its patch) and deduplicated `web/node_modules`, with provenance and
  checksums in `mirror-manifest.json`;
- RNNoise source with the upstream patch already applied under
  `vendor-sources/rnnoise`; the 109 MB `cmake/patches/rnnoise.patch` blob is
  not committed because GitHub rejects normal git blobs over 100 MB;
- minimal documented packaging patches for offline builds and Emscripten
  3.1.69 compatibility;
- one snapshot commit per upstream release, tagged like `v1.0.0-atoll.1`.

F-Droid builds must not use the download-based `sync-gigaedge-*.mjs` scripts.
Set `FDROID_BUILD=1` so those scripts fail loudly, and point
`GIGAEDGE_SOURCE_DIR` at the mirror:

```sh
FDROID_BUILD=1 \
GIGAEDGE_SOURCE_DIR=../gigaedge-source \
node packages/app/scripts/build-gigaedge-from-source.mjs
```

The script verifies the mirror manifest, LFS materialization, vendored sources,
symlink-free layout and the 100 MB blob limit before building.

## F-Droid build environment

- Debian trixie provides Emscripten **3.1.69**; target that version with minimal
  compatibility patches in the mirror.
- Debian trixie ships Node 20, but Atoll/GigaEdge require Node 22.23+; the recipe
  adds Debian forky as an apt source and installs Debian-packaged Node 24 and
  npm. Do not download a Node tarball.
- Android builds need JDK 21, CMake, Ninja, Android NDK/CMake and the normal
  Gradle/Maven repositories.
- Provision a Rust Cargo toolchain with the `aarch64-linux-android` standard
  library (for example `rustup target add aarch64-linux-android`) and ensure the
  Cargo used by Gradle comes from that toolchain; Debian's apt `cargo` lacks the
  Android target.
- Install pnpm and run `pnpm install --frozen-lockfile` in the network-enabled
  `prebuild`/`init` phase; the `build` phase runs offline.
- Build and validate locally against an F-Droid buildserver Docker image and
  run `fdroid scanner` / `fdroid build` before opening an `fdroiddata` merge
  request.

## Example fdroiddata recipe

```yaml
Categories:
  - Internet
License: AGPL-3.0-only
SourceCode: https://github.com/tjdav/atoll-chat
IssueTracker: https://github.com/tjdav/atoll-chat/issues
AutoName: Atoll Chat
RepoType: git
Repo: https://github.com/tjdav/atoll-chat.git

Builds:
  - versionName: 1.0.0
    versionCode: 10000
    commit: v1.0.0
    subdir: packages/app
    submodules: true
    sudo:
      - echo 'deb http://deb.debian.org/debian forky main' > /etc/apt/sources.list.d/forky.list
      - apt-get update
      - apt-get install -y -t forky nodejs npm
      - apt-get install -y openjdk-21-jdk-headless cmake ninja-build emscripten
    prebuild:
      - export FDROID_BUILD=1
      - export GIGAEDGE_SOURCE_DIR=../gigaedge-source
      - npm install -g pnpm@10.30.3
      - rustup target add aarch64-linux-android || true
      - pnpm install --frozen-lockfile
      - node scripts/build-gigaedge-from-source.mjs
      - node scripts/build-sqlite-worker.mjs
      - node scripts/build-tinyasr-wasm.mjs
      - node scripts/sync-sound-assets.mjs
      - pnpm exec coralite build
    build:
      - export APP_VERSION_NAME=$$VERSION$$
      - export APP_VERSION_CODE=$$VERCODE$$
      - pnpm exec cap sync android
      - cd android && ./gradlew assembleRelease
    output: android/app/build/outputs/apk/release/app-release.apk
```

The snapshot also vendors the TensorFlow Lite transitive sources and the ONNX
Runtime `deps.txt` source archives (excluding prebuilt `protoc` binaries and
unused platform/GPU/test packages). Generated CMake override files are included
by the mirror's root `CMakeLists.txt`, TFLite CMake entry point, and ONNX
Runtime CMake entry point when `GIGAEDGE_VENDOR_SOURCES` is set. Host `protoc`
is built from the vendored protobuf source by
`build-gigaedge-from-source.mjs`, so no prebuilt host binary is downloaded.
`FETCHCONTENT_FULLY_DISCONNECTED=ON` is set by the generated overrides.

Native offline CMake configuration has been verified for both the TensorFlow
Lite and ONNX Runtime profiles. The full GigaEdge Web SDK/WASM build has been
verified offline in a Debian trixie container with Debian Emscripten 3.1.69
and forky Node 24, including source-built host `protoc` and deployment of both
WASM modules into `packages/app/public/vendor/gigaedge/v1.0.0/`. Packaging-only
mirror patches for this include generating `.bin` shell wrappers instead of
symlinks, restricting `tsc` type roots to an empty directory, and removing the
DSP module's `--closure=1` flag because Debian's Closure Compiler package is
not compatible with Emscripten 3.1.69.

The Android GigaEdge native SDK and quality48 model AARs have been built from
the mirror with NDK 29.0.14206865, CMake 3.22.1, and Gradle release assembly;
the source-built AARs replace the downloaded GigaEdge artifacts. A full debug Atoll APK has been assembled with the
source-built GigaEdge AARs and the UnifiedPush connector; it contains
`libgigaedge-enhance-sdk.so` for all four ABIs and no Firebase dependencies.
Still remaining: validation in the real F-Droid buildserver image, the
`fdroiddata` recipe MR, and device notification tests. The recipe must
provision a Rust Cargo toolchain with the Android `std` target for TinyASR;
Debian's apt `cargo` does not include it, while a rustup toolchain with
`aarch64-linux-android` does.

## Release metadata

- Semver tags `vX.Y.Z`; Android `versionName = X.Y.Z` and
  `versionCode = X*10000 + Y*100 + Z`, starting with `v1.0.0` / `10000`.
- Fastlane listing files live under `fastlane/metadata/android/en-US/`.
- Source-built GigaEdge artifacts must carry the upstream MIT license and
  complete third-party notices for statically linked components.
- Standard F-Droid signing is used initially; reproducible developer-signed
  builds can be added later.

## Remaining tasks

- [ ] Validate the recipe and full release build in the official F-Droid
      buildserver Docker image, including `fdroid scanner` and `fdroid build`.
- [ ] Provision the rustup Cargo toolchain and `aarch64-linux-android` target
      in the F-Droid recipe so TinyASR/whisper native builds succeed.
- [ ] Submit the `fdroiddata` merge request with the pinned Atoll release tag
      and GigaEdge mirror submodule.
- [ ] Tag the first release `v1.0.0` / versionCode `10000` in `atoll-chat`.
- [ ] Capture real phone screenshots and add them under
      `fastlane/metadata/android/en-US/images/phoneScreenshots/`.
- [ ] Perform on-device UnifiedPush/ntfy tests for message notifications,
      incoming-call heads-up/full-screen UI, answer/decline actions, endpoint
      rotation, permission prompts, and multi-instance server mismatch warnings.
- [ ] Add the UnifiedPush Android connector (Apache-2.0) attribution to
      `THIRD_PARTY_NOTICES.md` and the in-app licenses page if not already
      covered.
- [ ] Set `PUSH_NTFY_URL=https://ntfy.atoll.chat` in the official
      `atoll-platform` deployment configuration.
- [ ] If F-Droid main blocks the Emscripten/model build, publish through the
      Atoll-hosted F-Droid repository fallback.
