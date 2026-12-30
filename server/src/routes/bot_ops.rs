use crate::auth::AuthUser;
use crate::bot::ops;
use crate::error::{ApiError, ErrorResponse};
use crate::permission_check::{ConfigEdit, RequirePermission};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use utoipa::{IntoParams, ToSchema};

#[derive(Debug, Deserialize, IntoParams)]
pub struct ActivityQuery {
    pub limit: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/{bot_id}/activity",
    tag = "Bot API",
    params(
        ("bot_id" = String, Path, description = "Bot ID"),
        ActivityQuery
    ),
    responses(
        (status = 200, description = "Activity metadata (no plaintext)"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn activity(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
    Query(query): Query<ActivityQuery>,
) -> Result<Json<Value>, ApiError> {
    let is_admin = crate::roles::user_has_permission(&state.pool, &auth.user_id, "*")
        .await
        .unwrap_or(false);
    let items = ops::list_activity(
        &state.pool,
        &bot_id,
        &auth.user_id,
        is_admin,
        query.limit.unwrap_or(100),
    )
    .await?;
    Ok(Json(json!({ "activity": items })))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/{bot_id}/health",
    tag = "Bot API",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses(
        (status = 200, description = "Bot health metadata"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn health(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let is_admin = crate::roles::user_has_permission(&state.pool, &auth.user_id, "*")
        .await
        .unwrap_or(false);
    Ok(Json(
        ops::bot_health(&state.pool, &bot_id, &auth.user_id, is_admin).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/admin/bots",
    tag = "Bot Admin",
    responses(
        (status = 200, description = "All bots metadata"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn admin_list_bots(
    State(state): State<AppState>,
    _: RequirePermission<ConfigEdit>,
) -> Result<Json<Value>, ApiError> {
    let bots = ops::admin_list_bots(&state.pool).await?;
    Ok(Json(json!({ "bots": bots })))
}

#[utoipa::path(
    get,
    path = "/api/v1/admin/bots/kill-switch",
    tag = "Bot Admin",
    responses(
        (status = 200, description = "Kill switch status")
    ),
    security(("bearer_auth" = []))
)]
pub async fn admin_get_kill_switch(
    State(state): State<AppState>,
    _: RequirePermission<ConfigEdit>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({
        "disabled": ops::kill_switch_status(&state.pool).await?
    })))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct KillSwitchRequest {
    pub disabled: bool,
}

#[utoipa::path(
    post,
    path = "/api/v1/admin/bots/kill-switch",
    tag = "Bot Admin",
    request_body = KillSwitchRequest,
    responses(
        (status = 200, description = "Kill switch updated")
    ),
    security(("bearer_auth" = []))
)]
pub async fn admin_set_kill_switch(
    State(state): State<AppState>,
    auth: AuthUser,
    _: RequirePermission<ConfigEdit>,
    Json(req): Json<KillSwitchRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        ops::set_kill_switch(&state, &auth.user_id, req.disabled).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/admin/bots/{bot_id}",
    tag = "Bot Admin",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses(
        (status = 200, description = "Bot metadata (no private keys/state)"),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn admin_get_bot(
    State(state): State<AppState>,
    _: RequirePermission<ConfigEdit>,
    Path(bot_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(ops::admin_bot_metadata(&state.pool, &bot_id).await?))
}

#[derive(Debug, Default, Deserialize, ToSchema)]
pub struct BotActionRequest {
    pub reason: Option<String>,
}

#[utoipa::path(
    post,
    path = "/api/v1/admin/bots/{bot_id}/disable",
    tag = "Bot Admin",
    params(("bot_id" = String, Path, description = "Bot ID")),
    request_body = BotActionRequest,
    responses((status = 200, description = "Bot disabled")),
    security(("bearer_auth" = []))
)]
pub async fn admin_disable_bot(
    State(state): State<AppState>,
    auth: AuthUser,
    _: RequirePermission<ConfigEdit>,
    Path(bot_id): Path<String>,
    Json(req): Json<BotActionRequest>,
) -> Result<Json<Value>, ApiError> {
    ops::admin_disable_bot(&state, &auth.user_id, &bot_id, req.reason).await?;
    Ok(Json(json!({ "ok": true })))
}

#[utoipa::path(
    post,
    path = "/api/v1/admin/bots/{bot_id}/enable",
    tag = "Bot Admin",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses((status = 200, description = "Bot enabled")),
    security(("bearer_auth" = []))
)]
pub async fn admin_enable_bot(
    State(state): State<AppState>,
    auth: AuthUser,
    _: RequirePermission<ConfigEdit>,
    Path(bot_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    ops::admin_enable_bot(&state, &auth.user_id, &bot_id).await?;
    Ok(Json(json!({ "ok": true })))
}

#[utoipa::path(
    post,
    path = "/api/v1/admin/bots/{bot_id}/suspend",
    tag = "Bot Admin",
    params(("bot_id" = String, Path, description = "Bot ID")),
    request_body = BotActionRequest,
    responses((status = 200, description = "Bot suspended")),
    security(("bearer_auth" = []))
)]
pub async fn admin_suspend_bot(
    State(state): State<AppState>,
    auth: AuthUser,
    _: RequirePermission<ConfigEdit>,
    Path(bot_id): Path<String>,
    Json(req): Json<BotActionRequest>,
) -> Result<Json<Value>, ApiError> {
    ops::admin_suspend_bot(&state, &auth.user_id, &bot_id, req.reason).await?;
    Ok(Json(json!({ "ok": true })))
}

#[utoipa::path(
    post,
    path = "/api/v1/admin/bots/{bot_id}/revoke",
    tag = "Bot Admin",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses((status = 200, description = "Bot credentials revoked")),
    security(("bearer_auth" = []))
)]
pub async fn admin_revoke_bot(
    State(state): State<AppState>,
    auth: AuthUser,
    _: RequirePermission<ConfigEdit>,
    Path(bot_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    ops::admin_revoke_bot(&state, &auth.user_id, &bot_id).await?;
    Ok(Json(json!({ "ok": true })))
}

#[utoipa::path(
    delete,
    path = "/api/v1/admin/bots/{bot_id}",
    tag = "Bot Admin",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses((status = 204, description = "Bot and capsule removed")),
    security(("bearer_auth" = []))
)]
pub async fn admin_remove_bot(
    State(state): State<AppState>,
    auth: AuthUser,
    _: RequirePermission<ConfigEdit>,
    Path(bot_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    ops::admin_remove_bot(&state, &auth.user_id, &bot_id).await?;
    Ok(StatusCode::NO_CONTENT)
}
