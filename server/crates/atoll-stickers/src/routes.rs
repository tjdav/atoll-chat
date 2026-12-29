//! Axum route handlers and public response DTOs.
//!
//! All paths are relative to the router mount point. Atoll mounts this router
//! under `/api/v1/stickers` by default.

use crate::catalog::{CatalogEntry, ResolvedFile, StickerCatalog};
use crate::manifest::ReviewStatus;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tokio_util::io::ReaderStream;

const DEFAULT_PAGE_SIZE: usize = 50;
const IMMUTABLE_CACHE_CONTROL: &str = "private, max-age=31536000, immutable";

/// Response for `GET /categories`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
pub struct CategoryList {
    pub categories: Vec<CategorySummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
pub struct CategorySummary {
    pub category: String,
    pub count: usize,
}

/// Public file metadata. Filesystem paths are deliberately never exposed.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
pub struct PublicFile {
    pub content_type: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub sha256: String,
}

/// Catalog list item. Includes preview metadata but never the compiled prompt.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
pub struct StickerSummary {
    pub id: String,
    pub category: String,
    pub tags: Vec<String>,
    pub style_version: String,
    pub alpha_verified: bool,
    pub review_status: ReviewStatus,
    pub preview_preset: String,
    pub preview: PublicFile,
}

/// Full sticker detail, including the compiled prompt when recorded.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
pub struct StickerDetail {
    pub id: String,
    pub category: String,
    pub tags: Vec<String>,
    pub style_version: String,
    pub alpha_verified: bool,
    pub review_status: ReviewStatus,
    pub preview_preset: String,
    pub preview: PublicFile,
    pub seed: i64,
    pub prompt_hash: String,
    pub prompt: Option<String>,
    pub created_at: String,
    pub full_bleed: bool,
    pub files: BTreeMap<String, PublicFile>,
}

/// Cursor-paginated sticker list.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
pub struct StickerPage {
    pub items: Vec<StickerSummary>,
    pub next_cursor: Option<String>,
    pub total: usize,
}

/// Generic JSON error envelope.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
pub struct ErrorResponse {
    pub error: String,
    pub message: String,
}

/// HTTP error produced by the sticker route handlers.
#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl ApiError {
    fn disabled() -> Self {
        Self {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code: "stickers_disabled",
            message: "Sticker catalog is disabled.".to_string(),
        }
    }

    fn not_found() -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            code: "sticker_not_found",
            message: "Sticker was not found.".to_string(),
        }
    }

    fn file_unavailable() -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            code: "sticker_file_unavailable",
            message: "Sticker file is unavailable.".to_string(),
        }
    }

    fn bad_request(code: &'static str, message: &str) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            code,
            message: message.to_string(),
        }
    }

    fn internal() -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "internal_error",
            message: "Internal server error.".to_string(),
        }
    }

    fn on_demand_stub() -> Self {
        Self {
            status: StatusCode::NOT_IMPLEMENTED,
            code: "on_demand_not_implemented",
            message: "On-demand sticker generation is not implemented; this endpoint is reserved."
                .to_string(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = Json(ErrorResponse {
            error: self.code.to_string(),
            message: self.message,
        });
        (self.status, body).into_response()
    }
}

#[derive(Debug, Deserialize)]
pub struct CatalogQuery {
    pub category: Option<String>,
    pub q: Option<String>,
    pub limit: Option<usize>,
    pub cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct FileQuery {
    pub preset: Option<String>,
}

/// Mount the sticker routes on a router with state already supplied.
///
/// Hosts are responsible for wrapping the returned router (or the enclosing
/// route group) with authentication and rate limiting before serving it.
pub fn router(catalog: StickerCatalog) -> Router {
    Router::new()
        .route("/", get(list_stickers))
        .route("/categories", get(list_categories))
        .route("/on-demand", post(request_on_demand))
        .route("/{id}", get(get_sticker))
        .route("/{id}/file", get(get_sticker_file))
        .with_state(catalog)
}

fn ensure_enabled(catalog: &StickerCatalog) -> Result<(), ApiError> {
    if catalog.is_enabled() {
        Ok(())
    } else {
        Err(ApiError::disabled())
    }
}

fn preview_pair<'a>(entry: &'a CatalogEntry, default_preset: &str) -> (&'a str, &'a ResolvedFile) {
    if let Some((name, file)) = entry.files.get_key_value(default_preset) {
        return (name.as_str(), file);
    }
    entry
        .files
        .iter()
        .next()
        .map(|(name, file)| (name.as_str(), file))
        .expect("loaded entries always have at least one validated file")
}

fn public_file(file: &ResolvedFile) -> PublicFile {
    PublicFile {
        content_type: file.metadata.content_type.clone(),
        width: file.metadata.width,
        height: file.metadata.height,
        bytes: file.metadata.bytes,
        sha256: file.metadata.sha256.clone(),
    }
}

fn summary(entry: &CatalogEntry, default_preset: &str) -> StickerSummary {
    let (preset, file) = preview_pair(entry, default_preset);
    StickerSummary {
        id: entry.sticker.id.clone(),
        category: entry.sticker.category.clone(),
        tags: entry.sticker.tags.clone(),
        style_version: entry.sticker.style_version.clone(),
        alpha_verified: entry.sticker.alpha_verified,
        review_status: entry.sticker.review_status,
        preview_preset: preset.to_string(),
        preview: public_file(file),
    }
}

fn detail(entry: &CatalogEntry, default_preset: &str) -> StickerDetail {
    let (preset, file) = preview_pair(entry, default_preset);
    let summary = summary(entry, default_preset);
    StickerDetail {
        id: summary.id,
        category: summary.category,
        tags: summary.tags,
        style_version: summary.style_version,
        alpha_verified: summary.alpha_verified,
        review_status: summary.review_status,
        preview_preset: preset.to_string(),
        preview: public_file(file),
        seed: entry.sticker.seed,
        prompt_hash: entry.sticker.prompt_hash.clone(),
        prompt: entry.sticker.prompt.clone(),
        created_at: entry.sticker.created_at.clone(),
        full_bleed: entry.sticker.full_bleed,
        files: entry
            .files
            .iter()
            .map(|(name, resolved)| (name.clone(), public_file(resolved)))
            .collect(),
    }
}

fn matches_search(entry: &CatalogEntry, needle: &str) -> bool {
    entry.sticker.id.to_lowercase().contains(needle)
        || entry.sticker.category.to_lowercase().contains(needle)
        || entry
            .sticker
            .tags
            .iter()
            .any(|tag| tag.to_lowercase().contains(needle))
}

#[cfg_attr(feature = "utoipa", utoipa::path(
    get,
    path = "/api/v1/stickers/categories",
    operation_id = "list_sticker_categories",
    tag = "stickers",
    security(
        ("bearer_auth" = [])
    ),
    responses(
        (status = 200, description = "Sticker categories and approved counts", body = CategoryList),
        (status = 503, description = "Sticker catalog disabled", body = ErrorResponse)
    )
))]
pub async fn list_categories(
    State(catalog): State<StickerCatalog>,
) -> Result<Json<CategoryList>, ApiError> {
    ensure_enabled(&catalog)?;
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for entry in catalog.entries().values() {
        *counts.entry(entry.sticker.category.clone()).or_insert(0) += 1;
    }
    Ok(Json(CategoryList {
        categories: counts
            .into_iter()
            .map(|(category, count)| CategorySummary { category, count })
            .collect(),
    }))
}

