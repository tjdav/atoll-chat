use crate::error::ApiError;
use chrono::{DateTime, Utc};
use rand::RngCore;
use sha2::{Digest, Sha256};
use serde_json::Value;
use sqlx::{Row, SqlitePool};

pub fn new_id(prefix: &str) -> String {
    format!("{}_{}", prefix, ulid::Ulid::new().to_string().to_lowercase())
}

pub fn random_token(prefix: &str, bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    format!(
        "{}_{}",
        prefix,
        base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, &buf)
    )
}

/// Stable SHA-256 token hash stored at rest (hex).
pub fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub fn parse_json<T: serde::de::DeserializeOwned>(value: Option<String>, default: T) -> T {
    value
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(default)
}

pub fn format_db_time(dt: DateTime<Utc>) -> String {
    dt.format("%Y-%m-%d %H:%M:%S%.f").to_string()
}

pub fn utc_now_string() -> String {
    format_db_time(Utc::now())
}

pub async fn ensure_bots_enabled(state: &crate::AppState) -> Result<(), ApiError> {
    if !state.config.bot.bots_enabled {
        return Err(ApiError::Forbidden("bots_disabled".to_string()));
    }
    Ok(())
}

pub async fn ensure_capsules_enabled(state: &crate::AppState) -> Result<(), ApiError> {
    if !state.config.bot.capsules_enabled {
        return Err(ApiError::Forbidden("capsules_disabled".to_string()));
    }
    Ok(())
}

pub async fn require_room_role(
    pool: &SqlitePool,
    room_id: &str,
    user_id: &str,
    roles: &[&str],
) -> Result<String, ApiError> {
    let role: Option<String> = sqlx::query_scalar(
        "SELECT role FROM room_members WHERE room_id = ? AND user_id = ?",
    )
    .bind(room_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    match role {
        Some(r) if roles.iter().any(|allowed| *allowed == r) => Ok(r),
        Some(_) => Err(ApiError::Forbidden("insufficient_room_role".to_string())),
        None => Err(ApiError::Forbidden("not_a_room_member".to_string())),
    }
}

pub async fn require_room_member(
    pool: &SqlitePool,
    room_id: &str,
    user_id: &str,
) -> Result<String, ApiError> {
    require_room_role(pool, room_id, user_id, &["owner", "admin", "moderator", "member"]).await
}

pub async fn room_exists(pool: &SqlitePool, room_id: &str) -> Result<bool, ApiError> {
    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM rooms WHERE id = ?")
        .bind(room_id)
        .fetch_optional(pool)
        .await?;
    Ok(exists.is_some())
}

/// Allocate a user sync sequence and record a bot sync event for later fetch.
pub async fn allocate_bot_sync_event(
    pool: &SqlitePool,
    user_id: &str,
    event_type: &str,
    payload: serde_json::Value,
) -> Result<i64, ApiError> {
    let mut tx = pool.begin().await?;
    let seq = crate::sync::allocate_user_seq(&mut tx, user_id)
        .await
        .map_err(|e| ApiError::Internal(e.into()))?;
    sqlx::query(
        "INSERT INTO bot_sync_events (id, user_id, user_seq, event_type, payload_json) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(new_id("bsync"))
    .bind(user_id)
    .bind(seq)
    .bind(event_type)
    .bind(payload.to_string())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(seq)
}

pub async fn audit(
    pool: &SqlitePool,
    actor_id: Option<&str>,
    action: &str,
    target_type: &str,
    target_id: Option<&str>,
    metadata: Option<serde_json::Value>,
) -> Result<(), ApiError> {
    let id = new_id("audit");
    let metadata_str = metadata.map(|v| v.to_string());
    sqlx::query(
        "INSERT INTO audit_log (id, actor_id, action, target_type, target_id, metadata) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(actor_id)
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(metadata_str)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn get_bot_status(pool: &SqlitePool, bot_id: &str) -> Result<Option<String>, ApiError> {
    Ok(sqlx::query_scalar("SELECT status FROM bot_identities WHERE id = ?")
        .bind(bot_id)
        .fetch_optional(pool)
        .await?)
}

pub async fn load_capsule_manifest_json(
    pool: &SqlitePool,
    version_id: &str,
) -> Result<serde_json::Value, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT v.*, c.name AS capsule_name, c.handle AS capsule_handle
        FROM bot_capsule_versions v
        JOIN bot_capsules c ON c.id = v.capsule_id
        WHERE v.id = ?
        "#,
    )
    .bind(version_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("capsule_version_not_found".to_string()))?;
    let capabilities: serde_json::Value =
        parse_json(row.try_get("capabilities_json").ok(), serde_json::json!([]));
    let commands: serde_json::Value =
        parse_json(row.try_get("commands_json").ok(), serde_json::json!([]));
    let settings: serde_json::Value =
        parse_json(row.try_get("settings_json").ok(), serde_json::json!([]));
    let surfaces: serde_json::Value =
        parse_json(row.try_get("surfaces_json").ok(), serde_json::json!([]));
    let actions: serde_json::Value =
        parse_json(row.try_get("actions_json").ok(), serde_json::json!([]));
    let asset_slots: serde_json::Value =
        parse_json(row.try_get("asset_slots_json").ok(), serde_json::json!([]));
    let allowlist: serde_json::Value =
        parse_json(row.try_get("network_allowlist_json").ok(), serde_json::json!([]));
    let encrypted: serde_json::Value = row
        .try_get::<Option<String>, _>("encrypted_bot_bundle_json")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(serde_json::json!({}));
    let ui_component_tag: Option<String> = row.try_get("ui_component_tag").ok();
    let ui_source: Option<String> = row.try_get("ui_source").ok();
    let provenance: Option<String> = row.try_get("recipe_provenance_json").ok();
    Ok(serde_json::json!({
        "schemaVersion": row.try_get::<String, _>("schema_version").unwrap_or_else(|_| "1.0".to_string()),
        "capsuleId": row.try_get::<String, _>("capsule_id").unwrap_or_default(),
        "version": row.try_get::<String, _>("version").unwrap_or_default(),
        "name": row.try_get::<String, _>("capsule_name").unwrap_or_default(),
        "handle": row.try_get::<String, _>("capsule_handle").unwrap_or_default(),
        "minRuntimeVersion": row.try_get::<String, _>("min_runtime_version").unwrap_or_default(),
        "minCatalogVersion": row.try_get::<String, _>("min_catalog_version").unwrap_or_default(),
        "capabilities": capabilities,
        "commands": commands,
        "settings": settings,
        "surfaces": surfaces,
        "actions": actions,
        "assetSlots": asset_slots,
        "networkAllowlist": allowlist,
        "recipeProvenance": provenance.and_then(|s| serde_json::from_str::<Value>(&s).ok()),
        "bot": { "encrypted": encrypted },
        "ui": {
            "componentTag": ui_component_tag.unwrap_or_default(),
            "source": ui_source.unwrap_or_default()
        },
        "visibility": "private"
    }))
}
