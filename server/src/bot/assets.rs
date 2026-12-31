use crate::bot::commands::{decode_ciphertext, encode_ciphertext};
use crate::bot::util::{new_id, require_room_role};
use crate::error::ApiError;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct AssetKeyWrapInput {
    /// `room-epoch` or `user`.
    pub recipient_kind: String,
    pub recipient_id: String,
    pub epoch: Option<i64>,
    pub wrapped_key: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UploadAssetRequest {
    pub scope_kind: String,
    pub scope_key: Option<String>,
    pub mime_type: String,
    pub size_bytes: Option<i64>,
    pub ciphertext: String,
    #[serde(default)]
    pub key_wraps: Vec<AssetKeyWrapInput>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AssetView {
    pub id: String,
    pub capsule_id: String,
    pub scope_kind: String,
    pub scope_key: String,
    pub uploaded_by: String,
    pub mime_type: String,
    pub size_bytes: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ciphertext: Option<String>,
    pub key_wraps: Vec<Value>,
    pub created_at: DateTime<Utc>,
}

async fn capsule_owner(pool: &SqlitePool, capsule_id: &str) -> Result<String, ApiError> {
    let owner: Option<String> =
        sqlx::query_scalar("SELECT owner_user_id FROM bot_capsules WHERE id = ?")
            .bind(capsule_id)
            .fetch_optional(pool)
            .await?;
    owner.ok_or_else(|| ApiError::NotFound("capsule_not_found".to_string()))
}

/// Resolves the room that owns a room- or session-scoped asset. Session
/// scope keys are session IDs; their room is looked up from `room_sessions`.
async fn scope_room_id(
    pool: &SqlitePool,
    scope_kind: &str,
    scope_key: &str,
) -> Result<Option<String>, ApiError> {
    match scope_kind {
        "room" if !scope_key.is_empty() => Ok(Some(scope_key.to_string())),
        "session" => {
            let room_id: Option<String> = sqlx::query_scalar(
                "SELECT room_id FROM room_sessions WHERE id = ?",
            )
            .bind(scope_key)
            .fetch_optional(pool)
            .await?;
            room_id
                .map(Some)
                .ok_or_else(|| ApiError::NotFound("session_not_found".to_string()))
        }
        _ => Ok(None),
    }
}

async fn authorized_uploader(
    pool: &SqlitePool,
    capsule_id: &str,
    user_id: &str,
    scope_kind: &str,
    scope_key: &str,
    scope_room: Option<&str>,
) -> Result<(), ApiError> {
    let owner = capsule_owner(pool, capsule_id).await?;
    if owner == user_id {
        return Ok(());
    }
    match scope_kind {
        "room" if !scope_key.is_empty() => {
            require_room_role(pool, scope_room.unwrap_or(scope_key), user_id, &["owner", "admin"])
                .await?;
            Ok(())
        }
        "session" => {
            let room_id = scope_room
                .ok_or_else(|| ApiError::Forbidden("not_asset_authorized".to_string()))?;
            require_room_role(pool, room_id, user_id, &["owner", "admin"]).await?;
            Ok(())
        }
        _ => Err(ApiError::Forbidden("not_asset_authorized".to_string())),
    }
}

pub async fn upload_asset(
    state: &crate::AppState,
    capsule_id: &str,
    user_id: &str,
    req: UploadAssetRequest,
) -> Result<AssetView, ApiError> {
    if !matches!(req.scope_kind.as_str(), "room" | "session" | "user") {
        return Err(ApiError::BadRequest("invalid_asset_scope".to_string()));
    }
    let scope_key = req.scope_key.clone().unwrap_or_default();
    if req.scope_kind != "user" && scope_key.is_empty() {
        return Err(ApiError::BadRequest("missing_scope_key".to_string()));
    }
    let scope_room = scope_room_id(&state.pool, &req.scope_kind, &scope_key).await?;
    authorized_uploader(
        &state.pool,
        capsule_id,
        user_id,
        &req.scope_kind,
        &scope_key,
        scope_room.as_deref(),
    )
    .await?;
    if let Some(room_id) = scope_room.as_deref() {
        for wrap in &req.key_wraps {
            if wrap.recipient_kind == "room-epoch" && wrap.recipient_id != room_id {
                return Err(ApiError::BadRequest("asset_wrap_scope_mismatch".to_string()));
            }
        }
    }
    if req.mime_type.is_empty() || req.mime_type.len() > 255 {
        return Err(ApiError::BadRequest("invalid_mime_type".to_string()));
    }
    let ciphertext = decode_ciphertext(&req.ciphertext)?;
    if ciphertext.is_empty() || ciphertext.len() as u64 > state.config.bot.max_asset_bytes {
        return Err(ApiError::InternalCustom(
            axum::http::StatusCode::PAYLOAD_TOO_LARGE,
            "asset_too_large".to_string(),
        ));
    }
    let size_bytes = req.size_bytes.unwrap_or(ciphertext.len() as i64);
    if size_bytes < 0 || size_bytes as u64 > state.config.bot.max_asset_bytes {
        return Err(ApiError::BadRequest("invalid_asset_size".to_string()));
    }
    let asset_id = new_id("asset");
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO bot_assets (id, capsule_id, scope_kind, scope_key, uploaded_by, mime_type, size_bytes, ciphertext) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&asset_id)
    .bind(capsule_id)
    .bind(&req.scope_kind)
    .bind(&scope_key)
    .bind(user_id)
    .bind(&req.mime_type)
    .bind(size_bytes)
    .bind(&ciphertext)
    .execute(&mut *tx)
    .await?;
    for wrap in &req.key_wraps {
        if !matches!(wrap.recipient_kind.as_str(), "room-epoch" | "user") {
            return Err(ApiError::BadRequest("invalid_wrap_recipient_kind".to_string()));
        }
        if wrap.recipient_id.is_empty() || wrap.wrapped_key.is_empty() {
            return Err(ApiError::BadRequest("invalid_key_wrap".to_string()));
        }
        sqlx::query(
            "INSERT INTO bot_asset_key_wraps (id, asset_id, recipient_kind, recipient_id, epoch, wrapped_key) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(new_id("akey"))
        .bind(&asset_id)
        .bind(&wrap.recipient_kind)
        .bind(&wrap.recipient_id)
        .bind(wrap.epoch)
        .bind(&wrap.wrapped_key)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    load_asset_view(&state.pool, capsule_id, &asset_id, false).await
}

pub async fn load_asset_view(
    pool: &SqlitePool,
    capsule_id: &str,
    asset_id: &str,
    include_ciphertext: bool,
) -> Result<AssetView, ApiError> {
    let row = sqlx::query(
        "SELECT id, capsule_id, scope_kind, scope_key, uploaded_by, mime_type, size_bytes, ciphertext, created_at FROM bot_assets WHERE id = ? AND capsule_id = ?",
    )
    .bind(asset_id)
    .bind(capsule_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("asset_not_found".to_string()))?;
    let wraps = sqlx::query(
        "SELECT recipient_kind, recipient_id, epoch, wrapped_key, created_at FROM bot_asset_key_wraps WHERE asset_id = ? ORDER BY created_at ASC",
    )
    .bind(asset_id)
    .fetch_all(pool)
    .await?;
    let mut wrap_views = Vec::new();
    for w in wraps {
        wrap_views.push(json!({
            "recipientKind": w.try_get::<String, _>("recipient_kind")?,
            "recipientId": w.try_get::<String, _>("recipient_id")?,
            "epoch": w.try_get::<Option<i64>, _>("epoch").ok().flatten(),
            "wrappedKey": w.try_get::<String, _>("wrapped_key")?,
            "createdAt": w.try_get::<DateTime<Utc>, _>("created_at").ok(),
        }));
    }
    let ciphertext: Vec<u8> = row.try_get("ciphertext")?;
    Ok(AssetView {
        id: row.try_get("id")?,
        capsule_id: row.try_get("capsule_id")?,
        scope_kind: row.try_get("scope_kind")?,
        scope_key: row.try_get("scope_key")?,
        uploaded_by: row.try_get("uploaded_by")?,
        mime_type: row.try_get("mime_type")?,
        size_bytes: row.try_get("size_bytes")?,
        ciphertext: include_ciphertext.then(|| encode_ciphertext(&ciphertext)),
        key_wraps: wrap_views,
        created_at: row.try_get("created_at")?,
    })
}

pub async fn get_asset_for_user(
    state: &crate::AppState,
    capsule_id: &str,
    asset_id: &str,
    user_id: &str,
) -> Result<AssetView, ApiError> {
    let owner = capsule_owner(&state.pool, capsule_id).await?;
    let asset = load_asset_view(&state.pool, capsule_id, asset_id, false).await?;
    let room_id = match asset.scope_kind.as_str() {
        "room" => Some(asset.scope_key.clone()),
        "session" => {
            let room: Option<String> = sqlx::query_scalar(
                "SELECT room_id FROM room_sessions WHERE id = ?",
            )
            .bind(&asset.scope_key)
            .fetch_optional(&state.pool)
            .await?;
            room
        }
        _ => None,
    };
    let authorized = if owner == user_id {
        true
    } else if asset.scope_kind == "user" {
        asset.scope_key == user_id || asset.scope_key.is_empty()
    } else if let Some(room_id) = room_id {
        // Room scope: grant active in room and user is room member.
        // Session scope additionally requires active participation in that session.
        let member: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?",
        )
        .bind(&room_id)
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?;
        if member.is_none() {
            false
        } else {
            let grant: Option<i64> = sqlx::query_scalar(
                "SELECT 1 FROM room_bot_grants g JOIN bot_identities b ON b.id = g.bot_id WHERE g.capsule_id = ? AND g.room_id = ? AND g.status = 'active'",
            )
            .bind(capsule_id)
            .bind(&room_id)
            .fetch_optional(&state.pool)
            .await?;
            if grant.is_none() {
                false
            } else if asset.scope_kind == "session" {
                state.occupancy.is_participant(&asset.scope_key, user_id).await
            } else {
                true
            }
        }
    } else {
        false
    };
    if !authorized {
        if asset.scope_kind == "session" {
            return Err(ApiError::Forbidden("not_a_session_participant".to_string()));
        }
        return Err(ApiError::Forbidden("asset_not_accessible".to_string()));
    }
    load_asset_view(&state.pool, capsule_id, asset_id, true).await
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BindAssetRequest {
    pub scope_kind: Option<String>,
    pub scope_key: Option<String>,
    pub asset_id: String,
}

pub async fn bind_asset_slot(
    state: &crate::AppState,
    capsule_id: &str,
    version: &str,
    slot_id: &str,
    user_id: &str,
    req: BindAssetRequest,
) -> Result<Value, ApiError> {
    let version_row = sqlx::query(
        "SELECT id, asset_slots_json FROM bot_capsule_versions WHERE capsule_id = ? AND version = ?",
    )
    .bind(capsule_id)
    .bind(version)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("capsule_version_not_found".to_string()))?;
    let version_id: String = version_row.try_get("id")?;
    let slots_raw: String = version_row.try_get("asset_slots_json")?;
    let slots: Vec<Value> = serde_json::from_str(&slots_raw).unwrap_or_default();
    let declared = slots
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(slot_id));
    let declared = declared.ok_or_else(|| ApiError::BadRequest("asset_slot_not_declared".to_string()))?;
    let declaration_scope = declared
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("room");
    let scope_kind = req.scope_kind.unwrap_or_else(|| declaration_scope.to_string());
    if scope_kind != declaration_scope {
        return Err(ApiError::BadRequest("asset_slot_scope_mismatch".to_string()));
    }
    let scope_key = req.scope_key.unwrap_or_default();
    let scope_room = scope_room_id(&state.pool, &scope_kind, &scope_key).await?;
    authorized_uploader(
        &state.pool,
        capsule_id,
        user_id,
        &scope_kind,
        &scope_key,
        scope_room.as_deref(),
    )
    .await?;
    let asset_row = sqlx::query(
        "SELECT scope_kind, scope_key, mime_type, size_bytes FROM bot_assets WHERE id = ? AND capsule_id = ?",
    )
    .bind(&req.asset_id)
    .bind(capsule_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("asset_not_found".to_string()))?;
    if asset_row.try_get::<String, _>("scope_kind")? != scope_kind
        || asset_row.try_get::<String, _>("scope_key")? != scope_key
    {
        return Err(ApiError::BadRequest("asset_scope_mismatch".to_string()));
    }
    if let Some(max_bytes) = declared.get("maxBytes").and_then(Value::as_i64) {
        if asset_row.try_get::<i64, _>("size_bytes")? > max_bytes {
            return Err(ApiError::BadRequest("asset_exceeds_slot_max_bytes".to_string()));
        }
    }
    if let Some(allowed) = declared.get("mimeTypes").and_then(Value::as_array) {
        if !allowed.is_empty() {
            let mime: String = asset_row.try_get("mime_type")?;
            if !allowed.iter().any(|v| v.as_str() == Some(mime.as_str())) {
                return Err(ApiError::BadRequest("asset_mime_not_allowed".to_string()));
            }
        }
    }
    sqlx::query(
        r#"
        INSERT INTO bot_asset_bindings
            (capsule_version_id, slot_id, scope_kind, scope_key, asset_id, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(capsule_version_id, slot_id, scope_kind, scope_key) DO UPDATE SET
            asset_id = excluded.asset_id,
            updated_by = excluded.updated_by,
            updated_at = CURRENT_TIMESTAMP
        "#,
    )
    .bind(&version_id)
    .bind(slot_id)
    .bind(&scope_kind)
    .bind(&scope_key)
    .bind(&req.asset_id)
    .bind(user_id)
    .execute(&state.pool)
    .await?;
    Ok(json!({
        "capsuleVersionId": version_id,
        "slotId": slot_id,
        "scopeKind": scope_kind,
        "scopeKey": scope_key,
        "assetId": req.asset_id
    }))
}

pub async fn list_asset_bindings(
    state: &crate::AppState,
    capsule_id: &str,
    version: &str,
    user_id: &str,
) -> Result<Vec<Value>, ApiError> {
    let version_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM bot_capsule_versions WHERE capsule_id = ? AND version = ?",
    )
    .bind(capsule_id)
    .bind(version)
    .fetch_optional(&state.pool)
    .await?;
    let version_id = version_id.ok_or_else(|| ApiError::NotFound("capsule_version_not_found".to_string()))?;
    if !crate::bot::capsules::capsule_accessible_by_user(&state.pool, capsule_id, user_id).await? {
        return Err(ApiError::Forbidden("capsule_not_accessible".to_string()));
    }
    let rows = sqlx::query(
        "SELECT slot_id, scope_kind, scope_key, asset_id, updated_by, updated_at FROM bot_asset_bindings WHERE capsule_version_id = ? ORDER BY slot_id ASC",
    )
    .bind(&version_id)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        let asset_id: String = row.try_get("asset_id")?;
        let asset = load_asset_view(&state.pool, capsule_id, &asset_id, false).await?;
        out.push(json!({
            "slotId": row.try_get::<String, _>("slot_id")?,
            "scopeKind": row.try_get::<String, _>("scope_kind")?,
            "scopeKey": row.try_get::<String, _>("scope_key")?,
            "assetId": asset_id,
            "asset": {
                "id": asset.id,
                "mimeType": asset.mime_type,
                "sizeBytes": asset.size_bytes,
                "keyWraps": asset.key_wraps,
            },
            "updatedBy": row.try_get::<String, _>("updated_by")?,
            "updatedAt": row.try_get::<DateTime<Utc>, _>("updated_at")?,
        }));
    }
    Ok(out)
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RewrapAssetKeyRequest {
    pub recipient_kind: String,
    pub recipient_id: String,
    pub epoch: Option<i64>,
    pub wrapped_key: String,
}

pub async fn add_asset_key_wrap(
    state: &crate::AppState,
    capsule_id: &str,
    asset_id: &str,
    user_id: &str,
    req: RewrapAssetKeyRequest,
) -> Result<Value, ApiError> {
    let asset = load_asset_view(&state.pool, capsule_id, asset_id, false).await?;
    if !matches!(req.recipient_kind.as_str(), "room-epoch" | "user") {
        return Err(ApiError::BadRequest("invalid_wrap_recipient_kind".to_string()));
    }
    if req.recipient_id.is_empty() || req.wrapped_key.is_empty() {
        return Err(ApiError::BadRequest("invalid_key_wrap".to_string()));
    }
    if req.recipient_kind == "room-epoch" {
        match asset.scope_kind.as_str() {
            "room" if req.recipient_id != asset.scope_key => {
                return Err(ApiError::BadRequest("asset_wrap_scope_mismatch".to_string()));
            }
            "session" => {
                let room_id: Option<String> = sqlx::query_scalar(
                    "SELECT room_id FROM room_sessions WHERE id = ?",
                )
                .bind(&asset.scope_key)
                .fetch_optional(&state.pool)
                .await?;
                if room_id.as_deref() != Some(req.recipient_id.as_str()) {
                    return Err(ApiError::BadRequest("asset_wrap_scope_mismatch".to_string()));
                }
            }
            "user" => {
                return Err(ApiError::BadRequest("asset_wrap_scope_mismatch".to_string()));
            }
            _ => {}
        }
    }
    let owner = capsule_owner(&state.pool, capsule_id).await?;
    let authorized = if owner == user_id {
        true
    } else if req.recipient_kind == "room-epoch" {
        let member: Option<String> = sqlx::query_scalar(
            "SELECT role FROM room_members WHERE room_id = ? AND user_id = ?",
        )
        .bind(&req.recipient_id)
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?;
        let granted: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM room_bot_grants WHERE capsule_id = ? AND room_id = ? AND status = 'active'",
        )
        .bind(capsule_id)
        .bind(&req.recipient_id)
        .fetch_optional(&state.pool)
        .await?;
        member.is_some() && granted.is_some()
    } else {
        req.recipient_id == user_id
    };
    if !authorized {
        return Err(ApiError::Forbidden("not_authorized_to_rewrap".to_string()));
    }
    sqlx::query(
        r#"
        INSERT INTO bot_asset_key_wraps (id, asset_id, recipient_kind, recipient_id, epoch, wrapped_key)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(asset_id, recipient_kind, recipient_id, epoch) DO UPDATE SET
            wrapped_key = excluded.wrapped_key,
            created_at = CURRENT_TIMESTAMP
        "#,
    )
    .bind(new_id("akey"))
    .bind(asset_id)
    .bind(&req.recipient_kind)
    .bind(&req.recipient_id)
    .bind(req.epoch)
    .bind(&req.wrapped_key)
    .execute(&state.pool)
    .await?;
    let _ = asset;
    Ok(json!({ "ok": true }))
}
