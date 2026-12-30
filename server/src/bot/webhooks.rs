use crate::bot::events::{actor_kind, append_event, event_context};
use crate::bot::grants::has_capability;
use crate::bot::util::{allocate_bot_sync_event, new_id, random_token};
use crate::error::ApiError;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

type HmacSha256 = Hmac<Sha256>;

const WEBHOOK_SECRET_INFO: &[u8] = b"bot-webhook-secret-v1";

#[derive(Debug, Serialize, ToSchema)]
pub struct WebhookView {
    pub id: String,
    pub bot_id: String,
    pub hook_id: String,
    pub url: String,
    pub status: String,
    pub secret_configured: bool,
    pub created_at: DateTime<Utc>,
    pub rotated_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    /// Returned only once on creation/rotation.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret: Option<String>,
}

pub fn webhook_url(state: &crate::AppState, hook_id: &str) -> String {
    let base = state
        .config
        .app_url
        .as_deref()
        .unwrap_or("http://localhost:8080")
        .trim_end_matches('/');
    format!("{base}/api/v1/webhooks/bot/{hook_id}")
}

pub async fn provision_webhook(
    state: &crate::AppState,
    bot_id: &str,
    secret_setting_key: Option<String>,
) -> Result<WebhookView, ApiError> {
    ensure_capability_any(state, bot_id, "receive_webhooks").await?;
    let hook_id = random_token("whk", 18);
    let secret = random_token("whsec", 32);
    let encrypted = state
        .bot_signing_key
        .seal_secret(WEBHOOK_SECRET_INFO, secret.as_bytes())
        .map_err(|e| ApiError::Internal(e))?;
    let id = new_id("wh");
    sqlx::query(
        "INSERT INTO bot_webhooks (id, bot_id, hook_id, status, secret_setting_key, secret_encrypted) VALUES (?, ?, ?, 'active', ?, ?)",
    )
    .bind(&id)
    .bind(bot_id)
    .bind(&hook_id)
    .bind(&secret_setting_key)
    .bind(&encrypted)
    .execute(&state.pool)
    .await?;
    let row = load_webhook_row(&state.pool, &id).await?;
    Ok(row_to_view(state, &row, Some(secret))?)
}

async fn ensure_capability_any(
    state: &crate::AppState,
    bot_id: &str,
    cap: &str,
) -> Result<(), ApiError> {
    let grants: Vec<String> = sqlx::query_scalar(
        "SELECT room_id FROM room_bot_grants WHERE bot_id = ? AND status = 'active'",
    )
    .bind(bot_id)
    .fetch_all(&state.pool)
    .await?;
    for rid in grants {
        if has_capability(&state.pool, bot_id, &rid, cap).await? {
            return Ok(());
        }
    }
    Err(ApiError::Forbidden(format!("missing_capability:{cap}")))
}

async fn load_webhook_row(
    pool: &SqlitePool,
    id: &str,
) -> Result<sqlx::sqlite::SqliteRow, ApiError> {
    sqlx::query("SELECT * FROM bot_webhooks WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| ApiError::NotFound("webhook_not_found".to_string()))
}

fn row_to_view(
    state: &crate::AppState,
    row: &sqlx::sqlite::SqliteRow,
    secret: Option<String>,
) -> Result<WebhookView, ApiError> {
    let hook_id: String = row.try_get("hook_id")?;
    Ok(WebhookView {
        id: row.try_get("id")?,
        bot_id: row.try_get("bot_id")?,
        url: webhook_url(state, &hook_id),
        hook_id,
        status: row.try_get("status")?,
        secret_configured: row
            .try_get::<Option<String>, _>("secret_encrypted")
            .ok()
            .flatten()
            .is_some(),
        created_at: row.try_get("created_at")?,
        rotated_at: row.try_get("rotated_at").ok().flatten(),
        revoked_at: row.try_get("revoked_at").ok().flatten(),
        secret,
    })
}

pub async fn list_webhooks(
    state: &crate::AppState,
    bot_id: &str,
) -> Result<Vec<WebhookView>, ApiError> {
    let rows = sqlx::query("SELECT * FROM bot_webhooks WHERE bot_id = ? ORDER BY created_at DESC")
        .bind(bot_id)
        .fetch_all(&state.pool)
        .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row_to_view(state, &row, None)?);
    }
    Ok(out)
}

pub async fn rotate_webhook_secret(
    state: &crate::AppState,
    bot_id: &str,
    hook_id: &str,
) -> Result<WebhookView, ApiError> {
    let row = sqlx::query("SELECT * FROM bot_webhooks WHERE bot_id = ? AND hook_id = ? AND status = 'active'")
        .bind(bot_id)
        .bind(hook_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::NotFound("webhook_not_found".to_string()))?;
    let id: String = row.try_get("id")?;
    let secret = random_token("whsec", 32);
    let encrypted = state
        .bot_signing_key
        .seal_secret(WEBHOOK_SECRET_INFO, secret.as_bytes())
        .map_err(|e| ApiError::Internal(e))?;
    sqlx::query(
        "UPDATE bot_webhooks SET secret_encrypted = ?, rotated_at = CURRENT_TIMESTAMP, secret_setting_key = NULL WHERE id = ?",
    )
    .bind(&encrypted)
    .bind(&id)
    .execute(&state.pool)
    .await?;
    let row = load_webhook_row(&state.pool, &id).await?;
    Ok(row_to_view(state, &row, Some(secret))?)
}

