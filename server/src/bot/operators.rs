use crate::bot::commands::{decode_ciphertext, encode_ciphertext};
use crate::bot::events::{actor_kind, actor_user, append_event, event_context};
use crate::bot::grants::has_capability;
use crate::bot::util::{allocate_bot_sync_event, audit, new_id};
use crate::error::ApiError;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

#[derive(Debug, Serialize, ToSchema)]
pub struct OperatorView {
    pub bot_id: String,
    pub user_id: String,
    pub bound_by: Option<String>,
    pub bound_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct OperatorBotView {
    pub bot_id: String,
    pub capsule_id: Option<String>,
    pub display_name: String,
    pub handle: String,
    pub status: String,
    pub bound_at: DateTime<Utc>,
}

pub async fn bind_operator(
    pool: &SqlitePool,
    bot_id: &str,
    owner_user_id: &str,
    user_id: &str,
) -> Result<OperatorView, ApiError> {
    let owner: Option<String> =
        sqlx::query_scalar("SELECT owner_user_id FROM bot_identities WHERE id = ?")
            .bind(bot_id)
            .fetch_optional(pool)
            .await?;
    match owner.as_deref() {
        Some(o) if o == owner_user_id => {}
        Some(_) => return Err(ApiError::Forbidden("not_bot_owner".to_string())),
        None => return Err(ApiError::NotFound("bot_not_found".to_string())),
    }
    let user_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM users WHERE id = ?")
        .bind(user_id)
        .fetch_optional(pool)
        .await?;
    if user_exists.is_none() {
        return Err(ApiError::NotFound("user_not_found".to_string()));
    }
    sqlx::query(
        "INSERT OR IGNORE INTO bot_operator_bindings (bot_id, user_id, bound_by) VALUES (?, ?, ?)",
    )
    .bind(bot_id)
    .bind(user_id)
    .bind(owner_user_id)
    .execute(pool)
    .await?;
    audit(
        pool,
        Some(owner_user_id),
        "bot.operator.bind",
        "bot",
        Some(bot_id),
        Some(json!({ "operatorUserId": user_id })),
    )
    .await?;
    let row = sqlx::query(
        "SELECT bot_id, user_id, bound_by, bound_at FROM bot_operator_bindings WHERE bot_id = ? AND user_id = ?",
    )
    .bind(bot_id)
    .bind(user_id)
    .fetch_one(pool)
    .await?;
    Ok(OperatorView {
        bot_id: row.try_get("bot_id")?,
        user_id: row.try_get("user_id")?,
        bound_by: row.try_get("bound_by").ok(),
        bound_at: row.try_get("bound_at")?,
    })
}

/// Bots for which the authenticated user is currently a bound operator.
/// This is the operator-facing discovery endpoint; it never exposes owner or
/// grant data beyond the bot's public metadata.
pub async fn list_operator_bots(
    pool: &SqlitePool,
    user_id: &str,
) -> Result<Vec<OperatorBotView>, ApiError> {
    let rows = sqlx::query(
        r#"
        SELECT b.bot_id, i.capsule_id, i.display_name, i.handle, i.status, b.bound_at
        FROM bot_operator_bindings b
        JOIN bot_identities i ON i.id = b.bot_id
        WHERE b.user_id = ?
        ORDER BY b.bound_at ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(OperatorBotView {
            bot_id: row.try_get("bot_id")?,
            capsule_id: row.try_get("capsule_id").ok(),
            display_name: row.try_get("display_name")?,
            handle: row.try_get("handle")?,
            status: row.try_get("status")?,
            bound_at: row.try_get("bound_at")?,
        });
    }
    Ok(out)
}

pub async fn list_operators(pool: &SqlitePool, bot_id: &str) -> Result<Vec<OperatorView>, ApiError> {
    let rows = sqlx::query(
        "SELECT bot_id, user_id, bound_by, bound_at FROM bot_operator_bindings WHERE bot_id = ? ORDER BY bound_at ASC",
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(OperatorView {
            bot_id: row.try_get("bot_id")?,
            user_id: row.try_get("user_id")?,
            bound_by: row.try_get("bound_by").ok(),
            bound_at: row.try_get("bound_at")?,
        });
    }
    Ok(out)
}

pub async fn unbind_operator(
    pool: &SqlitePool,
    bot_id: &str,
    owner_user_id: &str,
    user_id: &str,
) -> Result<(), ApiError> {
    let owner: Option<String> =
        sqlx::query_scalar("SELECT owner_user_id FROM bot_identities WHERE id = ?")
            .bind(bot_id)
            .fetch_optional(pool)
            .await?;
    match owner.as_deref() {
        Some(o) if o == owner_user_id => {}
        Some(_) => return Err(ApiError::Forbidden("not_bot_owner".to_string())),
        None => return Err(ApiError::NotFound("bot_not_found".to_string())),
    }
    let res = sqlx::query(
        "DELETE FROM bot_operator_bindings WHERE bot_id = ? AND user_id = ?",
    )
    .bind(bot_id)
    .bind(user_id)
    .execute(pool)
    .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::NotFound("operator_not_bound".to_string()));
    }
    Ok(())
}

