use axum::{
    extract::{FromRequest, Multipart, Path, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use utoipa::ToSchema;

use crate::attachments::{self, AttachmentError, AttachmentView, UploadRequest};
use crate::auth::AuthUser;
use crate::config::Config;
use crate::limits::{self, ServerHardMax};
use crate::rate_limit::{self, RateLimitError, RateLimitKey};
use crate::storage::Storage;
use crate::AppState;
use sqlx::SqlitePool;

#[derive(Debug, PartialEq, Eq)]
pub enum RangeError {
    Unsupported,   // multiple ranges, non-bytes unit
    Malformed,     // bad syntax
    Unsatisfiable, // start >= total_size
}

pub fn parse_range_header(
    header: Option<&str>,
    total_size: u64,
) -> Result<Option<(u64, u64)>, RangeError> {
    let header_str = match header {
        Some(h) => h.trim(),
        None => return Ok(None),
    };

    if header_str.is_empty() {
        return Ok(None);
    }

    if !header_str.starts_with("bytes=") {
        return Err(RangeError::Unsupported);
    }

    let spec = header_str["bytes=".len()..].trim();
    if spec.contains(',') {
        return Err(RangeError::Unsupported);
    }

    if let Some(suffix_str) = spec.strip_prefix('-') {
        let suffix: u64 = suffix_str.parse().map_err(|_| RangeError::Malformed)?;
        if suffix == 0 || total_size == 0 {
            return Err(RangeError::Unsatisfiable);
        }
        let start = total_size.saturating_sub(suffix);
        let end = total_size - 1;
        Ok(Some((start, end)))
    } else if let Some(dash_idx) = spec.find('-') {
        let start_str = &spec[..dash_idx];
        let end_str = &spec[dash_idx + 1..];

        let start: u64 = start_str.parse().map_err(|_| RangeError::Malformed)?;

        if start >= total_size {
            return Err(RangeError::Unsatisfiable);
        }

        if end_str.is_empty() {
            let end = total_size - 1;
            Ok(Some((start, end)))
        } else {
            let end: u64 = end_str.parse().map_err(|_| RangeError::Malformed)?;
            if start > end {
                return Err(RangeError::Malformed);
            }
            let end_clipped = std::cmp::min(end, total_size - 1);
            Ok(Some((start, end_clipped)))
        }
    } else {
        Err(RangeError::Malformed)
    }
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{id}/attachments",
    tag = "Messaging",
    summary = "Upload room attachment",
    description = "Uploads an encrypted file attachment to a room as a multipart/form-data payload or octet-stream (Server Spec v3.0.4 §8.6, §7.7).",
    security(
        ("bearer_auth" = [])
    ),
    params(
        ("id" = String, Path, description = "Target room ID")
    ),
    request_body(
        content = RoomAttachmentUploadForm,
        content_type = "multipart/form-data",
        description = "Multipart file attachment and manifest metadata"
    ),
    responses(
        (status = 201, description = "Attachment uploaded successfully", body = AttachmentView),
        (status = 400, description = "Bad request / invalid manifest or claimed ID mismatch", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden (not a member of target room)", body = ErrorResponse),
        (status = 413, description = "File exceeds effective size limit", body = ErrorResponse),
        (status = 415, description = "Unsupported media type", body = ErrorResponse)
    )
)]
#[allow(clippy::too_many_arguments)]
pub async fn upload(
    State(pool): State<SqlitePool>,
    State(storage): State<Arc<dyn Storage>>,
    State(config): State<Arc<Config>>,
    State(hard_max): State<Arc<ServerHardMax>>,
    AuthUser { user_id, .. }: AuthUser,
    Path(room_id): Path<String>,
    headers: HeaderMap,
    body: axum::extract::Request,
) -> Result<impl IntoResponse, AttachmentRouteError> {
    // 1. Calculate effective limit
    let effective_limit =
        get_effective_file_size_limit(&pool, &room_id, &config, &hard_max).await?;

    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    let req = if content_type.starts_with("multipart/form-data") {
        let multipart = Multipart::from_request(body, &())
            .await
            .map_err(|_| AttachmentRouteError::MissingFile)?;

        parse_multipart(Some(&room_id), &user_id, multipart).await?
    } else if content_type.starts_with("application/octet-stream") || content_type.is_empty() {
        let bytes = axum::body::to_bytes(body.into_body(), usize::MAX)
            .await
            .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;

        parse_octet_stream(Some(&room_id), &user_id, &headers, bytes.to_vec())?
    } else {
        return Err(AttachmentRouteError::UnsupportedMediaType);
    };

    if req.data.len() as u64 > effective_limit {
        return Err(AttachmentRouteError::FileTooLarge {
            limit: effective_limit,
            received: req.data.len() as u64,
        });
    }

    let view = attachments::upload_attachment(&pool, storage.as_ref(), &config, req).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

fn build_full_response(view: &AttachmentView, etag_val: String, bytes: Vec<u8>) -> Response {
    let res_headers = [
        (header::CONTENT_TYPE, "application/octet-stream".to_string()),
        (header::CONTENT_LENGTH, view.padded_size.to_string()),
        (header::CONTENT_DISPOSITION, "inline".to_string()),
        (
            header::CACHE_CONTROL,
            "private, max-age=86400, immutable".to_string(),
        ),
        (header::ETAG, etag_val),
        (header::ACCEPT_RANGES, "bytes".to_string()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        (
            HeaderName::from_static("x-attachment-content-type"),
            view.content_type.clone(),
        ),
        (
            HeaderName::from_static("x-attachment-chunk-size"),
            view.chunk_size.to_string(),
        ),
        (
            HeaderName::from_static("x-attachment-chunk-count"),
            view.chunk_count.to_string(),
        ),
        (
            HeaderName::from_static("x-attachment-plaintext-size"),
            view.plaintext_size.to_string(),
        ),
        (
            HeaderName::from_static("x-attachment-encrypted-size"),
            view.encrypted_size.to_string(),
        ),
        (
            HeaderName::from_static("x-attachment-nonce-prefix"),
            view.nonce_prefix.clone(),
        ),
        (
            HeaderName::from_static("x-attachment-base-counter"),
            view.base_counter.to_string(),
        ),
    ];

    (StatusCode::OK, res_headers, bytes).into_response()
}

fn build_range_response(
    view: &AttachmentView,
    etag_val: String,
    bytes: Vec<u8>,
    start: u64,
    end: u64,
) -> Response {
    let range_length = bytes.len();
    let content_range = format!("bytes {}-{}/{}", start, end, view.padded_size);

    let res_headers = [
        (header::CONTENT_TYPE, "application/octet-stream".to_string()),
        (header::CONTENT_LENGTH, range_length.to_string()),
        (header::CONTENT_RANGE, content_range),
        (header::ACCEPT_RANGES, "bytes".to_string()),
        (
            header::CACHE_CONTROL,
            "private, max-age=86400, immutable".to_string(),
        ),
        (header::ETAG, etag_val),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        (
            HeaderName::from_static("x-attachment-content-type"),
            view.content_type.clone(),
        ),
        (
            HeaderName::from_static("x-attachment-chunk-size"),
            view.chunk_size.to_string(),
        ),
        (
            HeaderName::from_static("x-attachment-chunk-count"),
            view.chunk_count.to_string(),
        ),
        (
            HeaderName::from_static("x-attachment-plaintext-size"),
            view.plaintext_size.to_string(),
        ),
        (
            HeaderName::from_static("x-attachment-encrypted-size"),
            view.encrypted_size.to_string(),
        ),
        (
            HeaderName::from_static("x-attachment-nonce-prefix"),
            view.nonce_prefix.clone(),
        ),
        (
            HeaderName::from_static("x-attachment-base-counter"),
            view.base_counter.to_string(),
        ),
    ];

    (StatusCode::PARTIAL_CONTENT, res_headers, bytes).into_response()
}

#[utoipa::path(
    get,
    path = "/api/v1/attachments/{id}",
    tag = "Messaging",
    summary = "Download attachment",
    description = "Downloads attachment content. Supports HTTP Range requests and ETag validation (Server Spec v3.0.4 §8.6).",
    security(
        ("bearer_auth" = [])
    ),
    params(
        ("id" = String, Path, description = "Attachment ID"),
        ("Range" = Option<String>, Header, description = "HTTP Range header (e.g., bytes=0-1023)"),
        ("If-None-Match" = Option<String>, Header, description = "ETag validation header")
    ),
    responses(
        (status = 200, description = "Full attachment binary content", body = Vec<u8>, content_type = "application/octet-stream"),
        (status = 206, description = "Partial attachment binary content (Range request)", body = Vec<u8>, content_type = "application/octet-stream"),
        (status = 304, description = "Not modified (ETag matched)"),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden (caller cannot access attachment)", body = ErrorResponse),
        (status = 404, description = "Attachment not found", body = ErrorResponse),
        (status = 416, description = "Range not satisfiable")
    )
)]
pub async fn download(
    State(pool): State<SqlitePool>,
    State(storage): State<Arc<dyn Storage>>,
    AuthUser { user_id, .. }: AuthUser,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AttachmentRouteError> {
    let view = attachments::get_attachment(&pool, &id, &user_id).await?;

    let etag_val = format!("\"{}\"", id);
    if let Some(if_none_match) = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
    {
        if if_none_match.trim() == etag_val || if_none_match.trim() == id {
            return Ok((StatusCode::NOT_MODIFIED, [(header::ETAG, etag_val)]).into_response());
        }
    }

    let range_header = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let range = parse_range_header(range_header, view.padded_size as u64);

    match range {
        Ok(None) => {
            let (view, bytes) =
                attachments::read_attachment_bytes(&pool, storage.as_ref(), &id, &user_id).await?;
            Ok(build_full_response(&view, etag_val, bytes))
        }
        Ok(Some((start, end))) => {
            let (view, bytes) = attachments::read_attachment_range(
                &pool,
                storage.as_ref(),
                &id,
                &user_id,
                start,
                end,
            )
            .await?;
            Ok(build_range_response(&view, etag_val, bytes, start, end))
        }
        Err(_err) => {
            let content_range = format!("bytes */{}", view.padded_size);
            Ok((
                StatusCode::RANGE_NOT_SATISFIABLE,
                [
                    (header::CONTENT_RANGE, content_range),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                ],
            )
                .into_response())
        }
    }
}

#[derive(Deserialize, ToSchema)]
pub struct PresignRequest {
    #[serde(default)]
    pub expires_in_seconds: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub struct PresignResponse {
    pub url: String,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub expires_at: DateTime<Utc>,
}

#[utoipa::path(
    post,
    path = "/api/v1/attachments/{id}/presign",
    tag = "Messaging",
    summary = "Generate presigned GET URL for attachment",
    description = "Generates a temporary presigned download URL for S3/compatible storage backends (Server Spec v3.0.4 §8.6).",
    security(
        ("bearer_auth" = [])
    ),
    params(
        ("id" = String, Path, description = "Attachment ID")
    ),
    request_body = PresignRequest,
    responses(
        (status = 200, description = "Presigned URL generated successfully", body = PresignResponse),
        (status = 400, description = "Bad request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "Attachment not found", body = ErrorResponse),
        (status = 429, description = "Rate limit exceeded", body = ErrorResponse),
        (status = 501, description = "Presigning not supported for storage backend", body = ErrorResponse)
    )
)]
pub async fn presign(
    State(pool): State<SqlitePool>,
    State(storage): State<Arc<dyn Storage>>,
    State(config): State<Arc<Config>>,
    AuthUser { user_id, .. }: AuthUser,
    Path(id): Path<String>,
    req_res: Result<Json<PresignRequest>, axum::extract::rejection::JsonRejection>,
) -> Result<impl IntoResponse, AttachmentRouteError> {
    let req = match req_res {
        Ok(Json(req)) => req,
        Err(_) => return Err(AttachmentRouteError::InvalidExpiresIn),
    };

    // 1. Verify membership & fetch attachment
    let view = attachments::get_attachment(&pool, &id, &user_id).await?;

    // 2. Rate limit check
    let decision = rate_limit::check(
        &pool,
        &config.rate_limits,
        RateLimitKey::Presign {
            user_id: user_id.clone(),
        },
    )
    .await?;

    if !decision.allowed {
        return Err(AttachmentRouteError::RateLimited {
            reset_at: decision.reset_at,
        });
    }

    // 3. Compute TTL
    let default_ttl = config.s3_presign_ttl_seconds;
    let max_ttl = default_ttl * 2;
    let min_ttl = 30u64;

    let requested_ttl = req.expires_in_seconds.unwrap_or(default_ttl);
    let ttl = requested_ttl.clamp(min_ttl, max_ttl);

    // 4. Call storage.presign_get
    let presigned_opt = storage
        .presign_get(&view.storage_key(), ttl)
        .await
        .map_err(AttachmentError::Storage)?;

    let url = match presigned_opt {
        Some(url) => url,
        None => return Err(AttachmentRouteError::PresignNotSupported),
    };

    let expires_at = Utc::now() + chrono::Duration::seconds(ttl as i64);

    Ok(Json(PresignResponse { url, expires_at }))
}

#[utoipa::path(
    delete,
    path = "/api/v1/attachments/{id}",
    tag = "Messaging",
    summary = "Delete attachment",
    description = "Deletes an attachment from storage and database. Only the uploader can delete an attachment (Server Spec v3.0.4 §8.6).",
    security(
        ("bearer_auth" = [])
    ),
    params(
        ("id" = String, Path, description = "Attachment ID")
    ),
    responses(
        (status = 204, description = "Attachment deleted successfully"),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden (only the uploader can perform this action)", body = ErrorResponse),
        (status = 404, description = "Attachment not found", body = ErrorResponse)
    )
)]
pub async fn delete_attachment(
    State(pool): State<SqlitePool>,
    State(storage): State<Arc<dyn Storage>>,
    AuthUser { user_id, .. }: AuthUser,
    Path(id): Path<String>,
) -> Result<StatusCode, AttachmentRouteError> {
    attachments::delete_attachment(&pool, storage.as_ref(), &id, &user_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_effective_file_size_limit(
    pool: &SqlitePool,
    room_id: &str,
    config: &Config,
    hard_max: &ServerHardMax,
) -> Result<u64, AttachmentRouteError> {
    let room_limit: Option<Option<i64>> =
        sqlx::query_scalar("SELECT max_file_size_bytes FROM rooms WHERE id = ?")
            .bind(room_id)
            .fetch_optional(pool)
            .await
            .map_err(AttachmentError::from)?;

    let room_override = match room_limit {
        Some(opt) => opt,
        None => return Err(AttachmentRouteError::RoomNotFound),
    };

    let effective = limits::effective_file_size_limit(
        room_override,
        config.max_file_size_bytes as i64,
        hard_max.file_size_bytes,
    );

    Ok(effective as u64)
}

use crate::error::{ApiError, ErrorResponse};

#[derive(utoipa::ToSchema)]
pub struct RoomAttachmentUploadForm {
    #[schema(format = Binary, value_type = String)]
    pub file: Vec<u8>,
    pub claimed_id: String,
    pub plaintext_size: i64,
    pub encrypted_size: i64,
    pub chunk_size: i64,
    pub chunk_count: i64,
    pub nonce_prefix: String,
    pub base_counter: i64,
    pub content_type: Option<String>,
    pub uploader_client_id: Option<String>,
}

#[derive(utoipa::ToSchema)]
pub struct UserAvatarUploadForm {
    #[schema(format = Binary, value_type = String)]
    pub file: Vec<u8>,
    pub claimed_id: String,
    pub plaintext_size: i64,
    pub encrypted_size: i64,
    pub chunk_size: i64,
    pub chunk_count: i64,
    pub nonce_prefix: String,
    pub base_counter: i64,
    pub content_type: Option<String>,
    pub uploader_client_id: Option<String>,
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/avatar",
    tag = "User",
    summary = "Upload user avatar",
    description = "Uploads a user avatar image as a multipart/form-data payload (Server Spec v3.0.4 §8.2, §8.2.7).",
    security(
        ("bearer_auth" = [])
    ),
    request_body(
        content = UserAvatarUploadForm,
        content_type = "multipart/form-data",
        description = "Multipart avatar file and manifest metadata"
    ),
    responses(
        (status = 201, description = "Avatar uploaded successfully", body = AttachmentView),
        (status = 400, description = "Bad request / missing file or invalid manifest", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 413, description = "File too large", body = ErrorResponse),
        (status = 415, description = "Unsupported media type", body = ErrorResponse)
    )
)]
pub async fn upload_avatar(
    State(state): State<AppState>,
    AuthUser { user_id, .. }: AuthUser,
    headers: HeaderMap,
    body: axum::extract::Request,
) -> Result<impl IntoResponse, AttachmentRouteError> {
    let pool = &state.pool;
    let storage = state.storage.as_ref();
    let config = &state.config;
    let hard_max = &state.server_hard_max;
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    if !content_type.starts_with("multipart/form-data") {
        return Err(AttachmentRouteError::UnsupportedMediaType);
    }

    let effective_limit =
        get_effective_user_file_size_limit(pool, &user_id, config, hard_max).await?;

    let multipart = Multipart::from_request(body, &())
        .await
        .map_err(|_| AttachmentRouteError::MissingFile)?;

    let req = parse_multipart_strict_single_file(None, &user_id, multipart).await?;

    if req.data.len() as u64 > effective_limit {
        return Err(AttachmentRouteError::FileTooLarge {
            limit: effective_limit,
            received: req.data.len() as u64,
        });
    }

    let view = attachments::upload_attachment(pool, storage, config, req).await?;
    sqlx::query("UPDATE users SET avatar_file_id = ? WHERE id = ?")
        .bind(&view.id)
        .bind(&user_id)
        .execute(pool)
        .await
        .map_err(AttachmentError::from)?;
    crate::routes::users::publish_user_updated(pool, &state.publisher, &user_id).await;
    let res_headers = [(header::CACHE_CONTROL, "no-store".to_string())];
    Ok((StatusCode::CREATED, res_headers, Json(view)))
}

#[utoipa::path(
    delete,
    path = "/api/v1/users/me/avatar",
    tag = "User",
    summary = "Delete user avatar",
    description = "Removes the current user's avatar reference (Server Spec v3.0.4 §8.2.7). Idempotent.",
    security(
        ("bearer_auth" = [])
    ),
    responses(
        (status = 204, description = "Avatar removed successfully"),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    )
)]
pub async fn delete_avatar(
    State(state): State<AppState>,
    AuthUser { user_id, .. }: AuthUser,
) -> Result<Response, ApiError> {
    sqlx::query("UPDATE users SET avatar_file_id = NULL WHERE id = ?")
        .bind(&user_id)
        .execute(&state.pool)
        .await?;
    crate::routes::users::publish_user_updated(&state.pool, &state.publisher, &user_id).await;
    let mut res = StatusCode::NO_CONTENT.into_response();
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

pub(crate) async fn get_effective_user_file_size_limit(
    pool: &SqlitePool,
    user_id: &str,
    config: &Config,
    hard_max: &ServerHardMax,
) -> Result<u64, AttachmentRouteError> {
    let user_max_file_size: Option<i64> =
        sqlx::query_scalar("SELECT max_file_size_bytes FROM users WHERE id = ?")
            .bind(user_id)
            .fetch_optional(pool)
            .await
            .map_err(AttachmentError::from)?;

    let effective = limits::effective_file_size_limit(
        user_max_file_size,
        config.max_file_size_bytes as i64,
        hard_max.file_size_bytes,
    );

    Ok(effective as u64)
}

pub(crate) async fn parse_multipart_strict_single_file(
    room_id: Option<&str>,
    uploader_id: &str,
    mut multipart: Multipart,
) -> Result<UploadRequest, AttachmentRouteError> {
    let mut file_data: Option<Vec<u8>> = None;
    let mut file_count = 0;
    let mut claimed_id: Option<String> = None;
    let mut plaintext_size: Option<i64> = None;
    let mut encrypted_size: Option<i64> = None;
    let mut chunk_size: Option<i64> = None;
    let mut chunk_count: Option<i64> = None;
    let mut nonce_prefix: Option<String> = None;
    let mut base_counter: Option<i64> = None;
    let mut content_type: Option<String> = None;
    let mut uploader_client_id: Option<String> = None;

    while let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "file" => {
                file_count += 1;
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                file_data = Some(bytes.to_vec());
            }
            "claimed_id" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                claimed_id = Some(text);
            }
            "plaintext_size" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                plaintext_size = text.parse().ok();
            }
            "encrypted_size" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                encrypted_size = text.parse().ok();
            }
            "chunk_size" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                chunk_size = text.parse().ok();
            }
            "chunk_count" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                chunk_count = text.parse().ok();
            }
            "nonce_prefix" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                nonce_prefix = Some(text);
            }
            "base_counter" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                base_counter = text.parse().ok();
            }
            "content_type" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                content_type = Some(text);
            }
            "uploader_client_id" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                uploader_client_id = Some(text);
            }
            _ => {}
        }
    }

    if file_count != 1 {
        return Err(AttachmentRouteError::InvalidRequest(
            "exactly one file part is required".to_string(),
        ));
    }

    let data = file_data.ok_or(AttachmentRouteError::MissingFile)?;
    let claimed_id = claimed_id.ok_or(AttachmentRouteError::InvalidClaimedId)?;
    let plaintext_size = plaintext_size.ok_or_else(|| {
        AttachmentRouteError::InvalidManifest("missing plaintext_size".to_string())
    })?;
    let encrypted_size = encrypted_size.ok_or_else(|| {
        AttachmentRouteError::InvalidManifest("missing encrypted_size".to_string())
    })?;
    let chunk_size = chunk_size
        .ok_or_else(|| AttachmentRouteError::InvalidManifest("missing chunk_size".to_string()))?;
    let chunk_count = chunk_count
        .ok_or_else(|| AttachmentRouteError::InvalidManifest("missing chunk_count".to_string()))?;
    let nonce_prefix = nonce_prefix
        .ok_or_else(|| AttachmentRouteError::InvalidManifest("missing nonce_prefix".to_string()))?;
    let base_counter = base_counter
        .ok_or_else(|| AttachmentRouteError::InvalidManifest("missing base_counter".to_string()))?;

    Ok(UploadRequest {
        room_id: room_id.map(|s| s.to_string()),
        uploader_id: uploader_id.to_string(),
        uploader_client_id,
        content_type: content_type.unwrap_or_else(|| "application/octet-stream".to_string()),
        data,
        claimed_id,
        plaintext_size,
        encrypted_size,
        chunk_size,
        chunk_count,
        nonce_prefix,
        base_counter,
    })
}

