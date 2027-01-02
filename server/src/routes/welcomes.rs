use axum::{
    extract::{Path, State},
    Json,
};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Serialize;
use utoipa::ToSchema;

use crate::{
    auth::AuthUser,
    error::{ApiError, ErrorResponse},
    welcomes::{self, WelcomeError, WelcomeView},
    AppState,
};

#[derive(Debug, Serialize, ToSchema)]
pub struct WelcomesListResponse {
    pub welcomes: Vec<WelcomeView>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct WelcomeDetailResponse {
    pub id: String,
    pub room_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipient_user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipient_bot_id: Option<String>,
    /// Alias for `recipient_bot_id` on bot-targeted welcomes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    pub recipient_client_id: String,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub consumed: bool,
    /// Base64url encoded binary MLS Welcome message (§8.7.2, §7.5)
    #[schema(value_type = String, format = Binary)]
    pub welcome_data: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ConsumeWelcomeResponse {
    pub id: String,
    pub room_id: String,
    pub consumed: bool,
}

#[utoipa::path(
    get,
    path = "/api/v1/welcomes",
    tag = "Welcomes",
    summary = "List pending MLS Welcomes (§8.7.1)",
    description = "Returns pending unconsumed MLS Welcome messages for the authenticated user (§8.7.1).",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "List of pending MLS Welcomes", body = WelcomesListResponse),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    )
)]
pub async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<WelcomesListResponse>, ApiError> {
    let welcomes = welcomes::list_pending(&state.pool, &auth.user_id)
        .await
        .map_err(|e| match e {
            WelcomeError::Database(err) => ApiError::Internal(err.into()),
            _ => ApiError::BadRequest("invalid_request".to_string()),
        })?;

    Ok(Json(WelcomesListResponse { welcomes }))
}

#[utoipa::path(
    get,
    path = "/api/v1/welcomes/{id}",
    tag = "Welcomes",
    summary = "Get MLS Welcome detail (§8.7.2)",
    description = "Fetches a specific MLS Welcome message for the recipient user (§8.7.2). Returns welcome_data as a base64url encoded binary string.",
    security(("bearer_auth" = [])),
    params(
        ("id" = String, Path, description = "Welcome ID")
    ),
    responses(
        (status = 200, description = "Welcome detail with binary welcome_data", body = WelcomeDetailResponse),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "Welcome not found", body = ErrorResponse)
    )
)]
pub async fn get(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<WelcomeDetailResponse>, ApiError> {
    let (view, data_bytes) = welcomes::get_welcome_data(&state.pool, &auth.user_id, &id)
        .await
        .map_err(|e| match e {
            WelcomeError::NotFound => ApiError::NotFound("welcome_not_found".to_string()),
            WelcomeError::Database(err) => ApiError::Internal(err.into()),
            _ => ApiError::BadRequest("invalid_request".to_string()),
        })?;

    let welcome_data_b64 = BASE64.encode(data_bytes);

    Ok(Json(WelcomeDetailResponse {
        id: view.id,
        room_id: view.room_id,
        recipient_user_id: view.recipient_user_id,
        recipient_bot_id: view.recipient_bot_id.clone(),
        bot_id: view.bot_id,
        recipient_client_id: view.recipient_client_id,
        created_at: view.created_at,
        consumed: view.consumed,
        welcome_data: welcome_data_b64,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/welcomes/{id}/consume",
    tag = "Welcomes",
    summary = "Consume an MLS Welcome (§8.7.1, §7.5)",
    description = "Marks an MLS Welcome message as consumed by the recipient (§8.7.1, §7.5).",
    security(("bearer_auth" = [])),
    params(
        ("id" = String, Path, description = "Welcome ID")
    ),
    responses(
        (status = 200, description = "Welcome marked as consumed", body = ConsumeWelcomeResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "Welcome not found", body = ErrorResponse),
        (status = 409, description = "Welcome already consumed", body = ErrorResponse)
    )
)]
pub async fn consume(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<ConsumeWelcomeResponse>, ApiError> {
    let view = welcomes::consume_welcome(&state.pool, &auth.user_id, &id)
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
