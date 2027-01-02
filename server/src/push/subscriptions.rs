use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::Serialize;
use sqlx::SqlitePool;

use super::vapid::PushError;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct PushSubscription {
    pub id: String,
    pub user_id: String,
    pub device_id: Option<String>,
    pub platform: String,
    pub browser_id: Option<String>,
    pub endpoint: Option<String>,
    pub p256dh: Option<String>,
    pub auth: Option<String>,
    pub push_token: Option<String>,
    pub notification_preview_key: Option<String>,
    pub notification_previews_enabled: bool,
    pub voip_token: Option<String>,
    pub user_agent: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
}

use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
pub struct PushSubscriptionView {
    pub id: String,
    pub platform: String,
    pub browser_id: Option<String>,
    pub device_id: Option<String>,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub created_at: DateTime<Utc>,
    #[schema(value_type = Option<String>, example = "2026-10-12T00:00:00Z")]
    pub last_used_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct RegisterRequest {
    pub user_id: String,
    pub platform: String,
    pub device_id: Option<String>,
    pub endpoint: Option<String>,
    pub p256dh: Option<String>,
    pub auth: Option<String>,
    pub push_token: Option<String>,
    pub notification_preview_key: Option<String>,
    pub notification_previews_enabled: Option<bool>,
    pub voip_token: Option<String>,
    pub browser_id: Option<String>,
    pub user_agent: Option<String>,
}

pub async fn register_subscription(
    pool: &SqlitePool,
    req: RegisterRequest,
) -> Result<PushSubscriptionView, PushError> {
    let platform = req.platform.to_lowercase();
    if !matches!(platform.as_str(), "web" | "ios" | "android" | "desktop" | "unifiedpush") {
        return Err(PushError::InvalidPlatform(req.platform));
    }

    match platform.as_str() {
        "web" | "desktop" | "unifiedpush" => {
            if req.endpoint.as_deref().unwrap_or("").trim().is_empty() {
                return Err(PushError::MissingField("endpoint".to_string()));
            }
            if req.p256dh.as_deref().unwrap_or("").trim().is_empty() {
                return Err(PushError::MissingField("p256dh".to_string()));
            }
            if req.auth.as_deref().unwrap_or("").trim().is_empty() {
                return Err(PushError::MissingField("auth".to_string()));
            }
            if platform != "unifiedpush"
                && req.browser_id.as_deref().unwrap_or("").trim().is_empty()
            {
                return Err(PushError::MissingField("browser_id".to_string()));
            }
        }
        "ios" | "android" => {
            if req.push_token.as_deref().unwrap_or("").trim().is_empty() {
                return Err(PushError::MissingField("push_token".to_string()));
            }
        }
        _ => {}
    }

    let account_preview_override: Option<i64> =
        sqlx::query_scalar("SELECT notification_previews_enabled FROM users WHERE id = ?")
            .bind(&req.user_id)
            .fetch_one(pool)
            .await?;
    let preview_enabled = account_preview_override
        .map(|value| value != 0)
        .or(req.notification_previews_enabled);

    if platform == "ios" || platform == "android" {
        if let Some(ref token) = req.push_token {
            let existing: Option<PushSubscriptionView> = sqlx::query_as(
                r#"
                SELECT id, platform, browser_id, device_id, created_at, last_used_at
                FROM push_subscriptions
                WHERE user_id = ? AND platform = ? AND push_token = ? AND revoked_at IS NULL
                "#,
            )
            .bind(&req.user_id)
            .bind(&platform)
            .bind(token)
            .fetch_optional(pool)
            .await?;
            if let Some(existing_sub) = existing {
                let updated: PushSubscriptionView = sqlx::query_as(
                    r#"
                    UPDATE push_subscriptions
                    SET notification_preview_key = COALESCE(?, notification_preview_key),
                        notification_previews_enabled = COALESCE(?, notification_previews_enabled),
                        voip_token = COALESCE(?, voip_token),
                        device_id = COALESCE(?, device_id),
                        user_agent = COALESCE(?, user_agent),
                        last_used_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                    RETURNING id, platform, browser_id, device_id, created_at, last_used_at
                    "#,
                )
                .bind(&req.notification_preview_key)
                .bind(preview_enabled)
                .bind(&req.voip_token)
                .bind(&req.device_id)
                .bind(&req.user_agent)
                .bind(&existing_sub.id)
                .fetch_one(pool)
                .await?;
                return Ok(updated);
            }
        }
    }

    if platform == "web" || platform == "desktop" || platform == "unifiedpush" {
        let requested_endpoint = req.endpoint.as_deref().unwrap_or("");
        let requested_browser = req.browser_id.as_deref().unwrap_or("");
        let incoming_key = req
            .notification_preview_key
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());

        let mut tx = pool.begin().await?;
        let matches: Vec<(
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            DateTime<Utc>,
        )> = sqlx::query_as(
            r#"
            SELECT id, endpoint, browser_id, notification_preview_key, created_at
            FROM push_subscriptions
            WHERE user_id = ?
              AND revoked_at IS NULL
              AND platform IN ('web', 'desktop', 'unifiedpush')
              AND (endpoint = ? OR browser_id = ?)
            "#,
        )
        .bind(&req.user_id)
        .bind(requested_endpoint)
        .bind(requested_browser)
        .fetch_all(&mut *tx)
        .await?;

        if !matches.is_empty() {
            let mut ranked = matches;
            ranked.sort_by(|a, b| {
                let rank = |row: &(
                    String,
                    Option<String>,
                    Option<String>,
                    Option<String>,
                    DateTime<Utc>,
                )| {
                    let browser_match = row.2.as_deref() == Some(requested_browser);
                    let row_key = row
                        .3
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty());
                    let key_match = incoming_key.is_some() && row_key == incoming_key;
                    let endpoint_match = row.1.as_deref() == Some(requested_endpoint);
                    let has_key = row_key.is_some();
                    (
                        browser_match,
                        key_match,
                        endpoint_match,
                        has_key,
                        row.4.timestamp_millis(),
                    )
                };
                rank(b).cmp(&rank(a))
            });

            let canonical_id = ranked.remove(0).0;
            let updated: PushSubscriptionView = sqlx::query_as(
                r#"
                UPDATE push_subscriptions
                SET platform = ?,
                    endpoint = ?,
                    p256dh = ?,
                    auth = ?,
                    browser_id = ?,
                    user_agent = ?,
                    device_id = COALESCE(?, device_id),
                    notification_preview_key = COALESCE(?, notification_preview_key),
                    notification_previews_enabled = COALESCE(?, notification_previews_enabled),
                    last_used_at = CURRENT_TIMESTAMP
                WHERE id = ?
                RETURNING id, platform, browser_id, device_id, created_at, last_used_at
                "#,
            )
            .bind(&platform)
            .bind(&req.endpoint)
            .bind(&req.p256dh)
            .bind(&req.auth)
            .bind(&req.browser_id)
            .bind(&req.user_agent)
            .bind(&req.device_id)
            .bind(&req.notification_preview_key)
            .bind(preview_enabled)
            .bind(&canonical_id)
            .fetch_one(&mut *tx)
            .await?;

            // A browser subscription endpoint identifies one active web push
            // channel per user. Keep the canonical row and soft-revoke stale
            // duplicates so only one payload (with its preview key) is sent.
            for duplicate in ranked {
                sqlx::query(
                    "UPDATE push_subscriptions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND revoked_at IS NULL",
                )
                .bind(&duplicate.0)
                .execute(&mut *tx)
                .await?;
            }
            tx.commit().await?;
            return Ok(updated);
        }
        tx.commit().await?;
    }

    let mut id_bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut id_bytes);
    let id = URL_SAFE_NO_PAD.encode(id_bytes);

    let inserted: PushSubscriptionView = sqlx::query_as(
        r#"
        INSERT INTO push_subscriptions (
            id, user_id, device_id, platform, endpoint, p256dh, auth, push_token, notification_preview_key, notification_previews_enabled, voip_token, browser_id, user_agent
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING id, platform, browser_id, device_id, created_at, last_used_at
        "#,
    )
    .bind(&id)
    .bind(&req.user_id)
    .bind(&req.device_id)
    .bind(&platform)
    .bind(&req.endpoint)
    .bind(&req.p256dh)
    .bind(&req.auth)
    .bind(&req.push_token)
    .bind(&req.notification_preview_key)
    .bind(preview_enabled.unwrap_or(true))
    .bind(&req.voip_token)
    .bind(&req.browser_id)
    .bind(&req.user_agent)
    .fetch_one(pool)
    .await?;

    Ok(inserted)
}

