use crate::bot::commands::decode_ciphertext;
use crate::bot::events::{actor_kind, append_event, event_context};
use crate::bot::state::{authorize_state_access, parse_scope_string};
use crate::bot::util::new_id;
use crate::error::ApiError;
use chrono::{DateTime, Duration, Utc};
use cron::Schedule;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{Row, SqlitePool};
use std::str::FromStr;
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateTimerRequest {
    pub id: Option<String>,
    pub name: Option<String>,
    /// `recurring` (5-field cron), `once` (RFC3339), or `interval` (duration such as `60s`, `5m`, `1h`).
    pub kind: String,
    pub when: String,
    pub timezone: Option<String>,
    /// Scope path: `bot`, `room/{room_id}`, `user/{user_id}`, `session/{session_id}`, `user-room/{u}/{r}`.
    pub scope: String,
    pub catchup: Option<String>,
    pub payload: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TimerView {
    pub id: String,
    pub name: Option<String>,
    pub kind: String,
    pub schedule_when: String,
    pub timezone: Option<String>,
    pub scope: String,
    pub catchup: String,
    pub payload_ciphertext: Option<String>,
    pub status: String,
    pub next_fire_at: Option<DateTime<Utc>>,
    pub last_fired_at: Option<DateTime<Utc>>,
    pub fire_count: i64,
    pub created_at: DateTime<Utc>,
    pub cancelled_at: Option<DateTime<Utc>>,
}

fn parse_duration_secs(value: &str) -> Result<i64, ApiError> {
    let v = value.trim();
    if let Ok(secs) = v.parse::<i64>() {
        if secs > 0 {
            return Ok(secs);
        }
    }
    let (num, unit) = v.split_at(v.find(|c: char| !c.is_ascii_digit()).unwrap_or(v.len()));
    if num.is_empty() {
        return Err(ApiError::BadRequest("invalid_duration".to_string()));
    }
    let n: i64 = num.parse().map_err(|_| ApiError::BadRequest("invalid_duration".to_string()))?;
    let mult = match unit.trim() {
        "s" | "sec" | "secs" | "second" | "seconds" => 1,
        "m" | "min" | "mins" | "minute" | "minutes" => 60,
        "h" | "hr" | "hrs" | "hour" | "hours" => 3600,
        "d" | "day" | "days" => 86400,
        _ => return Err(ApiError::BadRequest("invalid_duration_unit".to_string())),
    };
    if n <= 0 {
        return Err(ApiError::BadRequest("invalid_duration".to_string()));
    }
    Ok(n * mult)
}

pub fn next_cron_after(expr: &str, after: DateTime<Utc>) -> Result<DateTime<Utc>, ApiError> {
    // Accept standard 5-field cron by prefixing a seconds field.
    let normalized = if expr.split_whitespace().count() == 5 {
        format!("0 {}", expr.split_whitespace().collect::<Vec<_>>().join(" "))
    } else {
        expr.to_string()
    };
    let schedule = Schedule::from_str(&normalized)
        .map_err(|_| ApiError::BadRequest("invalid_cron_expression".to_string()))?;
    schedule
        .after(&after)
        .next()
        .ok_or_else(|| ApiError::BadRequest("cron_has_no_future_run".to_string()))
}

pub fn validate_timezone(tz: Option<&str>) -> Result<Option<String>, ApiError> {
    match tz {
        None => Ok(None),
        Some(t) if t.trim().is_empty() => Ok(None),
        Some(t) => {
            let _: chrono_tz::Tz = t
                .parse()
                .map_err(|_| ApiError::BadRequest("invalid_timezone".to_string()))?;
            Ok(Some(t.to_string()))
        }
    }
}

pub fn compute_next_fire(
    kind: &str,
    when: &str,
    tz: &Option<String>,
    now: DateTime<Utc>,
) -> Result<DateTime<Utc>, ApiError> {
    match kind {
        "once" => DateTime::parse_from_rfc3339(when)
            .map(|d| d.with_timezone(&Utc))
            .map_err(|_| ApiError::BadRequest("invalid_rfc3339_timestamp".to_string())),
        "interval" => {
            let secs = parse_duration_secs(when)?;
            Ok(now + Duration::seconds(secs))
        }
        "recurring" => {
            let _ = validate_timezone(tz.as_deref())?;
            next_cron_after(when, now)
        }
        _ => Err(ApiError::BadRequest("invalid_timer_kind".to_string())),
    }
}

fn timer_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<TimerView, ApiError> {
    let payload: Option<Vec<u8>> = row.try_get("payload_ciphertext").ok();
    Ok(TimerView {
        id: row.try_get("id")?,
        name: row.try_get("name").ok(),
        kind: row.try_get("kind")?,
        schedule_when: row.try_get("schedule_when")?,
        timezone: row.try_get("timezone").ok(),
        scope: {
            let kind: String = row.try_get("scope_kind")?;
            let key: String = row.try_get("scope_key")?;
            if kind == "bot" {
                "bot".to_string()
            } else {
                format!("{kind}/{key}")
            }
        },
        catchup: row.try_get("catchup")?,
        payload_ciphertext: payload.map(|p| crate::bot::commands::encode_ciphertext(&p)),
        status: row.try_get("status")?,
        next_fire_at: row.try_get("next_fire_at").ok().flatten(),
        last_fired_at: row.try_get("last_fired_at").ok().flatten(),
        fire_count: row.try_get("fire_count")?,
        created_at: row.try_get("created_at")?,
        cancelled_at: row.try_get("cancelled_at").ok().flatten(),
    })
}

pub async fn create_timer(
    state: &crate::AppState,
    bot_id: &str,
    req: CreateTimerRequest,
) -> Result<TimerView, ApiError> {
    let scope = parse_scope_string(&req.scope)?;
    authorize_state_access(&state.pool, bot_id, &scope, "manage_schedules").await?;
    let catchup = req.catchup.unwrap_or_else(|| "skip".to_string());
    if !matches!(catchup.as_str(), "skip" | "coalesce" | "run-all" | "fire-once-if-still-relevant") {
        return Err(ApiError::BadRequest("invalid_catchup_policy".to_string()));
    }
    let timezone = validate_timezone(req.timezone.as_deref())?;
    let now = Utc::now();
    let next_fire_at = compute_next_fire(&req.kind, &req.when, &timezone, now)?;
    if req.kind == "once" && next_fire_at <= now {
        return Err(ApiError::BadRequest("timer_time_in_past".to_string()));
    }
    let payload_bytes = match req.payload {
        Some(p) => Some(decode_ciphertext(&p)?),
        None => None,
    };
    let timer_id = req.id.unwrap_or_else(|| new_id("tmr"));
    let mut conn = state.pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;
    let result: Result<sqlx::sqlite::SqliteRow, ApiError> = async {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM bot_timers WHERE bot_id = ? AND status = 'active'",
        )
        .bind(bot_id)
        .fetch_one(&mut *conn)
        .await?;
        if count >= state.config.bot.max_timers_per_bot as i64 {
            return Err(ApiError::Conflict("timer_limit_reached".to_string()));
        }
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM bot_timers WHERE id = ?")
            .bind(&timer_id)
            .fetch_optional(&mut *conn)
            .await?;
        if exists.is_some() {
            return Err(ApiError::Conflict("timer_id_exists".to_string()));
        }
        sqlx::query(
            r#"
            INSERT INTO bot_timers
                (id, bot_id, name, kind, schedule_when, timezone, scope_kind, scope_key,
                 catchup, payload_ciphertext, status, next_fire_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
            "#,
        )
        .bind(&timer_id)
        .bind(bot_id)
        .bind(&req.name)
        .bind(&req.kind)
        .bind(&req.when)
        .bind(&timezone)
        .bind(&scope.kind)
        .bind(&scope.key)
        .bind(&catchup)
        .bind(&payload_bytes)
        .bind(next_fire_at)
        .execute(&mut *conn)
        .await?;
        let row = sqlx::query("SELECT * FROM bot_timers WHERE id = ?")
            .bind(&timer_id)
            .fetch_one(&mut *conn)
            .await?;
        Ok(row)
    }
    .await;
    match result {
        Ok(row) => {
            sqlx::query("COMMIT").execute(&mut *conn).await?;
            timer_from_row(&row)
        }
        Err(err) => {
            let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
            Err(err)
        }
    }
}

pub async fn list_timers(pool: &SqlitePool, bot_id: &str) -> Result<Vec<TimerView>, ApiError> {
    let rows = sqlx::query("SELECT * FROM bot_timers WHERE bot_id = ? ORDER BY created_at DESC")
        .bind(bot_id)
        .fetch_all(pool)
        .await?;
    rows.iter().map(timer_from_row).collect()
}

pub async fn cancel_timer(
    state: &crate::AppState,
    bot_id: &str,
    timer_id: &str,
) -> Result<TimerView, ApiError> {
    let updated = sqlx::query(
        "UPDATE bot_timers SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP WHERE id = ? AND bot_id = ? AND status = 'active'",
    )
    .bind(timer_id)
    .bind(bot_id)
    .execute(&state.pool)
    .await?;
    if updated.rows_affected() == 0 {
        let exists: Option<String> = sqlx::query_scalar(
            "SELECT status FROM bot_timers WHERE id = ? AND bot_id = ?",
        )
        .bind(timer_id)
        .bind(bot_id)
        .fetch_optional(&state.pool)
        .await?;
        return Err(match exists {
            Some(_) => ApiError::Conflict("timer_not_active".to_string()),
            None => ApiError::NotFound("timer_not_found".to_string()),
        });
    }
    let row = sqlx::query("SELECT * FROM bot_timers WHERE id = ?")
        .bind(timer_id)
        .fetch_one(&state.pool)
        .await?;
    timer_from_row(&row)
}

/// Fire all due timers at a supplied clock instant. Returns fired timer IDs.
pub async fn fire_due_timers_at(
    state: &crate::AppState,
    now: DateTime<Utc>,
) -> Result<Vec<String>, ApiError> {
    fire_due_timers_with(&state.pool, &state.bot_signing_key, now).await
}

pub async fn fire_due_timers_with(
    pool: &SqlitePool,
    signing_key: &crate::bot_signing::ServerSigningKey,
    now: DateTime<Utc>,
) -> Result<Vec<String>, ApiError> {
    let rows = sqlx::query(
        "SELECT * FROM bot_timers WHERE status = 'active' AND next_fire_at IS NOT NULL AND next_fire_at <= ? ORDER BY next_fire_at ASC LIMIT 100",
    )
    .bind(now)
    .fetch_all(pool)
    .await?;
    let mut fired = Vec::new();
    for row in rows {
        let timer_id: String = row.try_get("id")?;
        let bot_id: String = row.try_get("bot_id")?;
        let name: Option<String> = row.try_get("name").ok();
        let kind: String = row.try_get("kind")?;
        let when: String = row.try_get("schedule_when")?;
        let tz: Option<String> = row.try_get("timezone").ok();
        let scope_kind: String = row.try_get("scope_kind")?;
        let scope_key: String = row.try_get("scope_key")?;
        let payload: Option<Vec<u8>> = row.try_get("payload_ciphertext").ok();
        let scheduled_at: DateTime<Utc> = row
            .try_get::<Option<DateTime<Utc>>, _>("next_fire_at")
            .ok()
            .flatten()
            .unwrap_or(now);
        let catch_up = scheduled_at + Duration::seconds(1) < now;
        let occurrence_id = new_id("occ");
        let room_id = if scope_kind == "room" {
            scope_key.clone()
        } else {
            String::new()
        };
        let actor = actor_kind("schedule", &timer_id, vec![]);
        let ctx = event_context(
            actor,
            &room_id,
            if scope_kind == "session" { Some(scope_key.clone()) } else { None },
            None,
            None,
            tz.clone(),
            Some(occurrence_id.clone()),
        );
        let payload_json = json!({
            "timerId": timer_id,
            "name": name,
            "occurrenceId": occurrence_id,
            "scheduledAt": scheduled_at.to_rfc3339(),
            "catchUp": catch_up,
            "scope": if scope_kind == "bot" { "bot".to_string() } else { format!("{scope_kind}/{scope_key}") },
            "payloadCiphertext": payload.as_ref().map(|p| crate::bot::commands::encode_ciphertext(p)),
        });
        append_event(
            pool,
            signing_key,
            &bot_id,
            "bot.timer_fired",
            ctx,
            payload_json,
        )
        .await?;
        if kind == "once" {
            sqlx::query(
                "UPDATE bot_timers SET status = 'fired', last_fired_at = ?, next_fire_at = NULL, fire_count = fire_count + 1 WHERE id = ?",
            )
            .bind(scheduled_at)
            .bind(&timer_id)
            .execute(pool)
            .await?;
        } else {
            let next = if kind == "interval" {
                now + Duration::seconds(parse_duration_secs(&when)?)
            } else {
                next_cron_after(&when, now)?
            };
            sqlx::query(
                "UPDATE bot_timers SET last_fired_at = ?, next_fire_at = ?, fire_count = fire_count + 1 WHERE id = ?",
            )
            .bind(scheduled_at)
            .bind(next)
            .bind(&timer_id)
            .execute(pool)
            .await?;
        }
        fired.push(timer_id);
    }
    Ok(fired)
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_interval_once_and_cron_next_fire() {
        let now = DateTime::parse_from_rfc3339("2026-12-30T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let interval = compute_next_fire("interval", "90s", &None, now).unwrap();
        assert_eq!(interval, now + Duration::seconds(90));
        let once_at = "2026-12-30T13:00:00Z";
        assert_eq!(
            compute_next_fire("once", once_at, &None, now).unwrap(),
            DateTime::parse_from_rfc3339(once_at).unwrap().with_timezone(&Utc)
        );
        let cron_next = compute_next_fire("recurring", "*/5 * * * *", &Some("UTC".into()), now).unwrap();
        assert_eq!(cron_next, now + Duration::minutes(5));
        assert!(validate_timezone(Some("Not/AZone")).is_err());
        assert!(compute_next_fire("interval", "0s", &None, now).is_err());
    }
}
