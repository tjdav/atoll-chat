use crate::auth::AuthUser;
use crate::bot::auth::BotAuth;
use crate::bot::commands::{
    self, BotMeView, CommandView, EventsResponse, InvokeCommandRequest,
    SubmitCommandResultRequest,
};
use crate::bot::failures::{self, ReportEventOutcomeRequest};
use crate::error::{ApiError, ErrorResponse};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use utoipa::{IntoParams, ToSchema};

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{room_id}/bot-commands",
    tag = "Bot Commands",
    params(("room_id" = String, Path, description = "Room ID")),
    request_body = InvokeCommandRequest,
    responses(
        (status = 201, description = "Durable command created", body = CommandView),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Missing grant capability", body = ErrorResponse),
        (status = 404, description = "Bot not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn invoke_command(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
    Json(req): Json<InvokeCommandRequest>,
) -> Result<(StatusCode, Json<CommandView>), ApiError> {
    let view = commands::invoke_command(&state, &auth.user_id, &room_id, req).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{room_id}/bot-commands/{command_id}/cancel",
    tag = "Bot Commands",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("command_id" = String, Path, description = "Command ID")
    ),
    responses(
        (status = 200, description = "Cancelled command", body = CommandView),
        (status = 404, description = "Not found", body = ErrorResponse),
        (status = 409, description = "Already delivered/completed", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn cancel_command(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, command_id)): Path<(String, String)>,
) -> Result<Json<CommandView>, ApiError> {
    Ok(Json(
        commands::cancel_user_command(&state, &auth.user_id, &room_id, &command_id).await?,
    ))
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListCommandsQuery {
    pub room_id: Option<String>,
    pub status: Option<String>,
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/commands",
    tag = "Bot Commands",
    params(ListCommandsQuery),
    responses(
        (status = 200, description = "Invoked commands", body = Vec<CommandView>),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_user_commands(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(query): Query<ListCommandsQuery>,
) -> Result<Json<Vec<CommandView>>, ApiError> {
    Ok(Json(
        commands::list_user_commands(
            &state,
            &auth.user_id,
            query.room_id.as_deref(),
            query.status.as_deref(),
        )
        .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/commands/{command_id}",
    tag = "Bot Commands",
    params(("command_id" = String, Path, description = "Command ID")),
    responses(
        (status = 200, description = "Command state and encrypted result", body = CommandView),
        (status = 403, description = "Not invoker", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_user_command(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(command_id): Path<String>,
) -> Result<Json<CommandView>, ApiError> {
    Ok(Json(
        commands::get_user_command(&state, &auth.user_id, &command_id).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/commands/{command_id}/ack",
    tag = "Bot Commands",
    params(("command_id" = String, Path, description = "Command ID")),
    responses(
        (status = 200, description = "Result acknowledged", body = CommandView),
        (status = 403, description = "Not invoker", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn ack_user_command(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(command_id): Path<String>,
) -> Result<Json<CommandView>, ApiError> {
    Ok(Json(
        commands::ack_user_command_result(&state, &auth.user_id, &command_id).await?,
    ))
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct EventsQuery {
    pub since_seq: Option<i64>,
    pub limit: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/events",
    tag = "Bot API",
    params(EventsQuery),
    responses(
        (status = 200, description = "Durable signed event log", body = EventsResponse),
        (status = 400, description = "Invalid cursor", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_bot_events(
    State(state): State<AppState>,
    auth: BotAuth,
    Query(query): Query<EventsQuery>,
) -> Result<Json<EventsResponse>, ApiError> {
    let since = query.since_seq.unwrap_or(0);
    let limit = query.limit.unwrap_or(100);
    Ok(Json(
        commands::read_bot_events(&state, &auth.bot_id, since, limit).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/sync",
    tag = "Bot API",
    params(EventsQuery),
    responses(
        (status = 200, description = "Durable event sync alias", body = EventsResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn sync_bot_events(
    State(state): State<AppState>,
    auth: BotAuth,
    Query(query): Query<EventsQuery>,
) -> Result<Json<EventsResponse>, ApiError> {
    let since = query.since_seq.unwrap_or(0);
    let limit = query.limit.unwrap_or(100);
    Ok(Json(
        commands::read_bot_events(&state, &auth.bot_id, since, limit).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/events/outcome",
    tag = "Bot API",
    request_body = ReportEventOutcomeRequest,
    responses(
        (status = 200, description = "Event outcome recorded; durable failures and auto-suspend policy applied"),
        (status = 400, description = "Invalid outcome request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Bot suspended or disabled", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn report_event_outcome(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<ReportEventOutcomeRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        failures::report_event_outcome(&state, &auth.bot_id, req).await?,
    ))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct AckEventsRequest {
    pub seq: i64,
}

#[derive(Debug, serde::Serialize, ToSchema)]
pub struct AckEventsResponse {
    pub acked_seq: i64,
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/events/ack",
    tag = "Bot API",
    request_body = AckEventsRequest,
    responses(
        (status = 200, description = "Cursor advanced", body = AckEventsResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn ack_bot_events(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<AckEventsRequest>,
) -> Result<Json<AckEventsResponse>, ApiError> {
    let acked = commands::ack_bot_events(&state, &auth.bot_id, req.seq).await?;
    Ok(Json(AckEventsResponse { acked_seq: acked }))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/commands/{command_id}/ack",
    tag = "Bot API",
    params(("command_id" = String, Path, description = "Command ID")),
    responses(
        (status = 200, description = "Command acknowledged", body = CommandView),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 409, description = "Command not active", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn ack_bot_command(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(command_id): Path<String>,
) -> Result<Json<CommandView>, ApiError> {
    Ok(Json(
        commands::bot_ack_command(&state, &auth.bot_id, &command_id).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/commands/{command_id}/result",
    tag = "Bot API",
    params(("command_id" = String, Path, description = "Command ID")),
    request_body = SubmitCommandResultRequest,
    responses(
        (status = 200, description = "Result stored", body = CommandView),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 409, description = "Result already submitted", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn submit_bot_command_result(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(command_id): Path<String>,
    Json(req): Json<SubmitCommandResultRequest>,
) -> Result<Json<CommandView>, ApiError> {
    Ok(Json(
        commands::bot_submit_command_result(&state, &auth.bot_id, &command_id, req).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me",
    tag = "Bot API",
    responses(
        (status = 200, description = "Bot identity, declarations and grants", body = BotMeView),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bot_me(
    State(state): State<AppState>,
    auth: BotAuth,
) -> Result<Json<BotMeView>, ApiError> {
    Ok(Json(commands::bot_me(&state, &auth.bot_id).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/tokens/rotate",
    tag = "Bot API",
    responses(
        (status = 200, description = "Rotated bot credential (returned once)"),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn rotate_bot_token(
    State(state): State<AppState>,
    auth: BotAuth,
) -> Result<Json<serde_json::Value>, ApiError> {
    let token = crate::bot::auth::create_bot_credential(&state.pool, &auth.bot_id, "rotated")
        .await?;
    sqlx::query(
        "UPDATE bot_credentials SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND revoked_at IS NULL",
    )
    .bind(&auth.credential_id)
    .execute(&state.pool)
    .await?;
    let _ = crate::bot::util::audit(
        &state.pool,
        Some(&auth.owner_user_id),
        "bot.token.rotate",
        "bot",
        Some(&auth.bot_id),
        Some(serde_json::json!({ "credentialId": auth.credential_id })),
    )
    .await;
    Ok(Json(serde_json::json!({ "bot_token": token })))
}