#[cfg_attr(feature = "utoipa", utoipa::path(
    get,
    path = "/api/v1/stickers",
    operation_id = "list_stickers",
    tag = "stickers",
    security(
        ("bearer_auth" = [])
    ),
    params(
        ("category" = Option<String>, Query, description = "Exact category filter"),
        ("q" = Option<String>, Query, description = "Case-insensitive id/tag/category search"),
        ("limit" = Option<usize>, Query, description = "Requested page size (clamped to server maximum)"),
        ("cursor" = Option<String>, Query, description = "Opaque id cursor from a previous page")
    ),
    responses(
        (status = 200, description = "Page of approved stickers", body = StickerPage),
        (status = 400, description = "Invalid cursor or limit", body = ErrorResponse),
        (status = 503, description = "Sticker catalog disabled", body = ErrorResponse)
    )
))]
pub async fn list_stickers(
    State(catalog): State<StickerCatalog>,
    Query(query): Query<CatalogQuery>,
) -> Result<Json<StickerPage>, ApiError> {
    ensure_enabled(&catalog)?;

    let max_page_size = catalog.settings().max_page_size.max(1);
    let limit = match query.limit {
        Some(0) => {
            return Err(ApiError::bad_request(
                "invalid_limit",
                "limit must be greater than zero.",
            ))
        }
        Some(limit) => limit.min(max_page_size),
        None => DEFAULT_PAGE_SIZE.min(max_page_size),
    };

    let category_filter = query
        .category
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let needle = query
        .q
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_lowercase);

    let filtered: Vec<&CatalogEntry> = catalog
        .entries()
        .values()
        .filter(|entry| {
            category_filter.is_none_or(|category| entry.sticker.category == category)
                && needle
                    .as_deref()
                    .is_none_or(|needle| matches_search(entry, needle))
        })
        .collect();

    let start = match query
        .cursor
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        None => 0,
        Some(cursor) => {
            if !crate::manifest::is_valid_sticker_id(cursor) {
                return Err(ApiError::bad_request(
                    "invalid_cursor",
                    "cursor is invalid.",
                ));
            }
            match filtered.iter().position(|entry| entry.sticker.id == cursor) {
                Some(position) => position + 1,
                None => {
                    return Err(ApiError::bad_request(
                        "invalid_cursor",
                        "cursor is invalid.",
                    ));
                }
            }
        }
    };

    let total = filtered.len();
    let end = start.saturating_add(limit).min(total);
    let items: Vec<StickerSummary> = filtered[start..end]
        .iter()
        .map(|entry| summary(entry, &catalog.settings().default_preset))
        .collect();
    let next_cursor = if end < total {
        filtered[end - 1].sticker.id.clone().into()
    } else {
        None
    };

    Ok(Json(StickerPage {
        items,
        next_cursor,
        total,
    }))
}