pub async fn receive_webhook(
    state: &crate::AppState,
    hook_id: &str,
    request_id: Option<&str>,
    signature_header: Option<&str>,
    room_id: Option<&str>,
    body: &[u8],
) -> Result<Value, ApiError> {
    if body.len() as u64 > state.config.bot.max_command_payload_bytes {
        return Err(ApiError::InternalCustom(
            axum::http::StatusCode::PAYLOAD_TOO_LARGE,
            "webhook_body_too_large".to_string(),
        ));
    }
    let row = sqlx::query(
        "SELECT id, bot_id, status, secret_encrypted FROM bot_webhooks WHERE hook_id = ?",
    )
    .bind(hook_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("webhook_not_found".to_string()))?;
    if row.try_get::<String, _>("status")? != "active" {
        return Err(ApiError::Gone("webhook_revoked".to_string()));
    }
    let bot_id: String = row.try_get("bot_id")?;
    let bot_status: Option<String> =
        sqlx::query_scalar("SELECT status FROM bot_identities WHERE id = ?")
            .bind(&bot_id)
            .fetch_optional(&state.pool)
            .await?;
    if bot_status.as_deref() != Some("active") {
        return Err(ApiError::Conflict("bot_not_active".to_string()));
    }
    ensure_capability_any(state, &bot_id, "receive_webhooks").await?;

    let request_id = request_id
        .map(str::to_string)
        .unwrap_or_else(|| random_token("whreq", 12));
    if request_id.len() > 128 {
        return Err(ApiError::BadRequest("invalid_request_id".to_string()));
    }
    // Rate limit per webhook per minute.
    let recent: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_webhook_replays WHERE hook_id = ? AND received_at > datetime('now', '-1 minute')",
    )
    .bind(hook_id)
    .fetch_one(&state.pool)
    .await?;
    if recent >= state.config.bot.max_webhooks_per_minute as i64 {
        return Err(ApiError::TooManyRequests {
            message: "webhook_rate_limited".to_string(),
            reset_at: Utc::now() + chrono::Duration::minutes(1),
        });
    }
    // Replay protection.
    let duplicate: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM bot_webhook_replays WHERE hook_id = ? AND request_id = ?",
    )
    .bind(hook_id)
    .bind(&request_id)
    .fetch_optional(&state.pool)
    .await?;
    if duplicate.is_some() {
        return Err(ApiError::Conflict("duplicate_webhook_request".to_string()));
    }
    let secret_encrypted: Option<String> = row.try_get("secret_encrypted").ok().flatten();
    let mut verified = false;
    if let Some(sealed) = secret_encrypted {
        let secret = state
            .bot_signing_key
            .open_secret(WEBHOOK_SECRET_INFO, &sealed)
            .map_err(ApiError::Internal)?;
        let sig = signature_header
            .ok_or_else(|| ApiError::Unauthorized("missing_webhook_signature".to_string()))?;
        let sig = sig.strip_prefix("sha256=").unwrap_or(sig);
        let mut mac = HmacSha256::new_from_slice(&secret)
            .map_err(|_| ApiError::Internal(anyhow::anyhow!("hmac key error")))?;
        mac.update(body);
        let expected = mac.finalize().into_bytes();
        let candidate = hex::decode(sig)
            .or_else(|_| URL_SAFE_NO_PAD.decode(sig))
            .map_err(|_| ApiError::Unauthorized("invalid_webhook_signature".to_string()))?;
        if candidate.as_slice() != expected.as_slice() {
            return Err(ApiError::Unauthorized("invalid_webhook_signature".to_string()));
        }
        verified = true;
    }
    sqlx::query(
        "INSERT INTO bot_webhook_replays (hook_id, request_id) VALUES (?, ?)",
    )
    .bind(hook_id)
    .bind(&request_id)
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "INSERT INTO bot_webhook_events (id, hook_id, request_id, status) VALUES (?, ?, ?, 202)",
    )
    .bind(new_id("whev"))
    .bind(hook_id)
    .bind(&request_id)
    .execute(&state.pool)
    .await?;

    let room = if let Some(rid) = room_id {
        rid.to_string()
    } else {
        sqlx::query_scalar::<_, String>(
            "SELECT room_id FROM room_bot_grants WHERE bot_id = ? AND status = 'active' ORDER BY created_at LIMIT 1",
        )
        .bind(&bot_id)
        .fetch_optional(&state.pool)
        .await?
        .unwrap_or_default()
    };
    let delivery_actor_id = String::new();
    let ctx = event_context(
        actor_kind("webhook", hook_id, vec![]),
        &room,
        None,
        None,
        None,
        None,
        Some(request_id.clone()),
    );
    let payload = json!({
        "hookId": hook_id,
        "requestId": request_id,
        "signatureVerified": verified,
        "bodyCiphertext": URL_SAFE_NO_PAD.encode(body),
        "contentEncoding": "base64url-opaque"
    });
    let envelope = append_event(
        &state.pool,
        &state.bot_signing_key,
        &bot_id,
        "bot.webhook_received",
        ctx,
        payload,
    )
    .await?;
    let _ = allocate_bot_sync_event(
        &state.pool,
        &delivery_actor_id,
        "bot.webhook.received",
        json!({ "webhookId": hook_id, "requestId": request_id }),
    )
    .await;
    let _ = envelope;
    Ok(json!({ "accepted": true, "eventId": envelope.event_id, "signatureVerified": verified }))
}
