use crate::bot::auth::BotAuth;
use crate::bot::webhooks::{self, WebhookView};
use crate::error::{ApiError, ErrorResponse};
use crate::AppState;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use utoipa::{IntoParams, ToSchema};

#[derive(Debug, Deserialize, ToSchema)]
pub struct ProvisionWebhookRequest {
    pub secret_setting_key: Option<String>,
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/webhooks",
    tag = "Bot API",
    responses(
        (status = 200, description = "Webhooks", body = Vec<WebhookView>)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list(
    State(state): State<AppState>,
    auth: BotAuth,
) -> Result<Json<Vec<WebhookView>>, ApiError> {
    Ok(Json(webhooks::list_webhooks(&state, &auth.bot_id).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/webhooks",
    tag = "Bot API",
    request_body = ProvisionWebhookRequest,
    responses(
        (status = 201, description = "Webhook provisioned (secret returned once)", body = WebhookView),
        (status = 403, description = "Missing capability", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn provision(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<ProvisionWebhookRequest>,
) -> Result<(axum::http::StatusCode, Json<WebhookView>), ApiError> {
    let view = webhooks::provision_webhook(&state, &auth.bot_id, req.secret_setting_key).await?;
    Ok((axum::http::StatusCode::CREATED, Json(view)))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/webhooks/{hook_id}/rotate-secret",
    tag = "Bot API",
    params(("hook_id" = String, Path, description = "Webhook ID")),
    responses(
        (status = 200, description = "Secret rotated (new secret returned once)", body = WebhookView),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn rotate_secret(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(hook_id): Path<String>,
) -> Result<Json<WebhookView>, ApiError> {
    Ok(Json(
        webhooks::rotate_webhook_secret(&state, &auth.bot_id, &hook_id).await?,
    ))
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct WebhookIngressQuery {
    pub room_id: Option<String>,
}

#[utoipa::path(
    post,
    path = "/api/v1/webhooks/bot/{hook_id}",
    tag = "Bot Webhooks",
    params(
        ("hook_id" = String, Path, description = "Unguessable webhook ID"),
        WebhookIngressQuery
    ),
    responses(
        (status = 202, description = "Webhook accepted"),
        (status = 401, description = "Invalid HMAC signature", body = ErrorResponse),
        (status = 404, description = "Unknown hook", body = ErrorResponse),
        (status = 409, description = "Duplicate request", body = ErrorResponse),
        (status = 429, description = "Rate limited", body = ErrorResponse)
    )
)]
pub async fn ingress(
    State(state): State<AppState>,
    Path(hook_id): Path<String>,
    Query(query): Query<WebhookIngressQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(axum::http::StatusCode, Json<Value>), ApiError> {
    let request_id = headers
        .get("x-atoll-webhook-request-id")
        .or_else(|| headers.get("x-request-id"))
        .and_then(|v| v.to_str().ok());
    let signature = headers
        .get("x-atoll-webhook-signature")
        .or_else(|| headers.get("x-hub-signature-256"))
        .and_then(|v| v.to_str().ok());
    let result = webhooks::receive_webhook(
        &state,
        &hook_id,
        request_id,
        signature,
        query.room_id.as_deref(),
        &body,
    )
    .await?;
    Ok((axum::http::StatusCode::ACCEPTED, Json(result)))
}
