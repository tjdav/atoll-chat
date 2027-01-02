use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::{IntoParams, ToSchema};

use crate::{
    audit,
    auth::AuthUser,
    config_ops, devices,
    error::{ApiError, ErrorResponse},
    limits,
    rate_limit::{self, RateLimitKey},
    room_messages::{
        self, DeleteRequest, EditRequest, ListMessagesQuery, ListMessagesResult,
        MessageContentType, MessageCursor, RoomMessageError, RoomMessageView, SubmitOutcome,
        SubmitRequest, SubmitResult,
    },
    AppState,
};

const MAX_CIPHERTEXT_BYTES: usize = 1024 * 1024; // 1 MB
/// Inline encrypted payloads in realtime events so receivers skip the HTTP
/// ciphertext fetch; larger messages fall back to that fetch.
const MAX_INLINE_REALTIME_CIPHERTEXT_BYTES: usize = 64 * 1024;

#[derive(Debug, Deserialize, ToSchema)]
pub struct SubmitMessageRequest {
    pub sender_client_id: String,
    pub epoch: i64,
    pub content_type: String,
    /// Message ciphertext envelope (base64url unpadded). See §6.4.
    #[schema(value_type = String, format = Binary)]
    pub ciphertext: String,
    pub transcript_hash: Option<String>,
    pub reply_to: Option<String>,
    pub target_user_ids: Option<Vec<String>>,
    /// Random client id binding the encrypted preview to this send.
    #[serde(default)]
    pub notification_preview_id: Option<String>,
    /// Per-subscription encrypted message notification previews.
    #[serde(default)]
    pub notification_previews: std::collections::HashMap<String, String>,
    /// Control messages (e.g. encrypted profile updates) suppress push delivery.
    #[serde(default)]
    pub silent: Option<bool>,
    /// Optional client-generated idempotency key for one logical message.
    #[serde(default)]
    pub client_message_id: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct EditMessageRequest {
    /// Updated message ciphertext, base64url encoded
    #[schema(value_type = Option<String>, format = Binary)]
    pub ciphertext: Option<String>,
    pub content_type: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct ListQuery {
    pub since_epoch: Option<i64>,
    pub since_seq: Option<i64>,
    pub limit: Option<i64>,
    /// Bot history cursors (opaque message ID).
    pub before: Option<String>,
    pub epoch: Option<i64>,
}

/// Accepts either a user session (existing message thread API) or a bot credential
/// (bot-spec-v1 §5.5 grant-time filtered opaque history).
pub enum RoomMessageReader {
    User(AuthUser),
    Bot(crate::bot::auth::BotAuth),
}

impl axum::extract::FromRequestParts<crate::AppState> for RoomMessageReader {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        state: &crate::AppState,
    ) -> Result<Self, Self::Rejection> {
        if let Ok(bot) = crate::bot::auth::BotAuth::from_request_parts(parts, state).await {
            return Ok(RoomMessageReader::Bot(bot));
        }
        match AuthUser::from_request_parts(parts, state).await {
            Ok(user) => Ok(RoomMessageReader::User(user)),
            Err(resp) if resp.status() == StatusCode::UNAUTHORIZED => {
                Err(ApiError::Unauthorized("unauthorized".to_string()))
            }
            Err(_) => Err(ApiError::Internal(anyhow::anyhow!("auth failed"))),
        }
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct EpochResponse {
    pub epoch: i64,
    pub sequence: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct MessageCiphertextResponse {
    pub id: String,
    /// Message ciphertext bytes (base64url encoded).
    #[schema(value_type = String, format = Binary)]
    pub ciphertext: String,
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{id}/messages",
    tag = "Messaging",
    params(
        ("id" = String, Path, description = "Room ID")
    ),
    request_body = SubmitMessageRequest,
    responses(
        (status = 201, description = "Message submitted successfully", body = RoomMessageView),
        (status = 400, description = "Invalid request or ciphertext too large", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden (not a member)", body = ErrorResponse),
        (status = 404, description = "Room not found", body = ErrorResponse),
        (status = 409, description = "Whisper limit reached", body = ErrorResponse),
    ),
    security(("bearer_auth" = []))
)]
pub async fn submit(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(payload): Json<SubmitMessageRequest>,
) -> Result<Response, ApiError> {
    // 1. Validate sender_client_id belongs to auth user
    let user_devices = devices::list_devices(&state.pool, &auth.user_id).await?;
    if !user_devices
        .iter()
        .any(|d| d.client_id == payload.sender_client_id)
    {
        return Err(ApiError::BadRequest("unknown_client_id".to_string()));
    }

    // 2. Validate epoch
    if payload.epoch < 0 {
        return Err(ApiError::BadRequest("invalid_epoch".to_string()));
    }

    // 2b. Validate optional client message idempotency key.
    if let Some(ref client_message_id) = payload.client_message_id {
        if client_message_id.is_empty()
            || client_message_id.len() > 128
            || !client_message_id.bytes().all(|b| (0x21..=0x7e).contains(&b))
        {
            return Err(ApiError::BadRequest(
                "invalid_client_message_id".to_string(),
            ));
        }
    }

    // 3. Validate content_type
    let content_type = match payload.content_type.as_str() {
        "application" => MessageContentType::Application,
        "commit" => MessageContentType::Commit,
        "proposal" => MessageContentType::Proposal,
        _ => return Err(ApiError::BadRequest("invalid_content_type".to_string())),
    };

    // 4. Validate ciphertext base64 & size (1 byte to 1MB)
    let ciphertext_bytes = BASE64
        .decode(payload.ciphertext.trim())
        .map_err(|_| ApiError::BadRequest("invalid_ciphertext_base64".to_string()))?;

    if ciphertext_bytes.is_empty() || ciphertext_bytes.len() > MAX_CIPHERTEXT_BYTES {
        return Err(ApiError::BadRequest(
            "invalid_ciphertext_length".to_string(),
        ));
    }
    let ciphertext_b64 = BASE64.encode(&ciphertext_bytes);
    let inline_ciphertext = (ciphertext_b64.len() <= MAX_INLINE_REALTIME_CIPHERTEXT_BYTES)
        .then_some(ciphertext_b64);

    // 5. Validate target_user_ids if present
    let target_user_ids = if let Some(ref targets) = payload.target_user_ids {
        if targets.is_empty() {
            return Err(ApiError::BadRequest("invalid_target_user_ids".to_string()));
        }

        let instance_limits = limits::get_limits(&state.pool, &state.server_hard_max).await?;
        let cap = instance_limits.room_size as usize;
        if targets.len() > cap {
            return Err(ApiError::BadRequest(
                "target_user_ids_too_large".to_string(),
            ));
        }

        let member_rows: Vec<(String,)> =
            sqlx::query_as("SELECT user_id FROM room_members WHERE room_id = ?")
                .bind(&id)
                .fetch_all(&state.pool)
                .await?;

        let member_set: std::collections::HashSet<String> =
            member_rows.into_iter().map(|(u,)| u).collect();

        let mut deduped: Vec<String> = Vec::new();
        for target_id in targets {
            if !member_set.contains(target_id) {
                return Err(ApiError::BadRequest("target_not_in_room".to_string()));
            }
            if !deduped.contains(target_id) {
                deduped.push(target_id.clone());
            }
        }
        Some(deduped)
    } else {
        None
    };

    // 6. Validate transcript_hash if provided. It is optional for commits:
    // CoreCrypto does not expose the confirmed transcript hash, and the
    // server cannot verify it anyway (it holds no group keys). The epoch
    // check remains authoritative.
    let transcript_hash_bytes = match content_type {
        MessageContentType::Commit => match payload.transcript_hash.as_deref() {
            Some(th_str) => {
                let bytes = BASE64.decode(th_str.trim()).map_err(|_| {
                    ApiError::BadRequest("invalid_transcript_hash_base64".to_string())
                })?;
                if bytes.len() != 32 {
                    return Err(ApiError::BadRequest(
                        "invalid_transcript_hash_length".to_string(),
                    ));
                }
                Some(bytes)
            }
            None => None,
        },
        _ => None,
    };

    if let Some(ref preview_id) = payload.notification_preview_id {
        if preview_id.is_empty() || preview_id.len() > 128 {
            return Err(ApiError::BadRequest("invalid_notification_preview_id".to_string()));
        }
    }
    if payload.notification_previews.len() > 500
        || payload
            .notification_previews
            .values()
            .any(|v| v.is_empty() || v.len() > 8192)
    {
        return Err(ApiError::BadRequest("invalid_notification_previews".to_string()));
    }
    if !payload.notification_previews.is_empty() && payload.notification_preview_id.is_none() {
        return Err(ApiError::BadRequest("missing_notification_preview_id".to_string()));
    }
    let notification_preview_id = payload.notification_preview_id.clone();
    let notification_previews = payload.notification_previews.clone();

    let req = SubmitRequest {
        room_id: id.clone(),
        sender_user_id: auth.user_id.clone(),
        sender_client_id: payload.sender_client_id.clone(),
        epoch: payload.epoch,
        content_type,
        ciphertext: ciphertext_bytes,
        transcript_hash: transcript_hash_bytes,
        reply_to: payload.reply_to.clone(),
        target_user_ids,
        client_message_id: payload.client_message_id.clone(),
    };

    let SubmitResult { outcome, replayed } =
        room_messages::submit_message(&state.pool, req).await?;

    if !replayed {
    // Publish event after commit
    let room_channel = format!("private-room-{}", id);
    match &outcome {
        SubmitOutcome::Application {
            message_id,
            epoch,
            seq,
            reply_to,
            target_user_ids,
            created_at,
        } => {
            crate::bot::mls::spawn_content_wakeups(
                &state,
                crate::bot::mls::RoomContentWakeup {
                    room_id: id.clone(),
                    message_id: message_id.clone(),
                    epoch: *epoch,
                    seq: *seq,
                    content_type: "application".to_string(),
                    sender_type: "user".to_string(),
                    sender_user_id: Some(auth.user_id.clone()),
                    sender_bot_id: None,
                    created_at: created_at.to_rfc3339(),
                },
            );
            let is_whisper = target_user_ids.as_ref().is_some_and(|t| !t.is_empty());

            if is_whisper {
                let whisper_targets = target_user_ids.as_ref().unwrap();
                let mut recipients: Vec<String> = Vec::new();
                for target_id in whisper_targets {
                    if !recipients.contains(target_id) {
                        recipients.push(target_id.clone());
                    }
                }
                if !recipients.contains(&auth.user_id) {
                    recipients.push(auth.user_id.clone());
                }

                let mut msg_payload = json!({
                    "id": message_id,
                    "room_id": id,
                    "sender_type": "user",
                    "sender_id": auth.user_id,
                    "sender_client_id": payload.sender_client_id,
                    "epoch": epoch,
                    "seq": seq,
                    "content_type": content_type.as_str(),
                    "reply_to": reply_to,
                    "target_user_ids": whisper_targets,
                    "created_at": created_at.to_rfc3339(),
                });
                if let Some(ciphertext) = inline_ciphertext.clone() {
                    msg_payload["ciphertext"] = json!(ciphertext);
                }

                for recipient_id in recipients {
                    let user_channel = format!("private-user-{}", recipient_id);
                    if let Err(e) = state
                        .publisher
                        .publish(&user_channel, "message.new", msg_payload.clone())
                        .await
                    {
                        tracing::warn!(error = %e, channel = %user_channel, "sockudo whisper publish failed");
                    }
                }
            } else {
                let mut msg_payload = json!({
                    "id": message_id,
                    "room_id": id,
                    "sender_type": "user",
                    "sender_id": auth.user_id,
                    "sender_client_id": payload.sender_client_id,
                    "epoch": epoch,
                    "seq": seq,
                    "content_type": content_type.as_str(),
                    "reply_to": reply_to,
                    "created_at": created_at.to_rfc3339(),
                });
                if let Some(ciphertext) = inline_ciphertext.clone() {
                    msg_payload["ciphertext"] = json!(ciphertext);
                }
                if let Err(e) = state
                    .publisher
                    .publish(&room_channel, "message.new", msg_payload)
                    .await
                {
                    tracing::warn!(error = %e, channel = %room_channel, "sockudo publish failed");
                }
            }

            if state.config.push_delivery_enabled && !payload.silent.unwrap_or(false) {
                if let Some(ref delivery) = state.push_delivery {
                    let delivery = delivery.clone();
                    let room_id = id.clone();
                    let sender_id = auth.user_id.clone();
                    tokio::spawn(async move {
                        delivery
                            .dispatch_message_notification_with_previews(
                                &room_id,
                                &sender_id,
                                notification_preview_id.as_deref(),
                                &notification_previews,
                            )
                            .await;
                    });
                }
            }
        }
        SubmitOutcome::Commit {
            message_id,
            new_epoch,
            created_at,
            ..
        } => {
            // A commit row is stored under the epoch it was submitted against
            // (the pre-commit epoch); epoch.updated carries new_epoch. Keep the
            // realtime message.new payload aligned with GET /messages so
            // receivers can apply the commit at their local epoch.
            let commit_epoch = new_epoch - 1;
            let mut msg_payload = json!({
                "id": message_id,
                "room_id": id,
                "sender_type": "user",
                "sender_id": auth.user_id,
                "sender_client_id": payload.sender_client_id,
                "epoch": commit_epoch,
                "seq": 0,
                "content_type": "commit",
                "reply_to": serde_json::Value::Null,
                "created_at": created_at.to_rfc3339(),
            });
            if let Some(ciphertext) = inline_ciphertext.clone() {
                msg_payload["ciphertext"] = json!(ciphertext);
            }
            if let Err(e) = state
                .publisher
                .publish(&room_channel, "message.new", msg_payload)
                .await
            {
                tracing::warn!(error = %e, channel = %room_channel, "sockudo publish failed");
            }

            let epoch_payload = json!({
                "room_id": id,
                "epoch": new_epoch,
                "sequence": 0,
            });
            if let Err(e) = state
                .publisher
                .publish(&room_channel, "epoch.updated", epoch_payload)
                .await
            {
                tracing::warn!(error = %e, channel = %room_channel, "sockudo publish failed");
            }
        }
    }
    }

    let mut response = (StatusCode::CREATED, Json(outcome)).into_response();
    if replayed {
        response
            .headers_mut()
            .insert("idempotent-replayed", HeaderValue::from_static("true"));
    }
    Ok(response)
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{id}/epoch",
    tag = "Messaging",
    description = "Fetches the current sequence epoch for a room. Implementation-defined route not specified in V3 server spec.",
    params(
        ("id" = String, Path, description = "Room ID")
    ),
    responses(
        (status = 200, description = "Current epoch and sequence", body = EpochResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "Room not found or not a member", body = ErrorResponse),
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_epoch(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<EpochResponse>, ApiError> {
    let (epoch, sequence) =
        room_messages::get_current_epoch(&state.pool, &id, &auth.user_id).await?;

    Ok(Json(EpochResponse { epoch, sequence }))
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{id}/messages",
    tag = "Messaging",
    params(
        ("id" = String, Path, description = "Room ID"),
        ListQuery
    ),
    responses(
        (status = 200, description = "List of room messages", body = ListMessagesResult),
        (status = 400, description = "Invalid cursor parameters", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "Room not found or not a member", body = ErrorResponse),
    ),
    security(("bearer_auth" = []))
)]
pub async fn list(
    State(state): State<AppState>,
    reader: RoomMessageReader,
    Path(id): Path<String>,
    Query(query): Query<ListQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if let RoomMessageReader::Bot(bot) = reader {
        let history = crate::bot::messages::bot_room_history(
            &state,
            &bot,
            &id,
            crate::bot::messages::BotHistoryFilters {
                before: query.before.as_deref(),
                epoch: query.epoch,
                ..Default::default()
            },
            query.limit.unwrap_or(50),
        )
        .await?;
        return Ok(Json(serde_json::to_value(history).unwrap_or(serde_json::Value::Null)));
    }
    let RoomMessageReader::User(auth) = reader else { unreachable!() };
    let since = match (query.since_epoch, query.since_seq) {
        (Some(epoch), Some(seq)) => {
            if epoch < 0 || seq < 0 {
                return Err(ApiError::BadRequest("invalid_cursor".to_string()));
            }
            Some(MessageCursor { epoch, seq })
        }
        (None, None) => None,
        _ => return Err(ApiError::BadRequest("invalid_cursor".to_string())),
    };

    let limit = query.limit.unwrap_or(50);

    let list_query = ListMessagesQuery {
        room_id: id,
        requester_id: auth.user_id,
        since,
        limit,
    };

    let result = room_messages::list_messages(&state.pool, list_query).await?;

    Ok(Json(serde_json::to_value(result).unwrap_or(serde_json::Value::Null)))
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{id}/messages/{message_id}/ciphertext",
    tag = "Messaging",
    description = "Fetches the raw ciphertext for a single room message. Implementation-defined route not specified in V3 server spec.",
    params(
        ("id" = String, Path, description = "Room ID"),
        ("message_id" = String, Path, description = "Message ID")
    ),
    responses(
        (status = 200, description = "Message ciphertext response", body = MessageCiphertextResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "Room or message not found", body = ErrorResponse),
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_ciphertext(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((id, message_id)): Path<(String, String)>,
) -> Result<Json<MessageCiphertextResponse>, ApiError> {
    let ciphertext_bytes =
        room_messages::get_message_ciphertext(&state.pool, &id, &auth.user_id, &message_id).await?;

    let ciphertext_b64 = BASE64.encode(ciphertext_bytes);

    Ok(Json(MessageCiphertextResponse {
        id: message_id,
        ciphertext: ciphertext_b64,
    }))
}

#[utoipa::path(
    delete,
    path = "/api/v1/rooms/{id}/messages/{message_id}",
    tag = "Messaging",
    params(
        ("id" = String, Path, description = "Room ID"),
        ("message_id" = String, Path, description = "Message ID to delete")
    ),
    responses(
        (status = 204, description = "Message deleted successfully"),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden (non-sender/non-moderator)", body = ErrorResponse),
        (status = 404, description = "Room or message not found", body = ErrorResponse),
    ),
    security(("bearer_auth" = []))
)]
pub async fn delete_message(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((id, message_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let config = config_ops::get_config(&state.pool).await?;

    let req = DeleteRequest {
        room_id: id.clone(),
        message_id: message_id.clone(),
        requester_id: auth.user_id.clone(),
        moderation_mode: config.moderation_mode,
    };

    let delete_res = room_messages::delete_message(&state.pool, req).await?;

    let _ = audit::log(
        &state.pool,
        Some(&auth.user_id),
        audit::action::MESSAGE_DELETE,
        Some("room_message"),
        Some(&message_id),
        Some(json!({ "room_id": id })),
    )
    .await;

    let is_whisper = delete_res
        .target_user_ids
        .as_ref()
        .is_some_and(|t| !t.is_empty());

    if is_whisper {
        let whisper_targets = delete_res.target_user_ids.as_ref().unwrap();
        let mut recipients: Vec<String> = Vec::new();
        for target_id in whisper_targets {
            if !recipients.contains(target_id) {
                recipients.push(target_id.clone());
            }
        }
        if !recipients.contains(&delete_res.sender_user_id) {
            recipients.push(delete_res.sender_user_id.clone());
        }

        let payload = json!({
            "id": message_id,
            "room_id": id,
            "target_user_ids": whisper_targets,
        });

        for recipient_id in recipients {
            let user_channel = format!("private-user-{}", recipient_id);
            if let Err(e) = state
                .publisher
                .publish(&user_channel, "message.deleted", payload.clone())
                .await
            {
                tracing::warn!(error = %e, channel = %user_channel, "sockudo whisper delete publish failed");
            }
        }
    } else {
        let channel = format!("private-room-{}", id);
        let payload = json!({
            "id": message_id,
            "room_id": id,
        });

        if let Err(e) = state
            .publisher
            .publish(&channel, "message.deleted", payload)
            .await
        {
            tracing::warn!(error = %e, channel = %channel, "sockudo publish failed");
        }
    }

    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    patch,
    path = "/api/v1/rooms/{id}/messages/{message_id}",
    tag = "Messaging",
    params(
        ("id" = String, Path, description = "Room ID"),
        ("message_id" = String, Path, description = "Message ID to edit")
    ),
    request_body = EditMessageRequest,
    responses(
        (status = 201, description = "Message edited successfully", body = RoomMessageView),
        (status = 400, description = "Invalid request payload", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden or edit window expired", body = ErrorResponse),
        (status = 404, description = "Room or message not found", body = ErrorResponse),
        (status = 409, description = "Message deleted or editing an edit prohibited", body = ErrorResponse),
    ),
    security(("bearer_auth" = []))
)]
pub async fn edit(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((id, message_id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(payload): Json<EditMessageRequest>,
) -> Result<impl IntoResponse, ApiError> {
    // 1. Rate limit check
    let decision = rate_limit::check(
        &state.pool,
        &state.config.rate_limits,
        RateLimitKey::Edit {
            user_id: auth.user_id.clone(),
        },
    )
    .await?;

    if !decision.allowed {
        return Err(ApiError::TooManyRequests {
            message: "rate limit exceeded for message edit".to_string(),
            reset_at: decision.reset_at,
        });
    }

    // 2. Validate ciphertext present
    let ciphertext_b64 = payload.ciphertext.ok_or_else(|| {
        ApiError::InternalWithDetails(
            StatusCode::BAD_REQUEST,
            "missing_field".to_string(),
            json!({ "field": "ciphertext" }),
        )
    })?;

    // 3. Base64 decode ciphertext
    let ciphertext_bytes = BASE64
        .decode(ciphertext_b64.trim())
        .map_err(|_| ApiError::BadRequest("invalid_ciphertext".to_string()))?;

    // 4. Validate ciphertext length against effective limit
    let instance_limits = limits::get_limits(&state.pool, &state.server_hard_max).await?;
    let max_message_size = instance_limits
        .message_size_bytes
        .min(state.server_hard_max.message_size_bytes) as usize;

    if ciphertext_bytes.len() > max_message_size {
        return Err(ApiError::InternalCustom(
            StatusCode::PAYLOAD_TOO_LARGE,
            "ciphertext_too_large".to_string(),
        ));
    }

    // 5. Determine client_id
    let user_devices = devices::list_devices(&state.pool, &auth.user_id).await?;
    let requester_client_id =
        if let Some(header_cid) = headers.get("x-client-id").and_then(|h| h.to_str().ok()) {
            header_cid.to_string()
        } else if let Some(dev) = user_devices.first() {
            dev.client_id.clone()
        } else {
            return Err(ApiError::BadRequest("unknown_client_id".to_string()));
        };

    // 6. Validate content_type if provided
    if let Some(ref ct) = payload.content_type {
        if ct != "application" {
            return Err(ApiError::BadRequest("invalid_content_type".to_string()));
        }
    }

    let edit_req = EditRequest {
        room_id: id.clone(),
        message_id: message_id.clone(),
        requester_user_id: auth.user_id.clone(),
        requester_client_id,
        new_ciphertext: ciphertext_bytes,
        content_type: payload.content_type,
    };

    let edit_window = instance_limits.edit_window_seconds;

    let result = match room_messages::edit_message(&state.pool, edit_req, edit_window).await {
        Ok(res) => res,
        Err(RoomMessageError::WindowExpired) => {
            return Err(ApiError::InternalWithDetails(
                StatusCode::FORBIDDEN,
                "edit_window_expired".to_string(),
                json!({ "window_seconds": edit_window }),
            ));
        }
        Err(err) => return Err(ApiError::from(err)),
    };

    // Audit log
    let _ = audit::log(
        &state.pool,
        Some(&auth.user_id),
        audit::action::EDIT_CREATE,
        Some("room_message"),
        Some(&result.id),
        Some(json!({
            "room_id": id,
            "original_id": result.edit_of,
            "edit_sequence": result.edit_sequence,
        })),
    )
    .await;

    // Sockudo publish message.edited
    let is_whisper = result
        .target_user_ids
        .as_ref()
        .is_some_and(|t| !t.is_empty());

    if is_whisper {
        let whisper_targets = result.target_user_ids.as_ref().unwrap();
        let mut recipients: Vec<String> = Vec::new();
        for target_id in whisper_targets {
            if !recipients.contains(target_id) {
                recipients.push(target_id.clone());
            }
        }
        if !recipients.contains(&auth.user_id) {
            recipients.push(auth.user_id.clone());
        }

        let event_payload = json!({
            "id": result.id,
            "edit_of": result.edit_of,
            "edit_sequence": result.edit_sequence,
            "room_id": id,
            "sender_type": "user",
            "sender_id": auth.user_id,
            "target_user_ids": whisper_targets,
            "created_at": result.created_at.to_rfc3339(),
        });

        for recipient_id in recipients {
            let user_channel = format!("private-user-{}", recipient_id);
            if let Err(e) = state
                .publisher
                .publish(&user_channel, "message.edited", event_payload.clone())
                .await
            {
                tracing::warn!(error = %e, channel = %user_channel, "sockudo whisper edit publish failed");
            }
        }
    } else {
        let channel = format!("private-room-{}", id);
        let event_payload = json!({
            "id": result.id,
            "edit_of": result.edit_of,
            "edit_sequence": result.edit_sequence,
            "room_id": id,
            "sender_type": "user",
            "sender_id": auth.user_id,
            "created_at": result.created_at.to_rfc3339(),
        });

        if let Err(e) = state
            .publisher
            .publish(&channel, "message.edited", event_payload)
            .await
        {
            tracing::warn!(error = %e, channel = %channel, "sockudo publish failed");
        }
    }

    let response_body = json!({
        "id": result.id,
        "room_id": result.room_id,
        "sender_type": result.sender_type,
        "sender_id": result.sender_id,
        "sender_client_id": result.sender_client_id,
        "epoch": result.epoch,
        "seq": result.seq,
        "content_type": result.content_type,
        "ciphertext": ciphertext_b64.trim(),
        "reply_to": result.reply_to,
        "target_user_ids": result.target_user_ids,
        "edit_of": result.edit_of,
        "edit_sequence": result.edit_sequence,
        "read_by_count": result.read_by_count,
        "created_at": result.created_at.to_rfc3339(),
        "deleted_at": result.deleted_at,
    });

    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(response_body),
    ))
}
