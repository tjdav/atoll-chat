use crate::bot::events::{actor_user, append_event, event_context};
use crate::bot::grants::{active_grant_scopes, has_capability};
use crate::bot::util::{allocate_bot_sync_event, new_id, require_room_role};
use crate::error::ApiError;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SettingDeclaration {
    pub key: String,
    #[serde(rename = "type")]
    pub field_type: String,
    pub scope: String,
    #[serde(default)]
    pub secret: bool,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub default: Option<Value>,
    pub label: Option<String>,
    pub description: Option<String>,
}

pub async fn load_declarations(
    pool: &SqlitePool,
    bot_id: &str,
) -> Result<Vec<SettingDeclaration>, ApiError> {
    let raw: Option<String> = sqlx::query_scalar(
        r#"
        SELECT v.settings_json
        FROM bot_identities b
        JOIN bot_capsules c ON c.id = b.capsule_id
        JOIN bot_capsule_versions v ON v.id = c.active_version_id
        WHERE b.id = ?
        "#,
    )
    .bind(bot_id)
    .fetch_optional(pool)
    .await?;
    let raw = raw.unwrap_or_else(|| "[]".to_string());
    serde_json::from_str::<Vec<SettingDeclaration>>(&raw)
        .map_err(|e| ApiError::Internal(anyhow::anyhow!("invalid settings declarations: {e}")))
}

pub fn find_declaration<'a>(
    declarations: &'a [SettingDeclaration],
    key: &str,
) -> Option<&'a SettingDeclaration> {
    declarations.iter().find(|d| d.key == key)
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct WriteSettingRequest {
    /// Ciphertext encrypted to the user-readable key (required for non-secret settings).
    pub value_encrypted_client: Option<String>,
    /// Ciphertext encrypted to the bot command key.
    pub value_encrypted_bot: String,
}

fn validate_write(decl: &SettingDeclaration, req: &WriteSettingRequest) -> Result<(), ApiError> {
    if req.value_encrypted_bot.is_empty() {
        return Err(ApiError::BadRequest("missing_bot_ciphertext".to_string()));
    }
    if decl.secret {
        if req.value_encrypted_client.is_some() {
            return Err(ApiError::BadRequest(
                "secret_setting_must_not_have_client_ciphertext".to_string(),
            ));
        }
    } else if req
        .value_encrypted_client
        .as_deref()
        .map(str::is_empty)
        .unwrap_or(true)
    {
        return Err(ApiError::BadRequest(
            "non_secret_setting_requires_client_ciphertext".to_string(),
        ));
    }
    Ok(())
}