#[cfg_attr(feature = "utoipa", utoipa::path(
    get,
    path = "/api/v1/stickers/{id}",
    operation_id = "get_sticker",
    tag = "stickers",
    security(
        ("bearer_auth" = [])
    ),
    params(("id" = String, Path, description = "Sticker id")),
    responses(
        (status = 200, description = "Sticker detail including compiled prompt", body = StickerDetail),
        (status = 404, description = "Unknown sticker", body = ErrorResponse),
        (status = 503, description = "Sticker catalog disabled", body = ErrorResponse)
    )
))]
pub async fn get_sticker(
    State(catalog): State<StickerCatalog>,
    Path(id): Path<String>,
) -> Result<Json<StickerDetail>, ApiError> {
    ensure_enabled(&catalog)?;
    let entry = catalog.entry(&id).ok_or_else(ApiError::not_found)?;
    Ok(Json(detail(entry, &catalog.settings().default_preset)))
}

#[cfg_attr(feature = "utoipa", utoipa::path(
    get,
    path = "/api/v1/stickers/{id}/file",
    operation_id = "get_sticker_file",
    tag = "stickers",
    security(
        ("bearer_auth" = [])
    ),
    params(
        ("id" = String, Path, description = "Sticker id"),
        ("preset" = Option<String>, Query, description = "Platform preset; defaults to the configured preset")
    ),
    responses(
        (status = 200, description = "Immutable sticker file stream", body = Vec<u8>),
        (status = 304, description = "Not modified for matching ETag"),
        (status = 400, description = "Unknown preset", body = ErrorResponse),
        (status = 404, description = "Unknown sticker or unavailable file", body = ErrorResponse),
        (status = 503, description = "Sticker catalog disabled", body = ErrorResponse)
    )
))]
pub async fn get_sticker_file(
    State(catalog): State<StickerCatalog>,
    Path(id): Path<String>,
    Query(query): Query<FileQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    ensure_enabled(&catalog)?;
    let entry = catalog.entry(&id).ok_or_else(ApiError::not_found)?;
    let default_preset = catalog.settings().default_preset.as_str();

    let resolved = match query.preset.as_deref() {
        Some(requested) => entry.files.get(requested).ok_or_else(|| {
            ApiError::bad_request("unknown_preset", "Requested preset is not available.")
        })?,
        None => preview_pair(entry, default_preset).1,
    };

    let etag = format!("\"{}\"", resolved.metadata.sha256);
    if if_none_match_matches(headers.get(IF_NONE_MATCH), &resolved.metadata.sha256) {
        let response = Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(ETAG, etag)
            .header(CACHE_CONTROL, IMMUTABLE_CACHE_CONTROL)
            .body(Body::empty())
            .map_err(|_| ApiError::internal())?;
        return Ok(response);
    }

    let file = tokio::fs::File::open(&resolved.disk_path)
        .await
        .map_err(|_| ApiError::file_unavailable())?;
    let stream = ReaderStream::new(file);
    let body = Body::from_stream(stream);

    let response = Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_TYPE, &resolved.metadata.content_type)
        .header(ETAG, etag)
        .header(CACHE_CONTROL, IMMUTABLE_CACHE_CONTROL)
        .header(CONTENT_LENGTH, resolved.metadata.bytes)
        .header(
            HeaderName::from_static("x-content-type-options"),
            HeaderValue::from_static("nosniff"),
        )
        .body(body)
        .map_err(|_| ApiError::internal())?;
    Ok(response)
}

fn if_none_match_matches(value: Option<&HeaderValue>, sha256: &str) -> bool {
    let Some(value) = value else {
        return false;
    };
    let Ok(text) = value.to_str() else {
        return false;
    };
    text.split(',').any(|part| {
        let candidate = part.trim();
        if candidate == "*" {
            return true;
        }
        let candidate = candidate.strip_prefix("W/").unwrap_or(candidate);
        candidate.trim_matches('"').eq_ignore_ascii_case(sha256)
    })
}

#[cfg_attr(feature = "utoipa", utoipa::path(
    post,
    path = "/api/v1/stickers/on-demand",
    operation_id = "request_on_demand_sticker",
    tag = "stickers",
    security(
        ("bearer_auth" = [])
    ),
    responses(
        (status = 501, description = "Reserved; runtime generation is not implemented", body = ErrorResponse),
        (status = 503, description = "Sticker catalog disabled", body = ErrorResponse)
    )
))]
pub async fn request_on_demand(
    State(catalog): State<StickerCatalog>,
) -> Result<Response, ApiError> {
    ensure_enabled(&catalog)?;
    Err(ApiError::on_demand_stub())
}
