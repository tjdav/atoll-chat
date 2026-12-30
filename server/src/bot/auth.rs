use crate::bot::util::{hash_token, new_id};
use crate::error::ApiError;
use crate::AppState;
use axum::extract::FromRequestParts;
use axum::http::{header, request::Parts};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use sqlx::SqlitePool;
use utoipa::ToSchema;

#[derive(Debug, Clone)]
pub struct BotAuth {
    pub bot_id: String,
    pub capsule_id: String,
    pub owner_user_id: String,
    pub credential_id: String,
    pub display_name: String,
    pub handle: String,
}

#[derive(Debug, Clone)]
pub struct RuntimeAuth {
    pub runtime_id: String,
    pub enrollment_id: String,
}

fn extract_bearer(parts: &Parts) -> Result<String, ApiError> {
    let raw = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| ApiError::Unauthorized("unauthorized".to_string()))?;
    let token = raw
        .strip_prefix("Bearer ")
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or_else(|| ApiError::Unauthorized("unauthorized".to_string()))?;
    Ok(token.to_string())
}

impl FromRequestParts<AppState> for BotAuth {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let token = extract_bearer(parts)?;
        let token_hash = hash_token(&token);
        let row = sqlx::query(
            r#"
            SELECT c.id AS credential_id, c.bot_id, b.capsule_id, b.owner_user_id,
                   b.display_name, b.handle, b.status, b.disabled_at, b.suspended_at,
                   c.expires_at, c.revoked_at, cap.status AS capsule_status
            FROM bot_credentials c
            JOIN bot_identities b ON b.id = c.bot_id
            JOIN bot_capsules cap ON cap.id = b.capsule_id
            WHERE c.token_hash = ?
            "#,
        )
        .bind(&token_hash)
        .fetch_optional(&state.pool)
        .await?;
        let row = row.ok_or_else(|| ApiError::Unauthorized("invalid_bot_token".to_string()))?;
        let revoked_at: Option<DateTime<Utc>> = row.try_get("revoked_at").ok();
        if revoked_at.is_some() {
            return Err(ApiError::Unauthorized("bot_token_revoked".to_string()));
        }
        let expires_at: Option<DateTime<Utc>> = row.try_get("expires_at").ok();
        if expires_at.map(|e| e < Utc::now()).unwrap_or(false) {
            return Err(ApiError::Unauthorized("bot_token_expired".to_string()));
        }
        let status: String = row.try_get("status").unwrap_or_default();
        let capsule_status: String = row.try_get("capsule_status").unwrap_or_default();
        if status == "deleted" || status == "disabled" || capsule_status == "disabled" || capsule_status == "deleted" {
            return Err(ApiError::Forbidden("bot_disabled".to_string()));
        }
        if status == "suspended" {
            return Err(ApiError::Forbidden("bot_suspended".to_string()));
        }
        let killed: Option<i64> = sqlx::query_scalar("SELECT disabled FROM bot_kill_switch WHERE id = 1")
            .fetch_optional(&state.pool)
            .await?;
        if killed.unwrap_or(0) == 1 {
            return Err(ApiError::Forbidden("bots_kill_switched".to_string()));
        }
        let credential_id: String = row.try_get("credential_id").unwrap_or_default();
        let _ = sqlx::query("UPDATE bot_credentials SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(&credential_id)
            .execute(&state.pool)
            .await;
        Ok(Self {
            bot_id: row.try_get("bot_id").unwrap_or_default(),
            capsule_id: row.try_get("capsule_id").unwrap_or_default(),
            owner_user_id: row.try_get("owner_user_id").unwrap_or_default(),
            credential_id,
            display_name: row.try_get("display_name").unwrap_or_default(),
            handle: row.try_get("handle").unwrap_or_default(),
        })
    }
}