async fn parse_multipart(
    room_id: Option<&str>,
    uploader_id: &str,
    mut multipart: Multipart,
) -> Result<UploadRequest, AttachmentRouteError> {
    let mut file_data: Option<Vec<u8>> = None;
    let mut claimed_id: Option<String> = None;
    let mut plaintext_size: Option<i64> = None;
    let mut encrypted_size: Option<i64> = None;
    let mut chunk_size: Option<i64> = None;
    let mut chunk_count: Option<i64> = None;
    let mut nonce_prefix: Option<String> = None;
    let mut base_counter: Option<i64> = None;
    let mut content_type: Option<String> = None;
    let mut uploader_client_id: Option<String> = None;

    while let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "file" => {
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                file_data = Some(bytes.to_vec());
            }
            "claimed_id" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                claimed_id = Some(text);
            }
            "plaintext_size" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                plaintext_size = text.parse().ok();
            }
            "encrypted_size" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                encrypted_size = text.parse().ok();
            }
            "chunk_size" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                chunk_size = text.parse().ok();
            }
            "chunk_count" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                chunk_count = text.parse().ok();
            }
            "nonce_prefix" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                nonce_prefix = Some(text);
            }
            "base_counter" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                base_counter = text.parse().ok();
            }
            "content_type" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                content_type = Some(text);
            }
            "uploader_client_id" => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| AttachmentRouteError::BadRequest(e.to_string()))?;
                uploader_client_id = Some(text);
            }
            _ => {}
        }
    }

    let data = file_data.ok_or(AttachmentRouteError::MissingFile)?;
    let claimed_id = claimed_id.ok_or(AttachmentRouteError::InvalidClaimedId)?;
    let plaintext_size = plaintext_size.ok_or_else(|| {
        AttachmentRouteError::InvalidManifest("missing plaintext_size".to_string())
    })?;
    let encrypted_size = encrypted_size.ok_or_else(|| {
        AttachmentRouteError::InvalidManifest("missing encrypted_size".to_string())
    })?;
    let chunk_size = chunk_size
        .ok_or_else(|| AttachmentRouteError::InvalidManifest("missing chunk_size".to_string()))?;
    let chunk_count = chunk_count
        .ok_or_else(|| AttachmentRouteError::InvalidManifest("missing chunk_count".to_string()))?;
    let nonce_prefix = nonce_prefix
        .ok_or_else(|| AttachmentRouteError::InvalidManifest("missing nonce_prefix".to_string()))?;
    let base_counter = base_counter
        .ok_or_else(|| AttachmentRouteError::InvalidManifest("missing base_counter".to_string()))?;

    Ok(UploadRequest {
        room_id: room_id.map(|s| s.to_string()),
        uploader_id: uploader_id.to_string(),
        uploader_client_id,
        content_type: content_type.unwrap_or_else(|| "application/octet-stream".to_string()),
        data,
        claimed_id,
        plaintext_size,
        encrypted_size,
        chunk_size,
        chunk_count,
        nonce_prefix,
        base_counter,
    })
}

