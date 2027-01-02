# GigaEdge source mirror tooling

These scripts are copied into the public `tjdav/giga-edge-enhance-source`
repository (the packaging-only source mirror mounted at
`packages/gigaedge-source` in Atoll Chat). They rebuild a snapshot from an
upstream GigaEdge release and verify that the mirror can be built offline by
F-Droid without Git LFS, release archives, prebuilt AARs or network access.

## Mirror layout

```text
<mirror root>/
  android/                     upstream Android SDK source
  web/                         upstream Web SDK source + vendored node_modules
  models/                      upstream models (normal files, LFS materialized)
  cmake/patches/               upstream patches except the oversized RNNoise blob
  vendor-sources/              extracted, pinned third-party source trees
  vendor-sources.lock.json     input pins (git revisions, patches, npm ci entry)
  mirror-manifest.json         upstream tag/commit, dependency pins, checksums
```

- All Git LFS assets are materialized as regular files.
- `vendor-sources/` contains every CMake/CPM/FetchContent/npm input required by
  the Android TFLite and Web ONNX/WASM builds, including the RNNoise source tree
  with the upstream patch already applied. Individual files must stay under
  GitHub's 100 MB blob limit; the 109 MB `cmake/patches/rnnoise.patch` must not
  be committed as a blob.
- `web/node_modules` is an extracted, symlink-free production install of the
  GigaEdge Web SDK build dependencies.
- `mirror-manifest.json` records the upstream URL, tag, commit, pinned
  dependency revisions and SHA-256 checksums.

## Updating

Run these steps manually when Atoll upgrades GigaEdge:

```sh
node scripts/import-upstream.mjs \
  --source https://github.com/salute-developers/giga-edge-enhance.git \
  --tag v1.0.0 --out .

# Populate vendor-sources/ from vendor-sources.lock.json, apply packaging
# patches (RNNoise is applied into vendor-sources/rnnoise and the oversized
# patch blob removed), materialize web/node_modules, and record SHA-256
# checksums in mirror-manifest.json.
node scripts/prepare-vendor-sources.mjs .

node scripts/verify-mirror.mjs .
```

The generated snapshot is committed as a single release tag such as
`v1.0.0-atoll.1`; do not preserve upstream or LFS history.
