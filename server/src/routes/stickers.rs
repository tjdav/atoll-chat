use atoll_stickers::{router as sticker_catalog_router, StickerCatalog, StickerSettings};
use axum::{extract::Request, middleware::Next, response::Response, Router};

use crate::auth::AuthUser;
use crate::AppState;

/// Build the authenticated sticker router with state already supplied.
///
/// The catalog is loaded once at server startup from the configured read-only
/// asset directory. Authentication uses the same session `AuthUser` extractor
/// as the rest of the API.
pub fn router(state: AppState) -> Router {
    let settings = StickerSettings::new(state.config.sticker_asset_dir.clone())
        .with_enabled(state.config.sticker_catalog_enabled)
        .with_default_preset(state.config.sticker_default_preset.clone())
        .with_max_page_size(state.config.sticker_max_page_size)
        .with_verify_checksums(state.config.sticker_verify_checksums)
        .with_on_demand_enabled(state.config.sticker_on_demand_enabled);

    let catalog = StickerCatalog::load(settings);
    tracing::info!(
        loaded = catalog.report().loaded,
        skipped = catalog.report().skipped,
        "sticker catalog initialized"
    );

    sticker_catalog_router(catalog).layer(axum::middleware::from_fn_with_state(
        state,
        require_sticker_auth,
    ))
}

async fn require_sticker_auth(_auth: AuthUser, request: Request, next: Next) -> Response {
    next.run(request).await
}