fn parse_octet_stream(
    room_id: Option<&str>,
    uploader_id: &str,
    headers: &HeaderMap,
    data: Vec<u8>,
) -> Result<UploadRequest, AttachmentRouteError> {
    let get_header = |name: &str| -> Option<String> {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string())
    };

    let get_header_i64 =
        |name: &str| -> Option<i64> { get_header(name).and_then(|s| s.parse().ok()) };

    let claimed_id = get_header("X-Claimed-Id").ok_or(AttachmentRouteError::InvalidClaimedId)?;
    let plaintext_size = get_header_i64("X-Plaintext-Size").ok_or_else(|| {
        AttachmentRouteError::InvalidManifest("missing X-Plaintext-Size".to_string())
    })?;
    let encrypted_size = get_header_i64("X-Encrypted-Size").ok_or_else(|| {
        AttachmentRouteError::InvalidManifest("missing X-Encrypted-Size".to_string())
    })?;
    let chunk_size = get_header_i64("X-Chunk-Size")
        .ok_or_else(|| AttachmentRouteError::InvalidManifest("missing X-Chunk-Size".to_string()))?;
    let chunk_count = get_header_i64("X-Chunk-Count").ok_or_else(|| {
        AttachmentRouteError::InvalidManifest("missing X-Chunk-Count".to_string())
    })?;
    let nonce_prefix = get_header("X-Nonce-Prefix").ok_or_else(|| {
        AttachmentRouteError::InvalidManifest("missing X-Nonce-Prefix".to_string())
    })?;
    let base_counter = get_header_i64("X-Base-Counter").ok_or_else(|| {
        AttachmentRouteError::InvalidManifest("missing X-Base-Counter".to_string())
    })?;

    let content_type = get_header("X-Content-Type")
        .or_else(|| get_header("Content-Type"))
        .unwrap_or_else(|| "application/octet-stream".to_string());

    let uploader_client_id = get_header("X-Uploader-Client-Id");

    Ok(UploadRequest {
        room_id: room_id.map(|s| s.to_string()),
        uploader_id: uploader_id.to_string(),
        uploader_client_id,
        content_type,
        data,
        claimed_id,
        plaintext_size,
        encrypted_size,
        chunk_size,
        chunk_count,
        nonce_prefix,
        base_counter,
    })
}

