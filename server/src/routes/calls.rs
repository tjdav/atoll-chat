use crate::auth::AuthUser;
use crate::calls::{
    end_call, expire_call, generate_turn_credentials, join_call, leave_call, list_room_calls, promote_call_mode,
    send_signal, EndCallResponse, JoinCallRequest, JoinCallResponse, LeaveCallRequest,
    RoomCallView, SignalRequest, SignalResponse, TurnCredentialsResponse,
};
use crate::error::{ApiError, ErrorResponse};
use crate::rate_limit::{check, RateLimitKey};
use crate::rooms;
use crate::AppState;
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;

#[derive(Debug, Deserialize)]
pub struct EndCallQuery {
    #[serde(default)]
    pub mode: Option<String>,
}

#[utoipa::path(
    post,
    path = "/api/v1/calls/turn-credentials",
    tag = "Calls",
    summary = "Generate TURN server credentials (§8.7.3)",
    description = "Generates temporary TURN credentials for WebRTC media relay (§8.7.3).",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "TURN credentials generated", body = TurnCredentialsResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 429, description = "Rate limit exceeded", body = ErrorResponse),
        (status = 501, description = "Calling or TURN not configured", body = ErrorResponse)
    )
)]
pub async fn turn_credentials_handler(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<TurnCredentialsResponse>, ApiError> {
    let rate_key = RateLimitKey::TurnCredentials {
        user_id: auth.user_id.clone(),
    };
    let decision = check(&state.pool, &state.config.rate_limits, rate_key).await?;
    if !decision.allowed {
        return Err(ApiError::TooManyRequests {
            message: "rate_limited".to_string(),
            reset_at: decision.reset_at,
        });
    }

    if !state.config.calling_enabled {
        return Err(ApiError::NotImplemented("calling_disabled".to_string()));
    }

    if state.config.call_backend == "livekit" {
        // TURN belongs to the mesh backend; LiveKit provides its own.
        return Err(ApiError::NotImplemented("call_backend_mismatch".to_string()));
    }

    if state.config.turn_url.is_empty() {
        return Err(ApiError::NotImplemented("turn_not_configured".to_string()));
    }

    let creds = generate_turn_credentials(&state.config)?;
    Ok(Json(creds))
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{id}/calls/{call_id}/join",
    tag = "Calls",
    summary = "Join a room call (§8.7.5)",
    description = "Joins an active call or initiates a new call in the specified room (§8.7.5).",
    security(("bearer_auth" = [])),
    params(
        ("id" = String, Path, description = "Room ID"),
        ("call_id" = String, Path, description = "Call session ID")
    ),
    request_body = JoinCallRequest,
    responses(
        (status = 200, description = "Joined call session", body = JoinCallResponse),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Client ID not owned by caller", body = ErrorResponse),
        (status = 404, description = "Room not found or non-member", body = ErrorResponse),
        (status = 409, description = "Call ended or max participant limit reached", body = ErrorResponse),
        (status = 501, description = "Calling disabled", body = ErrorResponse)
    )
)]
pub async fn join_handler(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, call_id)): Path<(String, String)>,
    Json(req): Json<JoinCallRequest>,
) -> Result<(HeaderMap, Json<JoinCallResponse>), ApiError> {
    let previews = req.call_previews.clone();
    let (res, first_join, joined_existing) = join_call(
        &state.pool,
        &state.publisher,
        &state.call_occupancy,
        &state.server_hard_max,
        &state.config,
        &room_id,
        &call_id,
        &auth.user_id,
        req,
    )
    .await?;

    if first_join {
        let delivery = state.push_delivery.clone();
        let delivery_for_timeout = delivery.clone();
        let pool_t = state.pool.clone();
        let publisher_t = state.publisher.clone();
        let occupancy_t = state.call_occupancy.clone();
        let call_id_push = call_id.clone();
        let room_id_push = room_id.clone();
        let initiator_push = auth.user_id.clone();
        let call_id_timeout = call_id.clone();
        let room_id_timeout = room_id.clone();
        let initiator_timeout = auth.user_id.clone();
        // Resolve the call mode from the join request's echoed mode? The
        // response doesn't carry it, so query the row.
        let mode_for_push = sqlx::query_scalar::<_, String>("SELECT mode FROM call_sessions WHERE id = ?")
            .bind(&call_id)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten()
            .unwrap_or_else(|| "voice".to_string());
        tokio::spawn(async move {
            if let Some(delivery) = delivery {
                delivery
                    .dispatch_call_notification(
                        &call_id_push,
                        &room_id_push,
                        &mode_for_push,
                        &initiator_push,
                        &previews,
                    )
                    .await;
            }
        });
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(30)).await;
            if occupancy_t.participant_count(&call_id_timeout).await > 1 {
                return;
            }
            if let Ok(Some(_)) = expire_call(
                &pool_t,
                &publisher_t,
                &occupancy_t,
                &room_id_timeout,
                &call_id_timeout,
            )
            .await
            {
                if let Some(delivery) = delivery_for_timeout {
                    delivery
                        .dispatch_call_dismiss(
                            "call.cancel",
                            &call_id_timeout,
                            &room_id_timeout,
                            Some(&initiator_timeout),
                        )
                        .await;
                }
            }
        });
    } else if joined_existing {
        if let Some(delivery) = state.push_delivery.clone() {
            let call_id = call_id.clone();
            let room_id = room_id.clone();
            let answered_by = auth.user_id.clone();
            tokio::spawn(async move {
                delivery
                    .dispatch_call_answered(&call_id, &room_id, &answered_by)
                    .await;
            });
        }
    }

    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    Ok((headers, Json(res)))
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{id}/calls/{call_id}/leave",
    tag = "Calls",
    summary = "Leave a room call (§8.7.6)",
    description = "Leaves an active room call session, ending it when fewer than two occupied users remain (§8.7.6).",
    security(("bearer_auth" = [])),
    params(
        ("id" = String, Path, description = "Room ID"),
        ("call_id" = String, Path, description = "Call session ID")
    ),
    request_body = LeaveCallRequest,
    responses(
        (status = 204, description = "Left call session"),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Client ID not owned by caller", body = ErrorResponse),
        (status = 404, description = "Room not found or non-member", body = ErrorResponse),
        (status = 501, description = "Calling disabled", body = ErrorResponse)
    )
)]
pub async fn leave_handler(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, call_id)): Path<(String, String)>,
    Json(req): Json<LeaveCallRequest>,
) -> Result<(HeaderMap, StatusCode), ApiError> {
    let ended = leave_call(
        &state.pool,
        &state.publisher,
        &state.call_occupancy,
        state.config.calling_enabled,
        &room_id,
        &call_id,
        &auth.user_id,
        req,
    )
    .await?;

    if ended {
        if let Some(delivery) = state.push_delivery.clone() {
            let cid = call_id.clone();
            let rid = room_id.clone();
            tokio::spawn(async move {
                delivery
                    .dispatch_call_dismiss("call.cancel", &cid, &rid, None)
                    .await;
            });
        }
    }

    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    Ok((headers, StatusCode::NO_CONTENT))
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{id}/calls/{call_id}/signal",
    tag = "Calls",
    summary = "Send call WebRTC signal (§8.7.7, §6.24)",
    description = "Relays an opaque WebRTC SDP/ICE signaling envelope to a target call participant (§8.7.7, §6.24).",
    security(("bearer_auth" = [])),
    params(
        ("id" = String, Path, description = "Room ID"),
        ("call_id" = String, Path, description = "Call session ID")
    ),
    request_body = SignalRequest,
    responses(
        (status = 200, description = "Signal delivered", body = SignalResponse),
        (status = 400, description = "Invalid envelope or target mismatch", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Not a participant or sender client not owned", body = ErrorResponse),
        (status = 404, description = "Room, call, or target not found", body = ErrorResponse),
        (status = 429, description = "Rate limit exceeded", body = ErrorResponse),
        (status = 501, description = "Calling disabled", body = ErrorResponse)
    )
)]
pub async fn signal_handler(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, call_id)): Path<(String, String)>,
    Json(req): Json<SignalRequest>,
) -> Result<(HeaderMap, Json<SignalResponse>), ApiError> {
    let res = send_signal(
        &state.pool,
        &state.publisher,
        &state.call_occupancy,
        &state.config.rate_limits,
        state.config.calling_enabled,
        &room_id,
        &call_id,
        &auth.user_id,
        req,
    )
    .await?;

    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    Ok((headers, Json(res)))
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{id}/calls/{call_id}/end",
    tag = "Calls",
    summary = "End a room call (§8.7.8)",
    description = "Ends an active call session (§8.7.8). Allowed for call initiator or room owner.",
    security(("bearer_auth" = [])),
    params(
        ("id" = String, Path, description = "Room ID"),
        ("call_id" = String, Path, description = "Call session ID")
    ),
    responses(
        (status = 200, description = "Call session ended", body = EndCallResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden (neither initiator nor room owner)", body = ErrorResponse),
        (status = 404, description = "Room or call session not found", body = ErrorResponse),
        (status = 501, description = "Calling disabled", body = ErrorResponse)
    )
)]
pub async fn end_handler(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, call_id)): Path<(String, String)>,
    Query(query): Query<EndCallQuery>,
) -> Result<(HeaderMap, Json<EndCallResponse>), ApiError> {
    promote_call_mode(&state.pool, &room_id, &call_id, query.mode.as_deref()).await?;
    let res = end_call(
        &state.pool,
        &state.publisher,
        &state.call_occupancy,
        state.config.calling_enabled,
        &room_id,
        &call_id,
        &auth.user_id,
    )
    .await?;

    if let Some(delivery) = state.push_delivery.clone() {
        let cid = call_id.clone();
        let rid = room_id.clone();
        tokio::spawn(async move {
            delivery.dispatch_call_dismiss("call.cancel", &cid, &rid, None).await;
        });
    }

    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    Ok((headers, Json(res)))
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{id}/calls",
    tag = "Calls",
    summary = "List room call history (§8.7)",
    description = "Lists the room's call sessions, newest first, for a room member.",
    security(("bearer_auth" = [])),
    params(("id" = String, Path, description = "Room ID")),
    responses(
        (status = 200, description = "Room call history", body = [RoomCallView]),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "Room not found or non-member", body = ErrorResponse)
    )
)]
pub async fn list_handler(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
) -> Result<Json<Vec<RoomCallView>>, ApiError> {
    let calls = list_room_calls(&state.pool, &room_id, &auth.user_id, 50).await?;
    Ok(Json(calls))
}


