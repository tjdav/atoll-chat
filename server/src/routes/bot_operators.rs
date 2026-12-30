use crate::auth::AuthUser;
use crate::bot::auth::BotAuth;
use crate::bot::operators::{
    self, EnqueueOperatorRequest, OperatorBotView, OperatorQueueEntryView, OperatorView,
    RespondOperatorQueueRequest,
};
use crate::error::{ApiError, ErrorResponse};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use utoipa::{IntoParams, ToSchema};

#[derive(Debug, Deserialize, ToSchema)]
pub struct BindOperatorRequest {
    pub user_id: String,
}

async fn require_bot_owner(state: &AppState, bot_id: &str, user_id: &str) -> Result<(), ApiError> {
    let owner: Option<String> =
        sqlx::query_scalar("SELECT owner_user_id FROM bot_identities WHERE id = ?")
            .bind(bot_id)
            .fetch_optional(&state.pool)
            .await?;
    match owner.as_deref() {
        Some(o) if o == user_id => Ok(()),
        Some(_) => Err(ApiError::Forbidden("not_bot_owner".to_string())),
        None => Err(ApiError::NotFound("bot_not_found".to_string())),
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/operator-bots",
    tag = "Bot Operators",
    responses(
        (status = 200, description = "Bots where the user is a bound operator", body = Vec<OperatorBotView>),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_my_operator_bots(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<Vec<OperatorBotView>>, ApiError> {
    Ok(Json(
        operators::list_operator_bots(&state.pool, &auth.user_id).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/{bot_id}/operators",
    tag = "Bot Operators",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses(
        (status = 200, description = "Bound operators", body = Vec<OperatorView>),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_operators(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
) -> Result<Json<Vec<OperatorView>>, ApiError> {
    require_bot_owner(&state, &bot_id, &auth.user_id).await?;
    Ok(Json(operators::list_operators(&state.pool, &bot_id).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/{bot_id}/operators",
    tag = "Bot Operators",
    params(("bot_id" = String, Path, description = "Bot ID")),
    request_body = BindOperatorRequest,
    responses(
        (status = 201, description = "Operator bound", body = OperatorView),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bind_operator(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
    Json(req): Json<BindOperatorRequest>,
) -> Result<(StatusCode, Json<OperatorView>), ApiError> {
    let view = operators::bind_operator(&state.pool, &bot_id, &auth.user_id, &req.user_id).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[utoipa::path(
    delete,
    path = "/api/v1/bots/{bot_id}/operators/{user_id}",
    tag = "Bot Operators",
    params(
        ("bot_id" = String, Path, description = "Bot ID"),
        ("user_id" = String, Path, description = "Operator user ID")
    ),
    responses(
        (status = 204, description = "Operator unbound"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn unbind_operator(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((bot_id, user_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    operators::unbind_operator(&state.pool, &bot_id, &auth.user_id, &user_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/operator-queue",
    tag = "Bot API",
    request_body = EnqueueOperatorRequest,
    responses(
        (status = 201, description = "Queue entry created", body = OperatorQueueEntryView),
        (status = 400, description = "Invalid wraps", body = ErrorResponse),
        (status = 403, description = "Missing capability", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn enqueue(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<EnqueueOperatorRequest>,
) -> Result<(StatusCode, Json<OperatorQueueEntryView>), ApiError> {
    let view = operators::enqueue(&state, &auth.bot_id, req).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct QueueQuery {
    pub status: Option<String>,
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/{bot_id}/operator-queue",
    tag = "Bot Operators",
    params(
        ("bot_id" = String, Path, description = "Bot ID"),
        QueueQuery
    ),
    responses(
        (status = 200, description = "Operator queue entries", body = Vec<OperatorQueueEntryView>),
        (status = 403, description = "Not an operator", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_queue(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
    Query(query): Query<QueueQuery>,
) -> Result<Json<Vec<OperatorQueueEntryView>>, ApiError> {
    Ok(Json(
        operators::list_queue(
            &state.pool,
            &bot_id,
            &auth.user_id,
            query.status.as_deref(),
        )
        .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/{bot_id}/operator-queue/{request_id}",
    tag = "Bot Operators",
    params(
        ("bot_id" = String, Path, description = "Bot ID"),
        ("request_id" = String, Path, description = "Queue request ID")
    ),
    responses(
        (status = 200, description = "Queue entry detail", body = OperatorQueueEntryView),
        (status = 403, description = "Not an operator", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_queue_entry(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((bot_id, request_id)): Path<(String, String)>,
) -> Result<Json<OperatorQueueEntryView>, ApiError> {
    Ok(Json(
        operators::get_queue_entry(&state.pool, &bot_id, &request_id, &auth.user_id).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/{bot_id}/operator-queue/{request_id}/respond",
    tag = "Bot Operators",
    params(
        ("bot_id" = String, Path, description = "Bot ID"),
        ("request_id" = String, Path, description = "Queue request ID")
    ),
    request_body = RespondOperatorQueueRequest,
    responses(
        (status = 200, description = "Response recorded (first response wins)", body = OperatorQueueEntryView),
        (status = 409, description = "Already answered", body = ErrorResponse),
        (status = 410, description = "Expired", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn respond(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((bot_id, request_id)): Path<(String, String)>,
    Json(req): Json<RespondOperatorQueueRequest>,
) -> Result<Json<OperatorQueueEntryView>, ApiError> {
    Ok(Json(
        operators::respond(&state, &bot_id, &request_id, &auth.user_id, req).await?,
    ))
}
