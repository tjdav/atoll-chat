use crate::bot::attachments::{self as bot_attachments, BotUploadAttachmentRequest};
use crate::bot::auth::BotAuth;
use crate::attachments::AttachmentView;
use crate::bot::messages::{
    self, BotHistoryMessage, BotMessageResponse, BotReactionRequest, DeleteBotMessageRequest,
    EditBotMessageRequest, PostBotMessageRequest, SendBotUserMessageRequest, UserMessageView,
};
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
    path = "/api/v1/bots/me/rooms/{room_id}/attachments",
    tag = "Bot Messaging",
    params(("room_id" = String, Path, description = "Room ID")),
    request_body = BotUploadAttachmentRequest,
    responses(
        (status = 201, description = "Encrypted bot attachment stored", body = AttachmentView),
        (status = 400, description = "Invalid manifest or ciphertext", body = ErrorResponse),
        (status = 403, description = "Missing post_attachment/post_message capability", body = ErrorResponse),
        (status = 404, description = "Room not found", body = ErrorResponse),
        (status = 413, description = "File exceeds effective room limit", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn upload_attachment(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(room_id): Path<String>,
    Json(req): Json<BotUploadAttachmentRequest>,
) -> Result<(StatusCode, Json<AttachmentView>), ApiError> {
    let view = bot_attachments::upload_attachment(&state, &auth, &room_id, req).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{room_id}/bot-messages",
    tag = "Bot Messaging",
    params(("room_id" = String, Path, description = "Room ID")),
    request_body = PostBotMessageRequest,
    responses(
        (status = 201, description = "Bot message posted", body = BotMessageResponse),
        (status = 403, description = "Missing capability or invalid signature", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn post_message(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(room_id): Path<String>,
    Json(req): Json<PostBotMessageRequest>,
) -> Result<(StatusCode, Json<BotMessageResponse>), ApiError> {
    Ok((
        StatusCode::CREATED,
        Json(messages::post_bot_message(&state, &auth, &room_id, req).await?),
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{room_id}/bot-messages/{message_id}/reactions",
    tag = "Bot Messaging",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("message_id" = String, Path, description = "Message ID")
    ),
    request_body = BotReactionRequest,
    responses(
        (status = 200, description = "Reaction added"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn add_reaction(
    State(state): State<AppState>,
    auth: BotAuth,
    Path((room_id, message_id)): Path<(String, String)>,
    Json(req): Json<BotReactionRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        messages::add_bot_reaction(&state, &auth, &room_id, &message_id, req).await?,
    ))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RemoveBotReactionRequest {
    pub reaction: String,
    pub signature: String,
}

#[utoipa::path(
    delete,
    path = "/api/v1/rooms/{room_id}/bot-messages/{message_id}/reactions",
    tag = "Bot Messaging",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("message_id" = String, Path, description = "Message ID")
    ),
    request_body = RemoveBotReactionRequest,
    responses(
        (status = 204, description = "Reaction removed"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn remove_reaction(
    State(state): State<AppState>,
    auth: BotAuth,
    Path((room_id, message_id)): Path<(String, String)>,
    Json(req): Json<RemoveBotReactionRequest>,
) -> Result<StatusCode, ApiError> {
    messages::remove_bot_reaction(
        &state,
        &auth,
        &room_id,
        &message_id,
        &req.reaction,
        &req.signature,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    patch,
    path = "/api/v1/rooms/{room_id}/bot-messages/{message_id}",
    tag = "Bot Messaging",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("message_id" = String, Path, description = "Message ID")
    ),
    request_body = EditBotMessageRequest,
    responses(
        (status = 200, description = "Message edited"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn edit_message(
    State(state): State<AppState>,
    auth: BotAuth,
    Path((room_id, message_id)): Path<(String, String)>,
    Json(req): Json<EditBotMessageRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        messages::edit_bot_message(&state, &auth, &room_id, &message_id, req).await?,
    ))
}

#[utoipa::path(
    delete,
    path = "/api/v1/rooms/{room_id}/bot-messages/{message_id}",
    tag = "Bot Messaging",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("message_id" = String, Path, description = "Message ID")
    ),
    request_body = DeleteBotMessageRequest,
    responses(
        (status = 200, description = "Message deleted"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn delete_message(
    State(state): State<AppState>,
    auth: BotAuth,
    Path((room_id, message_id)): Path<(String, String)>,
    Json(req): Json<DeleteBotMessageRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        messages::delete_bot_message(&state, &auth, &room_id, &message_id, &req.signature).await?,
    ))
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct BotHistoryQuery {
    pub before: Option<String>,
    pub after: Option<String>,
    pub limit: Option<i64>,
    pub epoch: Option<i64>,
    pub sender_id: Option<String>,
    pub sender_type: Option<String>,
    pub content_type: Option<String>,
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/rooms/{room_id}/messages",
    tag = "Bot Messaging",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        BotHistoryQuery
    ),
    responses(
        (status = 200, description = "Grant-time filtered ciphertext history", body = Vec<BotHistoryMessage>),
        (status = 403, description = "Missing read_content/read_history", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn history(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(room_id): Path<String>,
    Query(query): Query<BotHistoryQuery>,
) -> Result<Json<Vec<BotHistoryMessage>>, ApiError> {
    Ok(Json(
        messages::bot_room_history(
            &state,
            &auth,
            &room_id,
            messages::BotHistoryFilters {
                before: query.before.as_deref(),
                after: query.after.as_deref(),
                epoch: query.epoch,
                sender_id: query.sender_id.as_deref(),
                sender_type: query.sender_type.as_deref(),
                content_type: query.content_type.as_deref(),
            },
            query.limit.unwrap_or(50),
        )
        .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/messages",
    tag = "Bot Messaging",
    request_body = SendBotUserMessageRequest,
    responses(
        (status = 201, description = "Encrypted user message stored", body = UserMessageView),
        (status = 403, description = "Target not permitted", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn send_user_message(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<SendBotUserMessageRequest>,
) -> Result<(StatusCode, Json<UserMessageView>), ApiError> {
    Ok((
        StatusCode::CREATED,
        Json(messages::send_bot_user_message(&state, &auth, req).await?),
    ))
}
