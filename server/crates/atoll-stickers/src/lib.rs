//! Read-only sticker catalog and Axum routes for Atoll.
//!
//! The crate loads a published, immutable sticker bundle, validates its
//! manifest, file paths and checksums, and serves catalog/file endpoints. It
//! does not read environment variables, perform authentication, store
//! sessions, run inference or write to the catalog directory.
//!
//! # Authentication boundary
//!
//! [`router`] returns a plain Axum router. Hosts **must** mount it behind their
//! authenticated API surface (for example Atoll Chat's `AuthUser` and rate-limit
//! middleware). Mounting the router without authentication is invalid.
//!
//! ```no_run
//! use atoll_stickers::{router, StickerCatalog, StickerSettings};
//! use axum::Router;
//!
//! # fn build(catalog_router: Router) -> Router {
//! let catalog = StickerCatalog::load(StickerSettings::new("/var/lib/atoll/stickers"));
//! let stickers = router(catalog);
//! // Hosts wrap `stickers` with their authentication middleware before or
//! // while nesting it under `/api/v1/stickers`.
//! # let _ = stickers;
//! # catalog_router
//! # }
//! ```

pub mod catalog;
pub mod config;
pub mod manifest;
pub mod routes;

pub use catalog::{LoadReport, StickerCatalog};
pub use config::StickerSettings;
pub use manifest::{
    Manifest, ManifestError, ManifestFile, ManifestSticker, ModelInfo, ReviewStatus,
    SUPPORTED_SCHEMA_VERSION,
};
pub use routes::{
    router, CategoryList, CategorySummary, ErrorResponse, PublicFile, StickerDetail, StickerPage,
    StickerSummary,
};

/// Mergeable OpenAPI document metadata for hosts using the `utoipa` feature.
#[cfg(feature = "utoipa")]
pub mod openapi {
    use utoipa::openapi::security::{HttpAuthScheme, HttpBuilder, SecurityScheme};
    use utoipa::{Modify, OpenApi};

    struct SecurityAddon;

    impl Modify for SecurityAddon {
        fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
            if let Some(components) = openapi.components.as_mut() {
                components.add_security_scheme(
                    "bearer_auth",
                    SecurityScheme::Http(
                        HttpBuilder::new()
                            .scheme(HttpAuthScheme::Bearer)
                            .bearer_format("session_token")
                            .description(Some("Authenticated Atoll session bearer token"))
                            .build(),
                    ),
                );
            }
        }
    }

    #[derive(OpenApi)]
    #[openapi(
        info(
            title = "Atoll Stickers API",
            version = "1",
            description = "Authenticated, read-only sticker catalog and file delivery."
        ),
        paths(
            crate::routes::list_categories,
            crate::routes::list_stickers,
            crate::routes::get_sticker,
            crate::routes::get_sticker_file,
            crate::routes::request_on_demand
        ),
        components(schemas(
            crate::routes::CategoryList,
            crate::routes::CategorySummary,
            crate::routes::ErrorResponse,
            crate::routes::PublicFile,
            crate::routes::StickerDetail,
            crate::routes::StickerPage,
            crate::routes::StickerSummary,
            crate::manifest::ModelInfo,
            crate::manifest::ReviewStatus
        )),
        modifiers(&SecurityAddon)
    )]
    pub struct StickerApi;
}
