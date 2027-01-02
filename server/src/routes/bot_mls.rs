use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::{IntoParams, ToSchema};

use crate::auth::AuthUser;
use crate::bot::auth::BotAuth;
use crate::bot::mls;
use crate::error::{ApiError, ErrorResponse};
use crate::key_packages::{self, UnconsumedCount, UploadedKeyPackage};
use crate::limits;
use crate::routes::key_packages::{
    DeleteKeyPackagesRequest, DeleteKeyPackagesResponse, UploadKeyPackagesRequest,
    UploadKeyPackagesResponse,
};
use crate::routes::welcomes::{
    ConsumeWelcomeResponse, WelcomeDetailResponse, WelcomesListResponse,
};
use crate::welcomes::{self, WelcomeError};
use crate::AppState;

const SERVER_MAX_KEYPACKAGES_PER_DEVICE: i64 = 50;

fn require_mls_enabled(state: &AppState) -> Result<(), ApiError> {
    if !state.config.bot.mls_content_enabled {
        return Err(ApiError::Forbidden("mls_content_disabled".to_string()));
    }
    Ok(())
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/keypackages",
    tag = "Bot MLS",
    summary = "Upload the bot MLS KeyPackages",
    description = "Uploads binary MLS KeyPackages for the authenticated bot's stable CoreCrypto client id (`bot-{bot_id}`).",
    security(("bearer_auth" = [])),
    request_body = UploadKeyPackagesRequest,
    responses(
        (status = 201, description = "KeyPackages uploaded", body = UploadKeyPackagesResponse),
        (status = 400, description = "Invalid client ID, cipher suite, or package data", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "MLS content disabled", body = ErrorResponse),
        (status = 409, description = "Per-device limit reached", body = ErrorResponse)
    )
)]
pub async fn upload_key_packages(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(payload): Json<UploadKeyPackagesRequest>,
) -> Result<(StatusCode, Json<UploadKeyPackagesResponse>), ApiError> {
    require_mls_enabled(&state)?;
    if payload.packages.is_empty() {
        return Err(ApiError::BadRequest("empty_batch".into()));
    }
    if payload.packages.len() > 50 {
        return Err(ApiError::BadRequest("batch_size_exceeded".into()));
    }
    let expected_client = mls::bot_client_id(&auth.bot_id);
    let mut packages = Vec::with_capacity(payload.packages.len());
    for item in payload.packages {
        let cid = item.client_id.trim();
        if cid != expected_client {
            return Err(ApiError::BadRequest("invalid_client_id".into()));
        }
        if !(1..=255).contains(&item.cipher_suite) {
            return Err(ApiError::BadRequest("invalid_cipher_suite".into()));
        }
        let decoded = STANDARD
            .decode(&item.key_package_data)
            .map_err(|_| ApiError::BadRequest("invalid_key_package_data".into()))?;
        if decoded.is_empty() || decoded.len() > 65536 {
            return Err(ApiError::BadRequest("invalid_key_package_data".into()));
        }
        packages.push(UploadedKeyPackage {
            client_id: expected_client.clone(),
            cipher_suite: item.cipher_suite,
            key_package_data: decoded,
            is_last_resort: item.is_last_resort,
        });
    }

    let effective_limits = limits::get_limits(&state.pool, &state.server_hard_max).await?;
    let per_device_limit = effective_limits
        .keypackages_per_device
        .min(SERVER_MAX_KEYPACKAGES_PER_DEVICE);
    let uploaded = key_packages::upload_bot_key_packages(
        &state.pool,
        &auth.bot_id,
        packages,
        per_device_limit,
    )
    .await?;
    if let Err(e) = mls::on_bot_key_package_uploaded(&state.pool, &auth.bot_id).await {
        tracing::warn!(error = ?e, bot_id = %auth.bot_id, "bot key package reconciliation failed");
    }
    let count = key_packages::count_unconsumed_bot(&state.pool, &auth.bot_id).await?;
    Ok((
        StatusCode::CREATED,
        Json(UploadKeyPackagesResponse {
            uploaded: uploaded.len(),
            unconsumed_count: count.total,
        }),
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/keypackages/count",
    tag = "Bot MLS",
    summary = "Get unconsumed bot MLS KeyPackage count",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Unconsumed KeyPackages count", body = UnconsumedCount),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "MLS content disabled", body = ErrorResponse)
    )
)]
pub async fn count_key_packages(
    State(state): State<AppState>,
    auth: BotAuth,
) -> Result<Json<UnconsumedCount>, ApiError> {
    require_mls_enabled(&state)?;
    Ok(Json(
        key_packages::count_unconsumed_bot(&state.pool, &auth.bot_id).await?,
    ))
}