impl FromRequestParts<AppState> for RuntimeAuth {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let token = extract_bearer(parts)?;
        let token_hash = hash_token(&token);
        let row = sqlx::query(
            "SELECT id, runtime_id, status, revoked_at FROM runtime_enrollments WHERE credential_hash = ?",
        )
        .bind(&token_hash)
        .fetch_optional(&state.pool)
        .await?;
        let row = row.ok_or_else(|| ApiError::Unauthorized("invalid_runtime_token".to_string()))?;
        let status: String = row.try_get("status").unwrap_or_default();
        let revoked_at: Option<DateTime<Utc>> = row.try_get("revoked_at").ok();
        if status != "active" || revoked_at.is_some() {
            return Err(ApiError::Unauthorized("runtime_revoked".to_string()));
        }
        if !state.config.bot.bots_enabled {
            return Err(ApiError::Forbidden("bots_disabled".to_string()));
        }
        let id: String = row.try_get("id").unwrap_or_default();
        let _ = sqlx::query("UPDATE runtime_enrollments SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(&id)
            .execute(&state.pool)
            .await;
        Ok(Self {
            runtime_id: row.try_get("runtime_id").unwrap_or_default(),
            enrollment_id: id,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UserEncryptionKeyView {
    pub user_id: String,
    pub version: i64,
    pub encryption_pubkey: String,
    pub kt_leaf_index: Option<i64>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

pub async fn upsert_user_encryption_key(
    pool: &SqlitePool,
    user_id: &str,
    pubkey: &str,
    kt_leaf_index: Option<i64>,
) -> Result<UserEncryptionKeyView, ApiError> {
    let existing: Option<i64> = sqlx::query_scalar(
        "SELECT version FROM user_encryption_keys WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    let version = existing.unwrap_or(0) + 1;
    let now = Utc::now();
    sqlx::query(
        r#"
        INSERT INTO user_encryption_keys (user_id, version, pubkey, kt_leaf_index, created_at, updated_at)
        VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
            version = excluded.version,
            pubkey = excluded.pubkey,
            kt_leaf_index = excluded.kt_leaf_index,
            updated_at = CURRENT_TIMESTAMP
        "#,
    )
    .bind(user_id)
    .bind(version)
    .bind(pubkey)
    .bind(kt_leaf_index)
    .execute(pool)
    .await?;
    Ok(UserEncryptionKeyView {
        user_id: user_id.to_string(),
        version,
        encryption_pubkey: pubkey.to_string(),
        kt_leaf_index,
        created_at: now,
        updated_at: now,
    })
}

pub async fn get_active_bot_credential_for_runtime(
    pool: &SqlitePool,
    bot_id: &str,
) -> Result<Option<String>, ApiError> {
    let _ = bot_id;
    let _ = pool;
    Ok(None)
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BotCredentialView {
    pub id: String,
    pub label: Option<String>,
    pub created_at: DateTime<Utc>,
    pub expires_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub last_used_at: Option<DateTime<Utc>>,
    pub active: bool,
}

pub async fn list_bot_credentials(
    pool: &SqlitePool,
    bot_id: &str,
) -> Result<Vec<BotCredentialView>, ApiError> {
    let rows = sqlx::query(
        "SELECT id, label, created_at, expires_at, revoked_at, last_used_at FROM bot_credentials WHERE bot_id = ? ORDER BY created_at ASC, id ASC",
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        let expires_at: Option<DateTime<Utc>> = row.try_get("expires_at").ok().flatten();
        let revoked_at: Option<DateTime<Utc>> = row.try_get("revoked_at").ok().flatten();
        let active = revoked_at.is_none() && expires_at.map(|e| e > Utc::now()).unwrap_or(true);
        out.push(BotCredentialView {
            id: row.try_get("id")?,
            label: row.try_get("label").ok().flatten(),
            created_at: row.try_get("created_at")?,
            expires_at,
            revoked_at,
            last_used_at: row.try_get("last_used_at").ok().flatten(),
            active,
        });
    }
    Ok(out)
}

pub async fn revoke_bot_credential(
    pool: &SqlitePool,
    bot_id: &str,
    credential_id: &str,
) -> Result<BotCredentialView, ApiError> {
    let updated = sqlx::query(
        "UPDATE bot_credentials SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP) WHERE id = ? AND bot_id = ?",
    )
    .bind(credential_id)
    .bind(bot_id)
    .execute(pool)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::NotFound("bot_token_not_found".to_string()));
    }
    let row = sqlx::query(
        "SELECT id, label, created_at, expires_at, revoked_at, last_used_at FROM bot_credentials WHERE id = ? AND bot_id = ?",
    )
    .bind(credential_id)
    .bind(bot_id)
    .fetch_one(pool)
    .await?;
    let expires_at: Option<DateTime<Utc>> = row.try_get("expires_at").ok().flatten();
    let revoked_at: Option<DateTime<Utc>> = row.try_get("revoked_at").ok().flatten();
    let _ = row.try_get::<String, _>("id")?;
    Ok(BotCredentialView {
        id: row.try_get("id")?,
        label: row.try_get("label").ok().flatten(),
        created_at: row.try_get("created_at")?,
        expires_at,
        revoked_at,
        last_used_at: row.try_get("last_used_at").ok().flatten(),
        active: false,
    })
}

pub async fn create_bot_credential(
    pool: &SqlitePool,
    bot_id: &str,
    label: &str,
) -> Result<String, ApiError> {
    let token = crate::bot::util::random_token("bot", 32);
    let hash = hash_token(&token);
    sqlx::query(
        "INSERT INTO bot_credentials (id, bot_id, token_hash, label) VALUES (?, ?, ?, ?)",
    )
    .bind(new_id("bcred"))
    .bind(bot_id)
    .bind(hash)
    .bind(label)
    .execute(pool)
    .await?;
    Ok(token)
}