pub async fn upsert_setting(
    pool: &SqlitePool,
    bot_id: &str,
    decl: &SettingDeclaration,
    scope_kind: &str,
    scope_id: &str,
    req: &WriteSettingRequest,
) -> Result<(), ApiError> {
    validate_write(decl, req)?;
    sqlx::query(
        r#"
        INSERT INTO bot_settings
            (id, bot_id, scope_kind, scope_id, key, is_secret, value_encrypted_client, value_encrypted_bot, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(bot_id, scope_kind, scope_id, key) DO UPDATE SET
            is_secret = excluded.is_secret,
            value_encrypted_client = excluded.value_encrypted_client,
            value_encrypted_bot = excluded.value_encrypted_bot,
            updated_at = CURRENT_TIMESTAMP
        "#,
    )
    .bind(new_id("bset"))
    .bind(bot_id)
    .bind(scope_kind)
    .bind(scope_id)
    .bind(&decl.key)
    .bind(if decl.secret { 1 } else { 0 })
    .bind(req.value_encrypted_client.as_deref())
    .bind(&req.value_encrypted_bot)
    .execute(pool)
    .await?;
    Ok(())
}

async fn notify_setting_changed(
    state: &crate::AppState,
    bot_id: &str,
    room_id: Option<&str>,
    actor_user_id: Option<&str>,
    scope_kind: &str,
    scope_id: &str,
    decl: &SettingDeclaration,
) -> Result<(), ApiError> {
    let payload = json!({
        "botId": bot_id,
        "key": decl.key,
        "scopeKind": scope_kind,
        "scopeId": scope_id,
        "secret": decl.secret,
        "isSecret": decl.secret,
    });
    if let Some(room_id) = room_id {
        let ctx = event_context(
            actor_user(actor_user_id.unwrap_or("system"), vec![], vec![]),
            room_id,
            None,
            None,
            None,
            None,
            None,
        );
        append_event(
            &state.pool,
            &state.bot_signing_key,
            bot_id,
            "bot.settings_updated",
            ctx,
            payload.clone(),
        )
        .await?;
    }
    // Sync hint: metadata only; never includes secret value.
    let targets: Vec<String> = match scope_kind {
        "user" => vec![scope_id.to_string()],
        "room" => {
            sqlx::query_scalar::<_, String>("SELECT user_id FROM room_members WHERE room_id = ?")
                .bind(scope_id)
                .fetch_all(&state.pool)
                .await
                .unwrap_or_default()
        }
        _ => Vec::new(),
    };
    for uid in targets {
        let _ = allocate_bot_sync_event(&state.pool, &uid, "bot.setting.updated", payload.clone()).await;
    }
    Ok(())
}

pub async fn write_user_setting(
    state: &crate::AppState,
    user_id: &str,
    bot_id: &str,
    key: &str,
    req: WriteSettingRequest,
) -> Result<Value, ApiError> {
    let decls = load_declarations(&state.pool, bot_id).await?;
    let decl = find_declaration(&decls, key)
        .ok_or_else(|| ApiError::NotFound("setting_not_declared".to_string()))?;
    if decl.scope != "user" {
        return Err(ApiError::Forbidden("setting_scope_mismatch".to_string()));
    }
    upsert_setting(&state.pool, bot_id, decl, "user", user_id, &req).await?;
    let row = sqlx::query(
        "SELECT is_secret, value_encrypted_client, updated_at FROM bot_settings WHERE bot_id = ? AND scope_kind = 'user' AND scope_id = ? AND key = ?",
    )
    .bind(bot_id)
    .bind(user_id)
    .bind(key)
    .fetch_one(&state.pool)
    .await?;
    let _ = notify_setting_changed(state, bot_id, None, Some(user_id), "user", user_id, decl).await;
    Ok(json!({
        "botId": bot_id,
        "key": key,
        "scopeKind": "user",
        "scopeId": user_id,
        "isSecret": row.try_get::<i64, _>("is_secret").unwrap_or(0) == 1,
        "valueEncryptedClient": row.try_get::<Option<String>, _>("value_encrypted_client").ok().flatten(),
        "updatedAt": row.try_get::<DateTime<Utc>, _>("updated_at").ok(),
    }))
}

pub async fn write_room_setting(
    state: &crate::AppState,
    room_id: &str,
    bot_id: &str,
    actor_user_id: &str,
    key: &str,
    req: WriteSettingRequest,
) -> Result<Value, ApiError> {
    require_room_role(&state.pool, room_id, actor_user_id, &["owner", "admin"]).await?;
    if active_grant_scopes(&state.pool, bot_id, room_id).await?.is_none() {
        return Err(ApiError::Forbidden("bot_not_granted_in_room".to_string()));
    }
    let decls = load_declarations(&state.pool, bot_id).await?;
    let decl = find_declaration(&decls, key)
        .ok_or_else(|| ApiError::NotFound("setting_not_declared".to_string()))?;
    if decl.scope != "room" {
        return Err(ApiError::Forbidden("setting_scope_mismatch".to_string()));
    }
    upsert_setting(&state.pool, bot_id, decl, "room", room_id, &req).await?;
    let row = sqlx::query(
        "SELECT is_secret, value_encrypted_client, updated_at FROM bot_settings WHERE bot_id = ? AND scope_kind = 'room' AND scope_id = ? AND key = ?",
    )
    .bind(bot_id)
    .bind(room_id)
    .bind(key)
    .fetch_one(&state.pool)
    .await?;
    let _ = notify_setting_changed(state, bot_id, Some(room_id), Some(actor_user_id), "room", room_id, decl).await;
    Ok(json!({
        "botId": bot_id,
        "key": key,
        "scopeKind": "room",
        "scopeId": room_id,
        "isSecret": row.try_get::<i64, _>("is_secret").unwrap_or(0) == 1,
        "valueEncryptedClient": row.try_get::<Option<String>, _>("value_encrypted_client").ok().flatten(),
        "updatedAt": row.try_get::<DateTime<Utc>, _>("updated_at").ok(),
    }))
}

pub async fn write_bot_setting(
    state: &crate::AppState,
    capsule_id: &str,
    actor_user_id: &str,
    key: &str,
    req: WriteSettingRequest,
) -> Result<Value, ApiError> {
    let owner_bot: Option<(String, String)> = sqlx::query_as(
        "SELECT c.owner_user_id, b.id FROM bot_capsules c JOIN bot_identities b ON b.capsule_id = c.id WHERE c.id = ?",
    )
    .bind(capsule_id)
    .fetch_optional(&state.pool)
    .await?;
    let (owner_id, bot_id) =
        owner_bot.ok_or_else(|| ApiError::NotFound("capsule_not_found".to_string()))?;
    if owner_id != actor_user_id {
        return Err(ApiError::Forbidden("not_capsule_owner".to_string()));
    }
    let decls = load_declarations(&state.pool, &bot_id).await?;
    let decl = find_declaration(&decls, key)
        .ok_or_else(|| ApiError::NotFound("setting_not_declared".to_string()))?;
    if decl.scope != "bot" {
        return Err(ApiError::Forbidden("setting_scope_mismatch".to_string()));
    }
    upsert_setting(&state.pool, &bot_id, decl, "bot", "", &req).await?;
    let _ = notify_setting_changed(state, &bot_id, None, Some(actor_user_id), "bot", "", decl).await;
    Ok(json!({
        "botId": bot_id,
        "key": key,
        "scopeKind": "bot",
        "scopeId": "",
        "isSecret": decl.secret,
    }))
}

async fn list_scoped_settings(
    state: &crate::AppState,
    bot_id: &str,
    scope_kind: &str,
    scope_id: &str,
) -> Result<Vec<Value>, ApiError> {
    let decls = load_declarations(&state.pool, bot_id).await?;
    let rows = sqlx::query(
        "SELECT key, is_secret, value_encrypted_client, updated_at FROM bot_settings WHERE bot_id = ? AND scope_kind = ? AND scope_id = ? ORDER BY key ASC",
    )
    .bind(bot_id)
    .bind(scope_kind)
    .bind(scope_id)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::new();
    for d in decls.into_iter().filter(|d| d.scope == scope_kind) {
        let existing = rows.iter().find(|r| {
            r.try_get::<String, _>("key").map(|k| k == d.key).unwrap_or(false)
        });
        if d.secret {
            out.push(json!({
                "key": d.key, "type": d.field_type, "scope": d.scope,
                "secret": true, "required": d.required, "label": d.label,
                "description": d.description, "isSet": existing.is_some(),
                "value": Value::Null
            }));
        } else {
            let value = existing
                .as_ref()
                .and_then(|r| r.try_get::<Option<String>, _>("value_encrypted_client").ok().flatten());
            out.push(json!({
                "key": d.key, "type": d.field_type, "scope": d.scope,
                "secret": false, "required": d.required, "label": d.label,
                "description": d.description, "isSet": existing.is_some(),
                "value": value
            }));
        }
    }
    Ok(out)
}

pub async fn list_user_settings(
    state: &crate::AppState,
    user_id: &str,
    bot_id: &str,
) -> Result<Vec<Value>, ApiError> {
    list_scoped_settings(state, bot_id, "user", user_id).await
}

pub async fn list_room_settings(
    state: &crate::AppState,
    room_id: &str,
    bot_id: &str,
    actor_user_id: &str,
) -> Result<Vec<Value>, ApiError> {
    require_room_role(&state.pool, room_id, actor_user_id, &["owner", "admin"]).await?;
    if active_grant_scopes(&state.pool, bot_id, room_id).await?.is_none() {
        return Err(ApiError::Forbidden("bot_not_granted_in_room".to_string()));
    }
    list_scoped_settings(state, bot_id, "room", room_id).await
}

pub async fn list_bot_settings_for_owner(
    state: &crate::AppState,
    capsule_id: &str,
    actor_user_id: &str,
) -> Result<Vec<Value>, ApiError> {
    let owner_bot: Option<(String, String)> = sqlx::query_as(
        "SELECT c.owner_user_id, b.id FROM bot_capsules c JOIN bot_identities b ON b.capsule_id = c.id WHERE c.id = ?",
    )
    .bind(capsule_id)
    .fetch_optional(&state.pool)
    .await?;
    let (owner_id, bot_id) =
        owner_bot.ok_or_else(|| ApiError::NotFound("capsule_not_found".to_string()))?;
    if owner_id != actor_user_id {
        return Err(ApiError::Forbidden("not_capsule_owner".to_string()));
    }
    list_scoped_settings(state, &bot_id, "bot", "").await
}

pub async fn get_user_setting(
    state: &crate::AppState,
    user_id: &str,
    bot_id: &str,
    key: &str,
) -> Result<Value, ApiError> {
    let decls = load_declarations(&state.pool, bot_id).await?;
    let decl = find_declaration(&decls, key)
        .ok_or_else(|| ApiError::NotFound("setting_not_declared".to_string()))?;
    if decl.scope != "user" {
        return Err(ApiError::Forbidden("setting_scope_mismatch".to_string()));
    }
    let row = sqlx::query(
        "SELECT is_secret, value_encrypted_client, updated_at FROM bot_settings WHERE bot_id = ? AND scope_kind = 'user' AND scope_id = ? AND key = ?",
    )
    .bind(bot_id)
    .bind(user_id)
    .bind(key)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("setting_not_set".to_string()))?;
    Ok(json!({
        "botId": bot_id, "key": key, "scopeKind": "user", "scopeId": user_id,
        "secret": decl.secret,
        "isSecret": row.try_get::<i64, _>("is_secret").unwrap_or(0) == 1,
        "value": if decl.secret { Value::Null } else { row.try_get::<Option<String>, _>("value_encrypted_client").ok().flatten().map(Value::String).unwrap_or(Value::Null) },
        "updatedAt": row.try_get::<DateTime<Utc>, _>("updated_at").ok(),
    }))
}