#[utoipa::path(
    delete,
    path = "/api/v1/bots/me/keypackages",
    tag = "Bot MLS",
    summary = "Delete unconsumed bot MLS KeyPackages",
    security(("bearer_auth" = [])),
    request_body = DeleteKeyPackagesRequest,
    responses(
        (status = 200, description = "KeyPackages deleted", body = DeleteKeyPackagesResponse),
        (status = 400, description = "Invalid client ID or cutoff", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "MLS content disabled", body = ErrorResponse)
    )
)]
pub async fn delete_key_packages(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(payload): Json<DeleteKeyPackagesRequest>,
) -> Result<Json<DeleteKeyPackagesResponse>, ApiError> {
    require_mls_enabled(&state)?;
    let expected_client = mls::bot_client_id(&auth.bot_id);
    if payload.client_id.trim() != expected_client {
        return Err(ApiError::BadRequest("invalid_client_id".into()));
    }
    let before = match payload.before.as_deref() {
        Some(value) if !value.trim().is_empty() => Some(
            chrono::DateTime::parse_from_rfc3339(value.trim())
                .map_err(|_| ApiError::BadRequest("invalid_before".into()))?
                .with_timezone(&chrono::Utc),
        ),
        _ => None,
    };
    let deleted = key_packages::delete_unconsumed_bot(
        &state.pool,
        &auth.bot_id,
        &expected_client,
        before,
    )
    .await?;
    Ok(Json(DeleteKeyPackagesResponse { deleted }))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/welcomes",
    tag = "Bot MLS",
    summary = "List pending MLS Welcomes for the bot",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "List of pending bot MLS Welcomes", body = WelcomesListResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "MLS content disabled", body = ErrorResponse)
    )
)]
pub async fn list_welcomes(
    State(state): State<AppState>,
    auth: BotAuth,
) -> Result<Json<WelcomesListResponse>, ApiError> {
    require_mls_enabled(&state)?;
    let welcomes = welcomes::list_pending_bot(&state.pool, &auth.bot_id)
        .await
        .map_err(|e| match e {
            WelcomeError::Database(err) => ApiError::Internal(err.into()),
            _ => ApiError::BadRequest("invalid_request".to_string()),
        })?;
    Ok(Json(WelcomesListResponse { welcomes }))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/welcomes/{id}",
    tag = "Bot MLS",
    summary = "Get MLS Welcome detail for the bot",
    security(("bearer_auth" = [])),
    params(("id" = String, Path, description = "Welcome ID")),
    responses(
        (status = 200, description = "Welcome detail with binary welcome_data", body = WelcomeDetailResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "MLS content disabled", body = ErrorResponse),
        (status = 404, description = "Welcome not found", body = ErrorResponse)
    )
)]
pub async fn get_welcome(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(id): Path<String>,
) -> Result<Json<WelcomeDetailResponse>, ApiError> {
    require_mls_enabled(&state)?;
    let (view, data_bytes) = welcomes::get_bot_welcome_data(&state.pool, &auth.bot_id, &id)
        .await
        .map_err(|e| match e {
            WelcomeError::NotFound => ApiError::NotFound("welcome_not_found".to_string()),
            WelcomeError::Database(err) => ApiError::Internal(err.into()),
            _ => ApiError::BadRequest("invalid_request".to_string()),
        })?;
    Ok(Json(WelcomeDetailResponse {
        id: view.id,
        room_id: view.room_id,
        recipient_user_id: view.recipient_user_id,
        recipient_bot_id: view.recipient_bot_id.clone(),
        bot_id: view.bot_id,
        recipient_client_id: view.recipient_client_id,
        created_at: view.created_at,
        consumed: view.consumed,
        welcome_data: STANDARD.encode(data_bytes),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/welcomes/{id}/consume",
    tag = "Bot MLS",
    summary = "Consume an MLS Welcome and mark the bot joined",
    security(("bearer_auth" = [])),
    params(("id" = String, Path, description = "Welcome ID")),
    responses(
        (status = 200, description = "Welcome marked as consumed", body = ConsumeWelcomeResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "MLS content disabled", body = ErrorResponse),
        (status = 404, description = "Welcome not found", body = ErrorResponse),
        (status = 409, description = "Welcome already consumed", body = ErrorResponse)
    )
)]
pub async fn consume_welcome(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(id): Path<String>,
) -> Result<Json<ConsumeWelcomeResponse>, ApiError> {
    require_mls_enabled(&state)?;
    let view = welcomes::consume_bot_welcome(&state.pool, &auth.bot_id, &id)
        .await
        .map_err(|e| match e {
            WelcomeError::NotFound => ApiError::NotFound("welcome_not_found".to_string()),
            WelcomeError::AlreadyConsumed => ApiError::Conflict("already_consumed".to_string()),
            WelcomeError::Database(err) => ApiError::Internal(err.into()),
        })?;
    Ok(Json(ConsumeWelcomeResponse {
        id: view.id,
        room_id: view.room_id,
        consumed: view.consumed,
    }))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BotSelfRepairRequest {
    /// Optional bounded diagnostic reason surfaced in health.
    pub reason: Option<String>,
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/rooms/{room_id}/mls/self-repair",
    tag = "Bot MLS",
    summary = "Queue a repair pending-add for the bot",
    security(("bearer_auth" = [])),
    params(("room_id" = String, Path, description = "Room ID")),
    request_body = BotSelfRepairRequest,
    responses(
        (status = 200, description = "Repair pending add queued", body = mls::BotSelfRepairResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Missing read_content or MLS content disabled", body = ErrorResponse),
        (status = 409, description = "No unconsumed key package available", body = ErrorResponse)
    )
)]
pub async fn self_repair(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(room_id): Path<String>,
    Json(payload): Json<BotSelfRepairRequest>,
) -> Result<Json<mls::BotSelfRepairResponse>, ApiError> {
    require_mls_enabled(&state)?;
    if let Some(reason) = payload.reason.as_deref() {
        if reason.len() > 512 {
            return Err(ApiError::BadRequest("reason_too_long".to_string()));
        }
    }
    let outcome = mls::self_repair_bot(
        &state.pool,
        &room_id,
        &auth.bot_id,
        payload.reason.as_deref(),
    )
    .await?;
    let channel = format!("private-room-{}", room_id);
    let event_payload = json!({
        "room_id": room_id,
        "target_bot_id": auth.bot_id,
        "bot_id": auth.bot_id,
        "client_ids": [mls::bot_client_id(&auth.bot_id)],
        "repair": true,
    });
    if let Err(e) = state
        .publisher
        .publish(&channel, "mls.add_pending", event_payload)
        .await
    {
        tracing::warn!(error = ?e, channel = %channel, "sockudo publish failed for bot mls.add_pending");
    }
    Ok(Json(outcome))
}

#[derive(Debug, Deserialize, IntoParams, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct BotContentQuery {
    /// Opaque message ID cursor returned as `next_cursor`.
    pub after: Option<String>,
    #[schema(minimum = 1, maximum = 500)]
    pub limit: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/rooms/{room_id}/content",
    tag = "Bot MLS",
    summary = "Fetch decryptable MLS content stream in epoch/seq order",
    description = "Returns ciphertext metadata for application messages and MLS commits after the cursor (or after the bot's successful MLS join when no cursor is supplied). Deleted, edited and self-authored messages are excluded.",
    security(("bearer_auth" = [])),
    params(
        ("room_id" = String, Path, description = "Room ID"),
        BotContentQuery
    ),
    responses(
        (status = 200, description = "Ordered content stream", body = mls::BotContentStreamResponse),
        (status = 400, description = "Invalid cursor", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Missing read_content or MLS content disabled", body = ErrorResponse),
        (status = 409, description = "Bot has not joined the room MLS group", body = ErrorResponse)
    )
)]
pub async fn content_stream(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(room_id): Path<String>,
    Query(query): Query<BotContentQuery>,
) -> Result<Json<mls::BotContentStreamResponse>, ApiError> {
    if let Some(limit) = query.limit {
        if !(1..=500).contains(&limit) {
            return Err(ApiError::BadRequest("invalid_limit".to_string()));
        }
    }
    let response = mls::content_stream(
        &state,
        &auth.bot_id,
        &room_id,
        query.after.as_deref(),
        query.limit.unwrap_or(100),
    )
    .await?;
    Ok(Json(response))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UploadBotWelcomeRequest {
    /// Base64-encoded binary MLS Welcome commit envelope.
    #[schema(value_type = String, format = Binary)]
    pub welcome_data: String,
    /// Bot's stable MLS client id (`bot-{bot_id}`); validated when present.
    pub client_id: Option<String>,
    /// Optional pending-add ID this Welcome satisfies.
    pub pending_add_id: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct UploadBotWelcomeResponse {
    pub welcome_id: String,
    pub room_id: String,
    pub bot_id: String,
    pub recipient_client_id: String,
    pub pending_add_id: Option<String>,
    pub mls_state: String,
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{id}/bots/{bot_id}/welcome",
    tag = "Bot MLS",
    summary = "Store an MLS Welcome for a room bot",
    description = "Called by a human MLS group member after committing an Add for the bot. Extends the human member-welcome flow with a bot target.",
    security(("bearer_auth" = [])),
    params(
        ("id" = String, Path, description = "Room ID"),
        ("bot_id" = String, Path, description = "Bot ID")
    ),
    request_body = UploadBotWelcomeRequest,
    responses(
        (status = 201, description = "Bot Welcome stored", body = UploadBotWelcomeResponse),
        (status = 400, description = "Invalid welcome data or client ID", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Not permitted or bot not granted", body = ErrorResponse),
        (status = 404, description = "Room, bot or pending add not found", body = ErrorResponse),
        (status = 409, description = "Pending add already consumed", body = ErrorResponse)
    )
)]
pub async fn upload_bot_welcome(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, bot_id)): Path<(String, String)>,
    Json(payload): Json<UploadBotWelcomeRequest>,
) -> Result<(StatusCode, Json<UploadBotWelcomeResponse>), ApiError> {
    require_mls_enabled(&state)?;
    let welcome_bytes = STANDARD
        .decode(payload.welcome_data.trim())
        .map_err(|_| ApiError::BadRequest("invalid_welcome_data".to_string()))?;
    let outcome = mls::submit_bot_welcome(
        &state.pool,
        &room_id,
        &auth.user_id,
        &bot_id,
        &welcome_bytes,
        payload.client_id.as_deref(),
        payload.pending_add_id.as_deref(),
    )
    .await?;
    let channel = format!("private-room-{}", room_id);
    let event_payload = json!({
        "room_id": room_id,
        "target_bot_id": bot_id,
        "bot_id": bot_id,
        "recipient_client_id": outcome.recipient_client_id,
        "mls_state": outcome.mls_state,
    });
    if let Err(e) = state
        .publisher
        .publish(&channel, "mls.welcome_ready", event_payload)
        .await
    {
        tracing::warn!(error = ?e, channel = %channel, "sockudo publish failed for bot mls.welcome_ready");
    }
    Ok((
        StatusCode::CREATED,
        Json(UploadBotWelcomeResponse {
            welcome_id: outcome.welcome_id,
            room_id: outcome.room_id,
            bot_id: outcome.bot_id,
            recipient_client_id: outcome.recipient_client_id,
            pending_add_id: outcome.pending_add_id,
            mls_state: outcome.mls_state,
        }),
    ))
}