#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct NotificationPreviewKeyView {
    pub subscription_id: String,
    pub user_id: String,
    pub public_key: String,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct NotificationPreviewKeysResponse {
    pub keys: Vec<NotificationPreviewKeyView>,
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{id}/notification-preview-keys",
    tag = "Calls",
    summary = "List notification preview public keys for room members",
    description = "Returns active push subscriptions with previews enabled and their P-256 notification-preview public keys for room members, excluding the current user.",
    security(("bearer_auth" = [])),
    params(("id" = String, Path, description = "Room ID")),
    responses(
        (status = 200, description = "Notification preview keys", body = NotificationPreviewKeysResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "Room not found", body = ErrorResponse)
    )
)]
pub async fn notification_preview_keys_handler(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
) -> Result<Json<NotificationPreviewKeysResponse>, ApiError> {
    let member = rooms::get_room_for_user(&state.pool, &room_id, &auth.user_id)
        .await
        .map_err(|e| ApiError::Internal(e.into()))?;
    if member.is_none() {
        return Err(ApiError::NotFound("room_not_found".to_string()));
    }
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        r#"SELECT ps.id, ps.user_id, ps.notification_preview_key
           FROM push_subscriptions ps
           JOIN users u ON u.id = ps.user_id
           JOIN room_members rm ON rm.user_id = ps.user_id AND rm.room_id = ?
           WHERE ps.revoked_at IS NULL
             AND ps.user_id != ?
             AND ps.platform IN ('android', 'ios', 'web', 'desktop')
             AND COALESCE(u.notification_previews_enabled, ps.notification_previews_enabled) = 1
             AND ps.notification_preview_key IS NOT NULL
             AND ps.notification_preview_key != ''"#,
    )
    .bind(&room_id)
    .bind(&auth.user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| ApiError::Internal(e.into()))?;
    Ok(Json(NotificationPreviewKeysResponse {
        keys: rows
            .into_iter()
            .map(|(subscription_id, user_id, public_key)| NotificationPreviewKeyView {
                subscription_id,
                user_id,
                public_key,
            })
            .collect(),
    }))
}