pub async fn is_operator(pool: &SqlitePool, bot_id: &str, user_id: &str) -> Result<bool, ApiError> {
    let exists: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM bot_operator_bindings WHERE bot_id = ? AND user_id = ?",
    )
    .bind(bot_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    Ok(exists.is_some())
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct OperatorPayloadWrapInput {
    pub operator_user_id: String,
    /// Opaque envelope JSON encrypted to the operator's user encryption key.
    pub envelope: Value,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct EnqueueOperatorRequest {
    pub room_id: Option<String>,
    pub requester_user_id: Option<String>,
    pub request_id: Option<String>,
    pub timeout_policy: Option<Value>,
    pub payload_wraps: Vec<OperatorPayloadWrapInput>,
    pub payload_preview: Option<Value>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct OperatorQueueEntryView {
    pub id: String,
    pub bot_id: String,
    pub room_id: Option<String>,
    pub requester_user_id: Option<String>,
    pub request_id: Option<String>,
    pub status: String,
    pub timeout_policy: Value,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub answered_at: Option<DateTime<Utc>>,
    pub responded_by: Option<String>,
    pub response_ciphertext: Option<String>,
    pub payload_wraps: Value,
    pub operator_wrap: Option<Value>,
}

pub async fn enqueue(
    state: &crate::AppState,
    bot_id: &str,
    req: EnqueueOperatorRequest,
) -> Result<OperatorQueueEntryView, ApiError> {
    if req.payload_wraps.is_empty() {
        return Err(ApiError::BadRequest("missing_payload_wraps".to_string()));
    }
    // Capability check in target room or any active grant.
    let authorized = if let Some(ref room_id) = req.room_id {
        has_capability(&state.pool, bot_id, room_id, "use_operator_queue").await?
    } else {
        let grants: Vec<String> = sqlx::query_scalar(
            "SELECT room_id FROM room_bot_grants WHERE bot_id = ? AND status = 'active'",
        )
        .bind(bot_id)
        .fetch_all(&state.pool)
        .await?;
        let mut allowed = false;
        for rid in grants {
            if has_capability(&state.pool, bot_id, &rid, "use_operator_queue").await? {
                allowed = true;
                break;
            }
        }
        allowed
    };
    if !authorized {
        return Err(ApiError::Forbidden("missing_capability:use_operator_queue".to_string()));
    }
    // Every wrap must target a currently bound operator.
    for wrap in &req.payload_wraps {
        if !is_operator(&state.pool, bot_id, &wrap.operator_user_id).await? {
            return Err(ApiError::BadRequest("recipient_not_operator".to_string()));
        }
    }
    let requester_user_id = req
        .requester_user_id
        .as_deref()
        .map(str::trim)
        .filter(|uid| !uid.is_empty());
    if let Some(requester) = requester_user_id {
        let exists: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM users WHERE id = ?")
                .bind(requester)
                .fetch_optional(&state.pool)
                .await?;
        if exists.is_none() {
            return Err(ApiError::BadRequest("invalid_requester".to_string()));
        }
        if let Some(ref room_id) = req.room_id {
            let member: Option<i64> = sqlx::query_scalar(
                "SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?",
            )
            .bind(room_id)
            .bind(requester)
            .fetch_optional(&state.pool)
            .await?;
            if member.is_none() {
                return Err(ApiError::BadRequest("requester_not_in_room".to_string()));
            }
        }
    }
    let (timeout_policy, expires_at) = parse_timeout(req.timeout_policy.clone())?;
    let entry_id = new_id("opq");
    let request_id = req.request_id.unwrap_or_else(|| entry_id.clone());
    let wraps_json = serde_json::to_value(&req.payload_wraps)
        .map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?;
    sqlx::query(
        r#"
        INSERT INTO bot_operator_queue
            (id, bot_id, room_id, requester_user_id, request_id, payload_wraps_json,
             status, timeout_policy, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        "#,
    )
    .bind(&entry_id)
    .bind(bot_id)
    .bind(&req.room_id)
    .bind(requester_user_id)
    .bind(&request_id)
    .bind(wraps_json.to_string())
    .bind(timeout_policy.to_string())
    .bind(expires_at)
    .execute(&state.pool)
    .await?;
    // Notify operators with metadata-only sync hints.
    for wrap in &req.payload_wraps {
        let _ = allocate_bot_sync_event(
            &state.pool,
            &wrap.operator_user_id,
            "bot.operator_queue.updated",
            json!({ "queueId": entry_id, "botId": bot_id, "status": "pending" }),
        )
        .await;
    }
    load_queue_entry(&state.pool, bot_id, &entry_id, None).await
}

fn parse_timeout(value: Option<Value>) -> Result<(Value, Option<DateTime<Utc>>), ApiError> {
    match value {
        None | Some(Value::Null) => Ok((json!("never"), None)),
        Some(Value::String(s)) if s == "never" => Ok((json!("never"), None)),
        Some(Value::Number(n)) => {
            let secs = n
                .as_i64()
                .filter(|v| *v > 0)
                .ok_or_else(|| ApiError::BadRequest("invalid_timeout_policy".to_string()))?;
            Ok((json!(secs), Some(Utc::now() + Duration::seconds(secs))))
        }
        Some(v) => Ok((v, None)),
    }
}

async fn load_queue_entry(
    pool: &SqlitePool,
    bot_id: &str,
    id_or_request: &str,
    operator_user_id: Option<&str>,
) -> Result<OperatorQueueEntryView, ApiError> {
    let row = sqlx::query(
        "SELECT * FROM bot_operator_queue WHERE bot_id = ? AND (id = ? OR request_id = ?)",
    )
    .bind(bot_id)
    .bind(id_or_request)
    .bind(id_or_request)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("queue_entry_not_found".to_string()))?;
    let wraps: Value = serde_json::from_str(
        &row.try_get::<String, _>("payload_wraps_json")?,
    )
    .unwrap_or_else(|_| json!([]));
    let operator_wrap = operator_user_id.and_then(|uid| {
        wraps
            .as_array()
            .and_then(|arr| {
                arr.iter()
                    .find(|w| w.get("operator_user_id").and_then(Value::as_str) == Some(uid))
                    .cloned()
            })
    });
    let response_ct: Option<Vec<u8>> = row.try_get("response_ciphertext").ok();
    let timeout_policy: Value = serde_json::from_str(
        &row.try_get::<String, _>("timeout_policy").unwrap_or_else(|_| "never".to_string()),
    )
    .unwrap_or_else(|_| json!("never"));
    Ok(OperatorQueueEntryView {
        id: row.try_get("id")?,
        bot_id: row.try_get("bot_id")?,
        room_id: row.try_get("room_id").ok(),
        requester_user_id: row.try_get("requester_user_id").ok().flatten(),
        request_id: row.try_get("request_id").ok(),
        status: row.try_get("status")?,
        timeout_policy,
        expires_at: row.try_get("expires_at").ok().flatten(),
        created_at: row.try_get("created_at")?,
        answered_at: row.try_get("answered_at").ok().flatten(),
        responded_by: row.try_get("responded_by").ok(),
        response_ciphertext: response_ct.map(|b| encode_ciphertext(&b)),
        payload_wraps: wraps,
        operator_wrap,
    })
}

pub async fn list_queue(
    pool: &SqlitePool,
    bot_id: &str,
    operator_user_id: &str,
    status: Option<&str>,
) -> Result<Vec<OperatorQueueEntryView>, ApiError> {
    if !is_operator(pool, bot_id, operator_user_id).await? {
        return Err(ApiError::Forbidden("not_operator".to_string()));
    }
    let rows = sqlx::query(
        r#"
        SELECT id FROM bot_operator_queue
        WHERE bot_id = ? AND (? IS NULL OR status = ?)
        ORDER BY created_at DESC LIMIT 200
        "#,
    )
    .bind(bot_id)
    .bind(status)
    .bind(status)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        let id: String = row.try_get("id")?;
        let mut entry = load_queue_entry(pool, bot_id, &id, Some(operator_user_id)).await?;
        // Strip other operators' wraps from list responses.
        entry.payload_wraps = json!([]);
        out.push(entry);
    }
    Ok(out)
}

pub async fn get_queue_entry(
    pool: &SqlitePool,
    bot_id: &str,
    id_or_request: &str,
    operator_user_id: &str,
) -> Result<OperatorQueueEntryView, ApiError> {
    if !is_operator(pool, bot_id, operator_user_id).await? {
        return Err(ApiError::Forbidden("not_operator".to_string()));
    }
    let mut entry = load_queue_entry(pool, bot_id, id_or_request, Some(operator_user_id)).await?;
    entry.payload_wraps = json!([]);
    Ok(entry)
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RespondOperatorQueueRequest {
    pub response_ciphertext: String,
    pub note: Option<String>,
}

pub async fn respond(
    state: &crate::AppState,
    bot_id: &str,
    id_or_request: &str,
    operator_user_id: &str,
    req: RespondOperatorQueueRequest,
) -> Result<OperatorQueueEntryView, ApiError> {
    if !is_operator(&state.pool, bot_id, operator_user_id).await? {
        return Err(ApiError::Forbidden("not_operator".to_string()));
    }
    let row = sqlx::query(
        "SELECT id, status, expires_at, room_id FROM bot_operator_queue WHERE bot_id = ? AND (id = ? OR request_id = ?)",
    )
    .bind(bot_id)
    .bind(id_or_request)
    .bind(id_or_request)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("queue_entry_not_found".to_string()))?;
    let entry_id: String = row.try_get("id")?;
    let status: String = row.try_get("status")?;
    if status == "answered" {
        return Err(ApiError::Conflict("queue_entry_already_answered".to_string()));
    }
    if status == "expired" || status == "cancelled" {
        return Err(ApiError::Conflict("queue_entry_closed".to_string()));
    }
    let expires_at: Option<DateTime<Utc>> = row.try_get("expires_at").ok().flatten();
    if expires_at.map(|e| e <= Utc::now()).unwrap_or(false) {
        let _ = expire_due_operator_queues(state, Utc::now()).await;
        return Err(ApiError::Gone("queue_entry_expired".to_string()));
    }
    let bytes = decode_ciphertext(&req.response_ciphertext)?;
    let updated = sqlx::query(
        "UPDATE bot_operator_queue SET status = 'answered', answered_at = CURRENT_TIMESTAMP, responded_by = ?, response_ciphertext = ? WHERE id = ? AND status = 'pending'",
    )
    .bind(operator_user_id)
    .bind(&bytes)
    .bind(&entry_id)
    .execute(&state.pool)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::Conflict("queue_entry_already_answered".to_string()));
    }
    let room_id: Option<String> = row.try_get("room_id").ok();
    let request_id: Option<String> = sqlx::query_scalar(
        "SELECT request_id FROM bot_operator_queue WHERE id = ?",
    )
    .bind(&entry_id)
    .fetch_one(&state.pool)
    .await?;
    let ctx = event_context(
        actor_user(operator_user_id, vec!["operator".to_string()], vec![]),
        room_id.as_deref().unwrap_or(""),
        None,
        None,
        None,
        None,
        request_id.clone(),
    );
    append_event(
        &state.pool,
        &state.bot_signing_key,
        bot_id,
        "bot.operator_response",
        ctx,
        json!({
            "queueId": entry_id,
            "requestId": request_id,
            "respondedBy": operator_user_id,
            "responseCiphertext": encode_ciphertext(&bytes),
            "note": req.note,
        }),
    )
    .await?;
    load_queue_entry(&state.pool, bot_id, &entry_id, Some(operator_user_id)).await
}