/// Runtime-facing settings fetch: includes bot-encrypted values, never client values.
pub async fn list_bot_settings(
    state: &crate::AppState,
    bot_id: &str,
    scope_kind: Option<&str>,
    scope_id: Option<&str>,
) -> Result<Vec<Value>, ApiError> {
    let rows = sqlx::query(
        r#"
        SELECT key, scope_kind, scope_id, is_secret, value_encrypted_bot, updated_at
        FROM bot_settings
        WHERE bot_id = ?
          AND (? IS NULL OR scope_kind = ?)
          AND (? IS NULL OR scope_id = ?)
        ORDER BY key ASC
        "#,
    )
    .bind(bot_id)
    .bind(scope_kind)
    .bind(scope_kind)
    .bind(scope_id)
    .bind(scope_id)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(json!({
            "key": row.try_get::<String, _>("key").unwrap_or_default(),
            "scopeKind": row.try_get::<String, _>("scope_kind").unwrap_or_default(),
            "scopeId": row.try_get::<String, _>("scope_id").unwrap_or_default(),
            "isSecret": row.try_get::<i64, _>("is_secret").unwrap_or(0) == 1,
            "valueEncryptedBot": row.try_get::<Option<String>, _>("value_encrypted_bot").ok().flatten().unwrap_or_default(),
            "updatedAt": row.try_get::<DateTime<Utc>, _>("updated_at").ok(),
        }));
    }
    Ok(out)
}