#[derive(Debug, Deserialize, utoipa::ToSchema)]
pub struct DeclineCallRequest {
    pub token: String,
}

#[utoipa::path(
    post,
    path = "/api/v1/calls/decline",
    tag = "Calls",
    summary = "Decline an incoming call from a native notification",
    description = "Declines an incoming call using a short-lived scoped call-action token from a push notification.",
    request_body = DeclineCallRequest,
    responses(
        (status = 204, description = "Call declined"),
        (status = 404, description = "Invalid or expired call action token", body = ErrorResponse)
    )
)]
pub async fn decline_handler(
    State(state): State<AppState>,
    Json(body): Json<DeclineCallRequest>,
) -> Result<StatusCode, ApiError> {
    let hash = Sha256::digest(body.token.as_bytes());
    let token_hash: String = hash.iter().map(|b| format!("{b:02x}")).collect();
    let row: Option<(String, String, String, String)> = sqlx::query_as(
        "SELECT call_id, room_id, user_id, expires_at FROM call_action_tokens WHERE token_hash = ?",
    )
    .bind(&token_hash)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| ApiError::Internal(e.into()))?;
    let Some((call_id, room_id, user_id, expires_at)) = row else {
        return Err(ApiError::NotFound("call_action_invalid".to_string()));
    };
    let expires = DateTime::parse_from_rfc3339(&expires_at)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now() - chrono::Duration::seconds(1));
    if expires < Utc::now() {
        let _ = sqlx::query("DELETE FROM call_action_tokens WHERE token_hash = ?")
            .bind(&token_hash)
            .execute(&state.pool)
            .await;
        return Err(ApiError::NotFound("call_action_expired".to_string()));
    }
    let _ = sqlx::query("DELETE FROM call_action_tokens WHERE token_hash = ?")
        .bind(&token_hash)
        .execute(&state.pool)
        .await;
    let ended = expire_call(
        &state.pool,
        &state.publisher,
        &state.call_occupancy,
        &room_id,
        &call_id,
    )
    .await
    .map_err(|e| ApiError::from(e))?;
    if ended.is_some() {
        if let Some(delivery) = state.push_delivery.clone() {
            delivery
                .dispatch_call_dismiss("call.cancel", &call_id, &room_id, None)
                .await;
        }
    }
    let _ = user_id;
    Ok(StatusCode::NO_CONTENT)
}
