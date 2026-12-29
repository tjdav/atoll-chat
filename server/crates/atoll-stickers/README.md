# atoll-stickers

Read-only sticker catalog, manifest validation, and Axum route handlers for
Atoll. Licensed under MPL-2.0.

This crate is a library only. It does not read environment variables, manage
users/sessions, write to the asset directory, run inference, or ship a
standalone server binary.

## Host integration

The host supplies authentication middleware around the router. Mounting the
sticker router without authentication is invalid.

```rust
use atoll_stickers::{router, StickerCatalog, StickerSettings};
use axum::{middleware, Router};

fn sticker_routes() -> Router {
    let settings = StickerSettings::new("/var/lib/atoll/stickers")
        .with_enabled(true)
        .with_default_preset("atoll")
        .with_max_page_size(100)
        .with_verify_checksums(true);
    let catalog = StickerCatalog::load(settings);
    tracing::info!(
        loaded = catalog.report().loaded,
        skipped = catalog.report().skipped,
        "sticker catalog ready"
    );
    // Wrap the returned router (or the enclosing route group) with the host's
    // authenticated middleware before serving it.
    router(catalog)
}
```

Environment names such as `STICKER_CATALOG_ENABLED`, `STICKER_ASSET_DIR`,
`STICKER_DEFAULT_PRESET`, `STICKER_MAX_PAGE_SIZE`, `STICKER_VERIFY_CHECKSUMS`,
and `STICKER_ON_DEMAND_ENABLED` are intentionally mapped by the host into
`StickerSettings`; the crate itself never reads the environment.

The router exposes relative paths and is normally nested at:

```text
/api/v1/stickers
```

## Endpoints

All endpoints are authenticated by the host middleware.

| Method | Path (relative to mount) | Behavior |
| --- | --- | --- |
| `GET` | `/` | Paginated catalog: `category`, `q`, `limit`, `cursor` |
| `GET` | `/categories` | Category names with approved sticker counts |
| `GET` | `/{id}` | Full detail, including compiled prompt when recorded |
| `GET` | `/{id}/file` | Stream file; optional `preset` query parameter |
| `POST` | `/on-demand` | Reserved authenticated `501 Not Implemented` stub |

Catalog rules:

- Only manifests with `schema_version: 1` are accepted.
- Only `review_status: "approved"` and `alpha_verified: true` stickers load.
- Items are sorted deterministically by id. The default page size is 50 and
  requested limits are clamped to `max_page_size` (`limit=0` is 400).
- Malformed or unknown cursors return `400`.
- Summaries use `default_preset`, falling back to the first available preset
  when a sticker does not export the configured one.
- Summaries omit `prompt` and all filesystem paths. Detail includes `prompt` and
  public file metadata only. Prompt text is never logged.
- File responses use the requested preset or the configured default preset
  (with the same fallback), return `image/*` content type, a quoted SHA-256
  `ETag`, `Cache-Control: private, max-age=31536000, immutable`, and
  `304 Not Modified` for matching `If-None-Match`.
- Unknown presets return `400`; unknown stickers return generic `404` errors.
  Error bodies never include the asset directory or filesystem paths.

Startup behavior:

- `enabled == false`: all routes return `503 Service Unavailable` with
  `{"error":"stickers_disabled", ...}`.
- Missing or invalid `manifest.json`: log an error, construct an empty catalog,
  and continue without crashing. Requests see an empty catalog.
- Invalid per-sticker entries (non-approved, checksum mismatch, missing or
  unreadable file, size mismatch, path traversal, absolute path, wrong path
  shape, symlink escape, duplicate id, invalid metadata): skip that sticker,
  log a warning, and increment `skipped`. Absolute paths are never put in
  warnings or API errors. `LoadReport` exposes `loaded`, `skipped`, `bundle_id`,
  and warnings.
- File paths must have the exact relative shape
  `files/<sticker_id>/<preset>.<ext>` and resolve inside the canonical asset
  directory. File size is always checked; SHA-256 verification is controlled by
  `verify_checksums` and defaults to on.

## Deployment/bundle contract

The asset directory contains:

```text
manifest.json
files/<sticker_id>/<preset>.<ext>
```

Mount it read-only in production. Publish a bundle by exporting to a staging
directory, atomically swapping the bundle directory or symlink, then restarting
the host (or constructing a fresh `StickerCatalog`) so validation runs again.
The catalog is loaded at startup; this crate does not watch for changes.

## On-demand contract (reserved)

`POST /on-demand` is always an authenticated `501` stub in this version, even
when `on_demand_enabled` is set. No queue, cache, job table, prompt storage, or
runtime inference exists here. Future runtime generation is expected to use a
`202 Accepted` response containing a job id and status without exposing compiled
prompts or user data; that contract is not implemented in this repository.

## OpenAPI

Enable the `utoipa` feature and merge the crate's document into the host's
OpenAPI document:

```rust
use utoipa::OpenApi;

let mut document = host_openapi_document();
document.merge(atoll_stickers::openapi::StickerApi::openapi());
```

## Tests

```bash
cargo test --all-features
cargo clippy --all-targets --all-features -- -D warnings
```

The integration tests include a host-supplied test auth middleware verifying
that unauthenticated requests are rejected and authenticated requests succeed.