pub async fn get_bot_setting(
    state: &crate::AppState,
    bot_id: &str,
    key: &str,
    scope_kind: Option<&str>,
    scope_id: Option<&str>,
) -> Result<Value, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT key, scope_kind, scope_id, is_secret, value_encrypted_bot, updated_at
        FROM bot_settings
        WHERE bot_id = ? AND key = ?
          AND (? IS NULL OR scope_kind = ?)
          AND (? IS NULL OR scope_id = ?)
        ORDER BY updated_at DESC LIMIT 1
        "#,
    )
    .bind(bot_id)
    .bind(key)
    .bind(scope_kind)
    .bind(scope_kind)
    .bind(scope_id)
    .bind(scope_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("setting_not_set".to_string()))?;
    Ok(json!({
        "key": row.try_get::<String, _>("key")?,
        "scopeKind": row.try_get::<String, _>("scope_kind")?,
        "scopeId": row.try_get::<String, _>("scope_id")?,
        "isSecret": row.try_get::<i64, _>("is_secret").unwrap_or(0) == 1,
        "valueEncryptedBot": row.try_get::<Option<String>, _>("value_encrypted_bot").ok().flatten().unwrap_or_default(),
        "updatedAt": row.try_get::<DateTime<Utc>, _>("updated_at").ok(),
    }))
}

