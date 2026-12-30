use crate::bot::auth::RuntimeAuth;
use crate::bot::runtime::{
    self, RuntimeEnrollRequest, RuntimeEnrollResponse, SubmitBotKeysRequest,
    SubmitBotKeysResponse,
};
use crate::error::{ApiError, ErrorResponse};
use crate::AppState;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use utoipa::ToSchema;

#[utoipa::path(
    post,
    path = "/api/v1/runtime/enroll",
    tag = "Bot Runtime",
    summary = "Enroll hosted bot runtime",
    request_body = RuntimeEnrollRequest,
    responses(
        (status = 200, description = "Runtime enrolled", body = RuntimeEnrollResponse),
        (status = 401, description = "Invalid enrollment token", body = ErrorResponse),
        (status = 403, description = "Runtime enrollment disabled", body = ErrorResponse),
        (status = 409, description = "Runtime already enrolled", body = ErrorResponse)
    )
)]
pub async fn enroll(
    State(state): State<AppState>,
    Json(req): Json<RuntimeEnrollRequest>,
) -> Result<Json<RuntimeEnrollResponse>, ApiError> {
    Ok(Json(runtime::enroll_runtime(&state, req).await?))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct HeartbeatRequest {
    pub metadata: Option<Value>,
}

#[utoipa::path(
    post,
    path = "/api/v1/runtime/heartbeat",
    tag = "Bot Runtime",
    request_body = HeartbeatRequest,
    responses(
        (status = 200, description = "Heartbeat recorded"),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn heartbeat(
    State(state): State<AppState>,
    auth: RuntimeAuth,
    Json(req): Json<HeartbeatRequest>,
) -> Result<Json<Value>, ApiError> {
    runtime::heartbeat(&state, &auth.runtime_id, req.metadata).await?;
    Ok(Json(json!({ "ok": true })))
}

#[utoipa::path(
    get,
    path = "/api/v1/runtime/assignments",
    tag = "Bot Runtime",
    responses(
        (status = 200, description = "Assigned bots"),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn assignments(
    State(state): State<AppState>,
    auth: RuntimeAuth,
) -> Result<Json<Value>, ApiError> {
    let rows = runtime::list_assignments(&state.pool, &auth.runtime_id).await?;
    Ok(Json(json!({ "assignments": rows })))
}

#[utoipa::path(
    post,
    path = "/api/v1/runtime/bots/{bot_id}/keys",
    tag = "Bot Runtime",
    params(("bot_id" = String, Path, description = "Bot ID")),
    request_body = SubmitBotKeysRequest,
    responses(
        (status = 200, description = "Keys accepted", body = SubmitBotKeysResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden or invalid proof", body = ErrorResponse),
        (status = 409, description = "No pending provisioning job", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn submit_keys(
    State(state): State<AppState>,
    auth: RuntimeAuth,
    Path(bot_id): Path<String>,
    Json(req): Json<SubmitBotKeysRequest>,
) -> Result<Json<SubmitBotKeysResponse>, ApiError> {
    Ok(Json(
        runtime::submit_bot_keys(&state, &auth.runtime_id, &bot_id, req).await?,
    ))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct JobAckRequest {
    pub job_id: String,
}

#[utoipa::path(
    post,
    path = "/api/v1/runtime/jobs/ack",
    tag = "Bot Runtime",
    request_body = JobAckRequest,
    responses(
        (status = 200, description = "Job acknowledged"),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Job not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn ack_job(
    State(state): State<AppState>,
    auth: RuntimeAuth,
    Json(req): Json<JobAckRequest>,
) -> Result<Json<Value>, ApiError> {
    let updated = sqlx::query(
        "UPDATE runtime_jobs SET status = 'acked', acked_at = CURRENT_TIMESTAMP WHERE id = ? AND runtime_id = ?",
    )
    .bind(&req.job_id)
    .bind(&auth.runtime_id)
    .execute(&state.pool)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::NotFound("job_not_found".to_string()));
    }
    Ok(Json(json!({ "ok": true })))
}

#[utoipa::path(
    get,
    path = "/api/v1/runtime/control",
    tag = "Bot Runtime",
    responses(
        (status = 101, description = "WebSocket upgrading to runtime control channel"),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn control_ws(
    State(state): State<AppState>,
    auth: RuntimeAuth,
    ws: WebSocketUpgrade,
) -> impl axum::response::IntoResponse {
    let runtime_id = auth.runtime_id;
    ws.on_upgrade(move |socket| async move {
        run_control_socket(state, runtime_id, socket).await;
    })
}

async fn dispatch_pending_jobs(
    state: &AppState,
    runtime_id: &str,
    socket: &mut WebSocket,
) {
    let rows = sqlx::query(
        "SELECT id, bot_id, capsule_version_id, kind, payload_json, status FROM runtime_jobs WHERE runtime_id = ? AND status IN ('pending','delivered') ORDER BY created_at ASC LIMIT 50",
    )
    .bind(runtime_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    for row in rows {
        use sqlx::Row;
        let id: String = row.try_get("id").unwrap_or_default();
        let kind: String = row.try_get("kind").unwrap_or_default();
        let payload_raw: String = row.try_get("payload_json").unwrap_or_default();
        let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
        let msg = json!({
            "type": "job",
            "job": {
                "id": id,
                "kind": kind,
                "botId": row.try_get::<Option<String>, _>("bot_id").ok().flatten(),
                "capsuleVersionId": row.try_get::<Option<String>, _>("capsule_version_id").ok().flatten(),
                "payload": payload
            }
        });
        if socket
            .send(Message::Text(msg.to_string().into()))
            .await
            .is_err()
        {
            return;
        }
        let _ = sqlx::query(
            "UPDATE runtime_jobs SET status = 'delivered', delivered_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
        )
        .bind(&id)
        .execute(&state.pool)
        .await;
    }
}

async fn run_control_socket(state: AppState, runtime_id: String, mut socket: WebSocket) {
    dispatch_pending_jobs(&state, &runtime_id, &mut socket).await;
    let mut interval = tokio::time::interval(std::time::Duration::from_millis(500));
    loop {
        tokio::select! {
            _ = interval.tick() => {
                dispatch_pending_jobs(&state, &runtime_id, &mut socket).await;
            }
            msg = socket.recv() => {
                match msg {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(value) = serde_json::from_str::<Value>(&text) {
                            if value.get("type").and_then(Value::as_str) == Some("ack") {
                                if let Some(job_id) = value.get("jobId").and_then(Value::as_str) {
                                    let _ = sqlx::query(
                                        "UPDATE runtime_jobs SET status = 'acked', acked_at = CURRENT_TIMESTAMP WHERE id = ? AND runtime_id = ?",
                                    )
                                    .bind(job_id)
                                    .bind(&runtime_id)
                                    .execute(&state.pool)
                                    .await;
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}

#[utoipa::path(
    post,
    path = "/api/v1/runtime/bots/{bot_id}/keys/rotate",
    tag = "Bot Runtime",
    params(("bot_id" = String, Path, description = "Bot ID")),
    request_body = SubmitBotKeysRequest,
    responses(
        (status = 200, description = "Rotated keys accepted", body = SubmitBotKeysResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden or invalid proof", body = ErrorResponse),
        (status = 409, description = "Version conflict", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn rotate_keys(
    State(state): State<AppState>,
    auth: RuntimeAuth,
    Path(bot_id): Path<String>,
    Json(req): Json<SubmitBotKeysRequest>,
) -> Result<Json<SubmitBotKeysResponse>, ApiError> {
    Ok(Json(
        runtime::rotate_bot_keys(&state, &auth.runtime_id, &bot_id, req).await?,
    ))
}