#[derive(Debug, thiserror::Error)]
pub enum AttachmentRouteError {
    #[error("invalid request: {0}")]
    InvalidRequest(String),
    #[error("missing file")]
    MissingFile,
    #[error("invalid claimed_id")]
    InvalidClaimedId,
    #[error("invalid manifest: {0}")]
    InvalidManifest(String),
    #[error("bad request: {0}")]
    BadRequest(String),
    #[error("unsupported media type")]
    UnsupportedMediaType,
    #[error("room not found")]
    RoomNotFound,
    #[error("file too large: limit {limit}, received {received}")]
    FileTooLarge { limit: u64, received: u64 },
    #[error("invalid expires_in_seconds")]
    InvalidExpiresIn,
    #[error("presign not supported")]
    PresignNotSupported,
    #[error("rate limited")]
    RateLimited { reset_at: DateTime<Utc> },
    #[error("rate limit error: {0}")]
    RateLimit(#[from] RateLimitError),
    #[error("attachment error: {0}")]
    Attachment(#[from] AttachmentError),
}

impl IntoResponse for AttachmentRouteError {
    fn into_response(self) -> Response {
        match self {
            AttachmentRouteError::InvalidRequest(msg) => (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "invalid_request", "message": msg})),
            )
                .into_response(),
            AttachmentRouteError::MissingFile => (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "invalid_request", "message": "Field 'file' is required"})),
            )
                .into_response(),
            AttachmentRouteError::InvalidClaimedId => (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "invalid_claimed_id", "message": "Claimed ID must be a 64-character hex string"})),
            )
                .into_response(),
            AttachmentRouteError::InvalidManifest(reason) => (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": "invalid_manifest",
                    "message": format!("Invalid manifest: {}", reason),
                    "details": { "reason": reason }
                })),
            )
                .into_response(),
            AttachmentRouteError::BadRequest(msg) => (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "bad_request", "message": msg})),
            )
                .into_response(),
            AttachmentRouteError::UnsupportedMediaType => (
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                Json(json!({"error": "unsupported_media_type", "message": "Content-Type must be multipart/form-data or application/octet-stream"})),
            )
                .into_response(),
            AttachmentRouteError::RoomNotFound => (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "room_not_found", "message": "Room not found"})),
            )
                .into_response(),
            AttachmentRouteError::FileTooLarge { limit, received } => (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({
                    "error": "file_too_large",
                    "message": "File exceeds effective size limit",
                    "details": { "limit": limit, "received": received }
                })),
            )
                .into_response(),
            AttachmentRouteError::InvalidExpiresIn => (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "invalid_expires_in", "message": "Invalid expires_in_seconds"})),
            )
                .into_response(),
            AttachmentRouteError::PresignNotSupported => (
                StatusCode::NOT_IMPLEMENTED,
                Json(json!({"error": "presign_not_supported", "message": "Presigning not supported for this storage backend"})),
            )
                .into_response(),
            AttachmentRouteError::RateLimited { reset_at } => (
                StatusCode::TOO_MANY_REQUESTS,
                [("Retry-After", reset_at.timestamp().to_string())],
                Json(json!({
                    "error": "rate_limited",
                    "message": "Presign rate limit exceeded",
                    "details": { "reset_at": reset_at }
                })),
            )
                .into_response(),
            AttachmentRouteError::RateLimit(e) => {
                tracing::error!("Rate limit error in attachment route: {}", e);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"error": "internal", "message": "Internal server error"})),
                )
                    .into_response()
            }
            AttachmentRouteError::Attachment(err) => match err {
                AttachmentError::NotAMember | AttachmentError::RoomNotFound => (
                    StatusCode::NOT_FOUND,
                    Json(json!({"error": "room_not_found", "message": "Room not found"})),
                )
                    .into_response(),
                AttachmentError::HashMismatch { expected, computed } => (
                    StatusCode::BAD_REQUEST,
                    Json(json!({
                        "error": "hash_mismatch",
                        "message": "Computed hash does not match claimed_id",
                        "details": { "expected": expected, "computed": computed }
                    })),
                )
                    .into_response(),
                AttachmentError::InvalidBucketSize(received) => (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(json!({
                        "error": "invalid_bucket_size",
                        "message": "File size does not match any allowed bucket size",
                        "details": { "received": received }
                    })),
                )
                    .into_response(),
                AttachmentError::NotFound => (
                    StatusCode::NOT_FOUND,
                    Json(json!({"error": "attachment_not_found", "message": "Attachment not found"})),
                )
                    .into_response(),
                AttachmentError::Forbidden => (
                    StatusCode::FORBIDDEN,
                    Json(json!({"error": "forbidden", "message": "Only the uploader can perform this action"})),
                )
                    .into_response(),
                AttachmentError::AlreadyExists => (
                    StatusCode::CONFLICT,
                    Json(json!({"error": "id_conflict", "message": "Attachment ID conflict"})),
                )
                    .into_response(),
                AttachmentError::InvalidManifest(reason) => (
                    StatusCode::BAD_REQUEST,
                    Json(json!({
                        "error": "invalid_manifest",
                        "message": format!("Invalid manifest: {}", reason),
                        "details": { "reason": reason }
                    })),
                )
                    .into_response(),
                AttachmentError::RangeOutOfBounds { size } => (
                    StatusCode::RANGE_NOT_SATISFIABLE,
                    [
                        (header::CONTENT_RANGE, format!("bytes */{}", size)),
                        (header::ACCEPT_RANGES, "bytes".to_string()),
                    ],
                )
                    .into_response(),
                AttachmentError::InvalidRange { .. } => (
                    StatusCode::RANGE_NOT_SATISFIABLE,
                    [
                        (header::CONTENT_RANGE, "bytes */*".to_string()),
                        (header::ACCEPT_RANGES, "bytes".to_string()),
                    ],
                )
                    .into_response(),
                AttachmentError::PresignNotSupported => (
                    StatusCode::NOT_IMPLEMENTED,
                    Json(json!({
                        "error": "presign_not_supported",
                        "message": "Presigning not supported for this storage backend"
                    })),
                )
                    .into_response(),
                AttachmentError::Database(e) => {
                    tracing::error!("Database error in attachment route: {}", e);
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"error": "internal", "message": "Internal server error"})),
                    )
                        .into_response()
                }
                AttachmentError::Storage(e) => {
                    tracing::error!("Storage error in attachment route: {}", e);
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"error": "internal", "message": "Internal server error"})),
                    )
                        .into_response()
                }
            },
        }
    }
}
