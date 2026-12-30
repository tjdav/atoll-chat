use crate::bot::events::{actor_kind, append_event, event_context};
use crate::bot::util::new_id;
use crate::error::ApiError;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::Row;
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct RegisterAckRequest {
    pub correlation_key: String,
    pub timeout_ms: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AckView {
    pub id: String,
    pub bot_id: String,
    pub correlation_key: String,
    pub status: String,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub resolved_at: Option<DateTime<Utc>>,
}

fn row_to_view(row: &sqlx::sqlite::SqliteRow) -> Result<AckView, ApiError> {
    Ok(AckView {
        id: row.try_get("id")?,
        bot_id: row.try_get("bot_id")?,
        correlation_key: row.try_get("correlation_key")?,
        status: row.try_get("status")?,
        expires_at: row.try_get("expires_at").ok().flatten(),
        created_at: row.try_get("created_at")?,
        resolved_at: row.try_get("resolved_at").ok().flatten(),
    })
}

pub async fn register_ack(
    state: &crate::AppState,
    bot_id: &str,
    req: RegisterAckRequest,
) -> Result<AckView, ApiError> {
    if req.correlation_key.is_empty() || req.correlation_key.len() > 256 {
        return Err(ApiError::BadRequest("invalid_correlation_key".to_string()));
    }
    let existing = sqlx::query(
        "SELECT * FROM bot_pending_acks WHERE bot_id = ? AND correlation_key = ?",
    )
    .bind(bot_id)
    .bind(&req.correlation_key)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(row) = existing {
        if row.try_get::<String, _>("status")? == "pending" {
            return row_to_view(&row);
        }
        return Err(ApiError::Conflict("ack_correlation_already_used".to_string()));
    }
    let timeout_ms = req.timeout_ms.unwrap_or(30_000).clamp(1, 86_400_000);
    let expires = Utc::now() + Duration::milliseconds(timeout_ms);
    let id = new_id("ack");
    sqlx::query(
        "INSERT INTO bot_pending_acks (id, bot_id, correlation_key, status, expires_at) VALUES (?, ?, ?, 'pending', ?)",
    )
    .bind(&id)
    .bind(bot_id)
    .bind(&req.correlation_key)
    .bind(expires)
    .execute(&state.pool)
    .await?;
    let row = sqlx::query("SELECT * FROM bot_pending_acks WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    row_to_view(&row)
}

pub async fn expire_pending_acks(
    state: &crate::AppState,
    now: DateTime<Utc>,
) -> Result<Vec<String>, ApiError> {
    let rows = sqlx::query(
        "SELECT id, bot_id, correlation_key FROM bot_pending_acks WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?",
    )
    .bind(now)
    .fetch_all(&state.pool)
    .await?;
    let mut expired = Vec::new();
    for row in rows {
        let id: String = row.try_get("id")?;
        let bot_id: String = row.try_get("bot_id")?;
        let correlation_key: String = row.try_get("correlation_key")?;
        let res = sqlx::query(
            "UPDATE bot_pending_acks SET status = 'timeout', resolved_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
        )
        .bind(&id)
        .execute(&state.pool)
        .await?;
        if res.rows_affected() == 0 {
            continue;
        }
        let ctx = event_context(
            actor_kind("schedule", "ack-timeout", vec![]),
            "",
            None,
            None,
            None,
            None,
            Some(correlation_key.clone()),
        );
        append_event(
            &state.pool,
            &state.bot_signing_key,
            &bot_id,
            "bot.ack_timeout",
            ctx,
            json!({ "ackId": id, "correlationKey": correlation_key }),
        )
        .await?;
        expired.push(id);
    }
    Ok(expired)
}

async fn maybe_expire_one(
    state: &crate::AppState,
    row: &sqlx::sqlite::SqliteRow,
) -> Result<AckView, ApiError> {
    let status: String = row.try_get("status")?;
    let expires: Option<DateTime<Utc>> = row.try_get("expires_at").ok().flatten();
    if status == "pending" && expires.map(|e| e <= Utc::now()).unwrap_or(false) {
        let _ = expire_pending_acks(state, Utc::now()).await?;
        let id: String = row.try_get("id")?;
        let refreshed = sqlx::query("SELECT * FROM bot_pending_acks WHERE id = ?")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
        return row_to_view(&refreshed);
    }
    row_to_view(row)
}

pub async fn get_ack(
    state: &crate::AppState,
    bot_id: &str,
    id: &str,
) -> Result<AckView, ApiError> {
    let row = sqlx::query("SELECT * FROM bot_pending_acks WHERE id = ? AND bot_id = ?")
        .bind(id)
        .bind(bot_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::NotFound("ack_not_found".to_string()))?;
    maybe_expire_one(state, &row).await
}

pub async fn cancel_ack(
    state: &crate::AppState,
    bot_id: &str,
    id: &str,
) -> Result<AckView, ApiError> {
    let row = sqlx::query("SELECT * FROM bot_pending_acks WHERE id = ? AND bot_id = ?")
        .bind(id)
        .bind(bot_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::NotFound("ack_not_found".to_string()))?;
    let status: String = row.try_get("status")?;
    if status != "pending" {
        return Err(ApiError::Conflict("ack_not_pending".to_string()));
    }
    sqlx::query(
        "UPDATE bot_pending_acks SET status = 'cancelled', resolved_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
    )
    .bind(id)
    .execute(&state.pool)
    .await?;
    let row = sqlx::query("SELECT * FROM bot_pending_acks WHERE id = ?")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    row_to_view(&row)
}

pub async fn receive_ack(
    state: &crate::AppState,
    bot_id: &str,
    id: &str,
) -> Result<AckView, ApiError> {
    let row = sqlx::query("SELECT * FROM bot_pending_acks WHERE id = ? AND bot_id = ?")
        .bind(id)
        .bind(bot_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::NotFound("ack_not_found".to_string()))?;
    let status: String = row.try_get("status")?;
    let correlation_key: String = row.try_get("correlation_key")?;
    if status == "acked" {
        return row_to_view(&row);
    }
    if status != "pending" {
        return Err(ApiError::Conflict("ack_not_pending".to_string()));
    }
    let res = sqlx::query(
        "UPDATE bot_pending_acks SET status = 'acked', resolved_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
    )
    .bind(id)
    .execute(&state.pool)
    .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::Conflict("ack_not_pending".to_string()));
    }
    let ctx = event_context(
        actor_kind("user", "", vec![]),
        "",
        None,
        None,
        None,
        None,
        Some(correlation_key.clone()),
    );
    append_event(
        &state.pool,
        &state.bot_signing_key,
        bot_id,
        "bot.ack_received",
        ctx,
        json!({ "ackId": id, "correlationKey": correlation_key }),
    )
    .await?;
    let row = sqlx::query("SELECT * FROM bot_pending_acks WHERE id = ?")
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    row_to_view(&row)
}