pub async fn expire_due_operator_queues(
    state: &crate::AppState,
    now: DateTime<Utc>,
) -> Result<Vec<String>, ApiError> {
    let rows = sqlx::query(
        "SELECT id, bot_id, room_id, request_id, requester_user_id FROM bot_operator_queue WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?",
    )
    .bind(now)
    .fetch_all(&state.pool)
    .await?;
    let mut expired = Vec::new();
    for row in rows {
        let id: String = row.try_get("id")?;
        let bot_id: String = row.try_get("bot_id")?;
        let room_id: Option<String> = row.try_get("room_id").ok();
        let request_id: Option<String> = row.try_get("request_id").ok();
        let res = sqlx::query(
            "UPDATE bot_operator_queue SET status = 'expired' WHERE id = ? AND status = 'pending'",
        )
        .bind(&id)
        .execute(&state.pool)
        .await?;
        if res.rows_affected() == 0 {
            continue;
        }
        let ctx = event_context(
            actor_kind("schedule", "operator-timeout", vec![]),
            room_id.as_deref().unwrap_or(""),
            None,
            None,
            None,
            None,
            request_id.clone(),
        );
        append_event(
            &state.pool,
            &state.bot_signing_key,
            &bot_id,
            "operator.queue.expired",
            ctx,
            json!({ "queueId": id, "requestId": request_id }),
        )
        .await?;
        let operators: Vec<String> = sqlx::query_scalar(
            "SELECT user_id FROM bot_operator_bindings WHERE bot_id = ?",
        )
        .bind(&bot_id)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();
        for operator_user_id in operators {
            let _ = crate::bot::util::allocate_bot_sync_event(
                &state.pool,
                &operator_user_id,
                "bot.operator_queue.expired",
                json!({ "queueId": id, "botId": bot_id }),
            )
            .await;
        }
        let _ = room_id;
        expired.push(id);
    }
    Ok(expired)
}