/// Applies the account-level notification preview choice to every active
/// device subscription. After this call the users column is authoritative.
pub async fn set_notification_previews(
    pool: &SqlitePool,
    user_id: &str,
    enabled: bool,
) -> Result<(), PushError> {
    let mut tx = pool.begin().await?;
    let value = if enabled { 1_i64 } else { 0_i64 };
    sqlx::query("UPDATE users SET notification_previews_enabled = ? WHERE id = ?")
        .bind(value)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE push_subscriptions SET notification_previews_enabled = ? WHERE user_id = ? AND revoked_at IS NULL",
    )
    .bind(value)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Validates a UnifiedPush endpoint belongs to the instance's configured ntfy server.
pub fn validate_unifiedpush_endpoint(endpoint: &str, ntfy_url: &str) -> Result<(), PushError> {
    let endpoint_url = url::Url::parse(endpoint.trim())
        .map_err(|e| PushError::InvalidInput(format!("invalid UnifiedPush endpoint URL: {e}")))?;
    let ntfy = url::Url::parse(ntfy_url.trim())
        .map_err(|e| PushError::InvalidConfig(format!("invalid PUSH_NTFY_URL: {e}")))?;
    let same_scheme = endpoint_url.scheme() == ntfy.scheme();
    let same_host = endpoint_url.host_str() == ntfy.host_str();
    let same_port = endpoint_url.port_or_known_default() == ntfy.port_or_known_default();
    if !same_scheme || !same_host || !same_port {
        return Err(PushError::InvalidInput(
            "UnifiedPush endpoint must match the configured ntfy server".to_string(),
        ));
    }
    Ok(())
}

pub async fn list_subscriptions(
    pool: &SqlitePool,
    user_id: &str,
) -> Result<Vec<PushSubscriptionView>, PushError> {
    let rows: Vec<PushSubscriptionView> = sqlx::query_as(
        r#"
        SELECT id, platform, browser_id, device_id, created_at, last_used_at
        FROM push_subscriptions
        WHERE user_id = ? AND revoked_at IS NULL
        ORDER BY created_at DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    Ok(rows)
}

pub async fn revoke_subscription(
    pool: &SqlitePool,
    user_id: &str,
    subscription_id: &str,
) -> Result<(), PushError> {
    let mut tx = pool.begin().await?;

    let row: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM push_subscriptions WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
    )
    .bind(subscription_id)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;

    if row.is_none() {
        return Err(PushError::NotFound);
    }

    sqlx::query(
        "UPDATE push_subscriptions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?",
    )
    .bind(subscription_id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(())
}

pub async fn delete_for_device(
    tx: &mut sqlx::SqliteConnection,
    device_id: &str,
) -> Result<u64, PushError> {
    let res = sqlx::query("DELETE FROM push_subscriptions WHERE device_id = ?")
        .bind(device_id)
        .execute(tx)
        .await?;

    Ok(res.rows_affected())
}
