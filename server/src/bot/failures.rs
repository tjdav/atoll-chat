use crate::bot::ops::{auto_suspend_bot, record_activity};
use crate::bot::util::{allocate_bot_sync_event, new_id};
use crate::error::ApiError;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct ReportEventOutcomeRequest {
    pub event_id: String,
    #[serde(default)]
    pub event_seq: Option<i64>,
    /// `processed`, `failed`, or `dead_letter`.
    pub outcome: String,
    #[serde(default)]
    pub attempts: Option<i64>,
    #[serde(default)]
    pub error_code: Option<String>,
    #[serde(default, alias = "error_message")]
    pub message: Option<String>,
}

fn truncate(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

pub async fn report_event_outcome(
    state: &crate::AppState,
    bot_id: &str,
    req: ReportEventOutcomeRequest,
) -> Result<Value, ApiError> {
    if req.event_id.trim().is_empty() || req.event_id.len() > 256 {
        return Err(ApiError::BadRequest("invalid_event_id".to_string()));
    }
    if !matches!(req.outcome.as_str(), "processed" | "failed" | "dead_letter") {
        return Err(ApiError::BadRequest("invalid_event_outcome".to_string()));
    }
    if req.outcome == "processed" {
        sqlx::query(
            r#"
            INSERT INTO bot_runtime_health (bot_id, consecutive_failures, last_success_at, updated_at)
            VALUES (?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT(bot_id) DO UPDATE SET
                consecutive_failures = 0,
                last_success_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
            "#,
        )
        .bind(bot_id)
        .execute(&state.pool)
        .await?;
        sqlx::query(
            "UPDATE bot_failures SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE bot_id = ? AND event_id = ? AND resolved_at IS NULL",
        )
        .bind(bot_id)
        .bind(&req.event_id)
        .execute(&state.pool)
        .await?;
        return Ok(json!({
            "botId": bot_id,
            "eventId": req.event_id,
            "outcome": "processed",
            "consecutiveFailures": 0,
            "autoSuspended": false
        }));
    }

    let dead_letter = req.outcome == "dead_letter";
    let status = if dead_letter {
        "dead_letter"
    } else {
        "retrying"
    };
    let error_message = req.message.as_deref().map(|m| truncate(m, 1024));
    let error_code = req.error_code.as_deref().map(|c| truncate(c, 128));

    let mut tx = state.pool.begin().await?;
    let existing_attempts: Option<i64> =
        sqlx::query_scalar("SELECT attempts FROM bot_failures WHERE bot_id = ? AND event_id = ?")
            .bind(bot_id)
            .bind(&req.event_id)
            .fetch_optional(&mut *tx)
            .await?;
    let attempts = req
        .attempts
        .unwrap_or_else(|| existing_attempts.unwrap_or(0) + 1)
        .max(1);
    sqlx::query(
        r#"
        INSERT INTO bot_failures
            (id, bot_id, event_id, event_seq, status, attempts, error_code, error_message, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(bot_id, event_id) DO UPDATE SET
            event_seq = COALESCE(excluded.event_seq, bot_failures.event_seq),
            status = CASE
                WHEN bot_failures.status = 'dead_letter' AND excluded.status = 'retrying'
                    THEN 'dead_letter'
                ELSE excluded.status
            END,
            attempts = MAX(bot_failures.attempts, excluded.attempts),
            error_code = excluded.error_code,
            error_message = excluded.error_message,
            updated_at = CURRENT_TIMESTAMP,
            dead_lettered_at = CASE
                WHEN excluded.status = 'dead_letter'
                    THEN COALESCE(bot_failures.dead_lettered_at, CURRENT_TIMESTAMP)
                ELSE bot_failures.dead_lettered_at
            END,
            resolved_at = NULL
        "#,
    )
    .bind(new_id("bfail"))
    .bind(bot_id)
    .bind(&req.event_id)
    .bind(req.event_seq)
    .bind(status)
    .bind(attempts)
    .bind(error_code.as_deref())
    .bind(error_message.as_deref())
    .execute(&mut *tx)
    .await?;
    let consecutive: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO bot_runtime_health (bot_id, consecutive_failures, last_failure_at, updated_at)
        VALUES (?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT(bot_id) DO UPDATE SET
            consecutive_failures = bot_runtime_health.consecutive_failures + 1,
            last_failure_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        RETURNING consecutive_failures
        "#,
    )
    .bind(bot_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    let _ = record_activity(
        &state.pool,
        bot_id,
        if dead_letter { "dead_letter" } else { "error" },
        json!({
            "eventId": req.event_id,
            "eventSeq": req.event_seq,
            "attempts": attempts,
            "errorCode": error_code,
            "message": error_message,
            "deadLetter": dead_letter,
            "consecutiveFailures": consecutive
        }),
    )
    .await;

    let bot_row = sqlx::query("SELECT owner_user_id, status FROM bot_identities WHERE id = ?")
        .bind(bot_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    let owner_user_id: String = bot_row.try_get("owner_user_id")?;
    let mut bot_status: String = bot_row.try_get("status")?;
    let threshold = state.config.bot.auto_suspend_failure_threshold.max(1) as i64;
    let mut auto_suspended = false;
    if bot_status == "active" && consecutive >= threshold {
        auto_suspend_bot(&state.pool, bot_id, "consecutive_failures").await?;
        auto_suspended = true;
        bot_status = "suspended".to_string();
        let _ = allocate_bot_sync_event(
            &state.pool,
            &owner_user_id,
            "bot.auto_suspended",
            json!({
                "botId": bot_id,
                "reason": "consecutive_failures",
                "consecutiveFailures": consecutive,
                "threshold": threshold
            }),
        )
        .await;
    }

    Ok(json!({
        "botId": bot_id,
        "eventId": req.event_id,
        "outcome": req.outcome,
        "status": status,
        "attempts": attempts,
        "consecutiveFailures": consecutive,
        "autoSuspended": auto_suspended,
        "botStatus": bot_status
    }))
}