pub async fn runtime_write_setting(
    state: &crate::AppState,
    bot_id: &str,
    key: &str,
    scope_kind: &str,
    scope_id: &str,
    value_encrypted_bot: String,
    value_encrypted_client: Option<String>,
) -> Result<Value, ApiError> {
    if !matches!(scope_kind, "bot" | "room" | "user") {
        return Err(ApiError::BadRequest("invalid_scope_kind".to_string()));
    }
    if !ctx_capability_allowed(&state.pool, bot_id, scope_kind, scope_id).await? {
        return Err(ApiError::Forbidden("setting_scope_not_authorized".to_string()));
    }
    let decls = load_declarations(&state.pool, bot_id).await?;
    let decl = find_declaration(&decls, key)
        .ok_or_else(|| ApiError::NotFound("setting_not_declared".to_string()))?;
    if decl.scope != scope_kind {
        return Err(ApiError::Forbidden("setting_scope_mismatch".to_string()));
    }
    let req = WriteSettingRequest {
        value_encrypted_client,
        value_encrypted_bot,
    };
    upsert_setting(&state.pool, bot_id, decl, scope_kind, scope_id, &req).await?;
    Ok(json!({ "ok": true, "key": key, "scopeKind": scope_kind, "scopeId": scope_id }))
}

async fn ctx_capability_allowed(
    pool: &SqlitePool,
    bot_id: &str,
    scope_kind: &str,
    scope_id: &str,
) -> Result<bool, ApiError> {
    if scope_kind == "bot" {
        return Ok(true);
    }
    let room_ids: Vec<String> = sqlx::query_scalar(
        "SELECT room_id FROM room_bot_grants WHERE bot_id = ? AND status = 'active'",
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    for room_id in room_ids {
        if (scope_kind == "room" && scope_id == room_id)
            || (scope_kind == "user" && has_capability(pool, bot_id, &room_id, "manage_state").await?)
        {
            if has_capability(pool, bot_id, &room_id, "manage_state").await? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}
