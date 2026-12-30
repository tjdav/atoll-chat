use crate::bot::auth::BotAuth;
use crate::bot::sessions;
use crate::error::{ApiError, ErrorResponse};
use crate::routes::room_sessions::SessionListResponse;
use crate::sessions::{
    CreateRoomSessionRequest, JoinResponse, ListRoomSessionsQuery, RoomSessionView,
};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use utoipa::ToSchema;

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/rooms/{room_id}/sessions",
    tag = "Bot Sessions",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ListRoomSessionsQuery
    ),
    responses(
        (status = 200, description = "Room sessions visible to the bot", body = SessionListResponse),
        (status = 403, description = "Missing manage_sessions capability", body = ErrorResponse),
        (status = 404, description = "Room not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(room_id): Path<String>,
    Query(query): Query<ListRoomSessionsQuery>,
) -> Result<Json<SessionListResponse>, ApiError> {
    let sessions = sessions::list_sessions(&state, &auth.bot_id, &room_id, query).await?;
    Ok(Json(SessionListResponse { sessions }))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/rooms/{room_id}/sessions",
    tag = "Bot Sessions",
    params(("room_id" = String, Path, description = "Room ID")),
    request_body = CreateRoomSessionRequest,
    responses(
        (status = 201, description = "Room session created", body = RoomSessionView),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 403, description = "Missing manage_sessions capability", body = ErrorResponse),
        (status = 404, description = "Room not found", body = ErrorResponse),
        (status = 409, description = "Session limit reached", body = ErrorResponse),
        (status = 501, description = "Sessions disabled", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn create(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(room_id): Path<String>,
    Json(req): Json<CreateRoomSessionRequest>,
) -> Result<(StatusCode, Json<RoomSessionView>), ApiError> {
    let view =
        sessions::create_session(&state, &auth.bot_id, &auth.owner_user_id, &room_id, req).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[derive(Debug, Default, serde::Deserialize, ToSchema)]
pub struct BotSessionActionRequest {}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/rooms/{room_id}/sessions/{session_id}/join",
    tag = "Bot Sessions",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("session_id" = String, Path, description = "Session ID")
    ),
    request_body = BotSessionActionRequest,
    responses(
        (status = 200, description = "Joined session", body = JoinResponse),
        (status = 403, description = "Missing manage_sessions capability", body = ErrorResponse),
        (status = 404, description = "Room or session not found", body = ErrorResponse),
        (status = 409, description = "Session full", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn join(
    State(state): State<AppState>,
    auth: BotAuth,
    Path((room_id, session_id)): Path<(String, String)>,
    Json(_req): Json<BotSessionActionRequest>,
) -> Result<Json<JoinResponse>, ApiError> {
    Ok(Json(
        sessions::join_session(&state, &auth.bot_id, &room_id, &session_id).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/rooms/{room_id}/sessions/{session_id}/leave",
    tag = "Bot Sessions",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("session_id" = String, Path, description = "Session ID")
    ),
    request_body = BotSessionActionRequest,
    responses(
        (status = 204, description = "Left session"),
        (status = 403, description = "Missing manage_sessions capability", body = ErrorResponse),
        (status = 404, description = "Room or session not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn leave(
    State(state): State<AppState>,
    auth: BotAuth,
    Path((room_id, session_id)): Path<(String, String)>,
    Json(_req): Json<BotSessionActionRequest>,
) -> Result<StatusCode, ApiError> {
    sessions::leave_session(&state, &auth.bot_id, &room_id, &session_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    delete,
    path = "/api/v1/bots/me/rooms/{room_id}/sessions/{session_id}",
    tag = "Bot Sessions",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("session_id" = String, Path, description = "Session ID")
    ),
    responses(
        (status = 204, description = "Session closed"),
        (status = 403, description = "Missing manage_sessions capability", body = ErrorResponse),
        (status = 404, description = "Room or session not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn close(
    State(state): State<AppState>,
    auth: BotAuth,
    Path((room_id, session_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    sessions::close_session(
        &state,
        &auth.bot_id,
        &auth.owner_user_id,
        &room_id,
        &session_id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
