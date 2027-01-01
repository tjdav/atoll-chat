use crate::auth::AuthUser;
use crate::bot::auth::{upsert_user_encryption_key, UserEncryptionKeyView};
use crate::bot::messages::{
    self, PublisherKeyView, PublishPublisherKeyRequest, UpdateBotPreferenceRequest,
    UserMessageView,
};
use crate::bot::settings::{self, WriteSettingRequest};
use crate::bot::util::{audit, require_room_member};
use crate::error::{ApiError, ErrorResponse};
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Value};
use utoipa::{IntoParams, ToSchema};

#[derive(Debug, Deserialize, ToSchema)]
pub struct SetEncryptionKeyRequest {
    pub encryption_pubkey: String,
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/encryption-key",
    tag = "Bot User",
    responses(
        (status = 200, description = "User X25519 encryption key", body = UserEncryptionKeyView),
        (status = 404, description = "Not registered", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_encryption_key(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<UserEncryptionKeyView>, ApiError> {
    let row = sqlx::query_as::<_, (String, i64, String, Option<i64>, chrono::DateTime<chrono::Utc>, chrono::DateTime<chrono::Utc>)>(
        "SELECT user_id, version, pubkey, kt_leaf_index, created_at, updated_at FROM user_encryption_keys WHERE user_id = ?",
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("encryption_key_not_registered".to_string()))?;
    Ok(Json(UserEncryptionKeyView {
        user_id: row.0,
        version: row.1,
        encryption_pubkey: row.2,
        kt_leaf_index: row.3,
        created_at: row.4,
        updated_at: row.5,
    }))
}

#[utoipa::path(
    put,
    path = "/api/v1/users/me/encryption-key",
    tag = "Bot User",
    request_body = SetEncryptionKeyRequest,
    responses(
        (status = 200, description = "Updated encryption key", body = UserEncryptionKeyView),
        (status = 400, description = "Invalid key", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn put_encryption_key(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<SetEncryptionKeyRequest>,
) -> Result<Json<UserEncryptionKeyView>, ApiError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(req.encryption_pubkey.trim())
        .map_err(|_| ApiError::BadRequest("invalid_encryption_pubkey".to_string()))?;
    if bytes.len() != 32 {
        return Err(ApiError::BadRequest("invalid_encryption_pubkey".to_string()));
    }
    let pubkey = req.encryption_pubkey.trim();
    let existing_version: Option<i64> = sqlx::query_scalar(
        "SELECT version FROM user_encryption_keys WHERE user_id = ?",
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.pool)
    .await?;
    let next_version = existing_version.unwrap_or(0) + 1;
    let user_identity: Option<(String, String)> = sqlx::query_as(
        "SELECT username_token, identity_pubkey FROM users WHERE id = ?",
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.pool)
    .await?;
    let view = if state.config.key_transparency_enabled {
        let (username_token, identity_pubkey) =
            user_identity.ok_or_else(|| ApiError::NotFound("user_not_found".to_string()))?;
        let mut tx = state.pool.begin().await?;
        let leaf_index = crate::key_transparency::log::append_encryption_key_leaf(
            &mut tx,
            &auth.user_id,
            &username_token,
            &identity_pubkey,
            pubkey,
            next_version,
        )
        .await?;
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
        .bind(&auth.user_id)
        .bind(next_version)
        .bind(pubkey)
        .bind(leaf_index)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        let row = sqlx::query_as::<_, (String, i64, String, Option<i64>, chrono::DateTime<chrono::Utc>, chrono::DateTime<chrono::Utc>)>(
            "SELECT user_id, version, pubkey, kt_leaf_index, created_at, updated_at FROM user_encryption_keys WHERE user_id = ?",
        )
        .bind(&auth.user_id)
        .fetch_one(&state.pool)
        .await?;
        UserEncryptionKeyView {
            user_id: row.0,
            version: row.1,
            encryption_pubkey: row.2,
            kt_leaf_index: row.3,
            created_at: row.4,
            updated_at: row.5,
        }
    } else {
        upsert_user_encryption_key(&state.pool, &auth.user_id, pubkey, None).await?
    };
    audit(
        &state.pool,
        Some(&auth.user_id),
        "bot.user.encryption_key.update",
        "user",
        Some(&auth.user_id),
        Some(json!({ "version": view.version })),
    )
    .await?;
    Ok(Json(view))
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/bots/{bot_id}/settings",
    tag = "Bot Settings",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses(
        (status = 200, description = "User-scoped settings declarations/values"),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_user_settings(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let items = settings::list_user_settings(&state, &auth.user_id, &bot_id).await?;
    Ok(Json(json!({ "settings": items })))
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/bots/{bot_id}/settings/{key}",
    tag = "Bot Settings",
    params(
        ("bot_id" = String, Path, description = "Bot ID"),
        ("key" = String, Path, description = "Setting key")
    ),
    responses(
        (status = 200, description = "User setting"),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_user_setting(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((bot_id, key)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        settings::get_user_setting(&state, &auth.user_id, &bot_id, &key).await?,
    ))
}

#[utoipa::path(
    put,
    path = "/api/v1/users/me/bots/{bot_id}/settings/{key}",
    tag = "Bot Settings",
    params(
        ("bot_id" = String, Path, description = "Bot ID"),
        ("key" = String, Path, description = "Setting key")
    ),
    request_body = WriteSettingRequest,
    responses(
        (status = 200, description = "Setting updated"),
        (status = 400, description = "Invalid setting write", body = ErrorResponse),
        (status = 403, description = "Scope mismatch", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn put_user_setting(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((bot_id, key)): Path<(String, String)>,
    Json(req): Json<WriteSettingRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        settings::write_user_setting(&state, &auth.user_id, &bot_id, &key, req).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{room_id}/bots/{bot_id}/settings",
    tag = "Bot Settings",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("bot_id" = String, Path, description = "Bot ID")
    ),
    responses(
        (status = 200, description = "Room-scoped settings declarations/values"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_room_settings(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, bot_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let items = settings::list_room_settings(&state, &room_id, &bot_id, &auth.user_id).await?;
    Ok(Json(json!({ "settings": items })))
}

#[utoipa::path(
    put,
    path = "/api/v1/rooms/{room_id}/bots/{bot_id}/settings/{key}",
    tag = "Bot Settings",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("bot_id" = String, Path, description = "Bot ID"),
        ("key" = String, Path, description = "Setting key")
    ),
    request_body = WriteSettingRequest,
    responses(
        (status = 200, description = "Room setting updated"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn put_room_setting(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, bot_id, key)): Path<(String, String, String)>,
    Json(req): Json<WriteSettingRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        settings::write_room_setting(&state, &room_id, &bot_id, &auth.user_id, &key, req).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/capsules/{capsule_id}/settings",
    tag = "Bot Settings",
    params(("capsule_id" = String, Path, description = "Capsule ID")),
    responses(
        (status = 200, description = "Bot-scoped settings declarations/values"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_bot_settings(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(capsule_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let items = settings::list_bot_settings_for_owner(&state, &capsule_id, &auth.user_id).await?;
    Ok(Json(json!({ "settings": items })))
}

#[utoipa::path(
    put,
    path = "/api/v1/capsules/{capsule_id}/settings/{key}",
    tag = "Bot Settings",
    params(
        ("capsule_id" = String, Path, description = "Capsule ID"),
        ("key" = String, Path, description = "Setting key")
    ),
    request_body = WriteSettingRequest,
    responses(
        (status = 200, description = "Bot setting updated"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn put_bot_setting(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((capsule_id, key)): Path<(String, String)>,
    Json(req): Json<WriteSettingRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        settings::write_bot_setting(&state, &capsule_id, &auth.user_id, &key, req).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/bot-inbox",
    tag = "Bot User",
    responses(
        (status = 200, description = "Bot inbox threads"),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_inbox_threads(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let threads = messages::list_user_inbox_threads(&state.pool, &auth.user_id).await?;
    Ok(Json(json!({ "threads": threads })))
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/bot-inbox/{bot_id}",
    tag = "Bot User",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses(
        (status = 200, description = "Inbox messages", body = Vec<UserMessageView>),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_inbox_messages(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
) -> Result<Json<Vec<UserMessageView>>, ApiError> {
    Ok(Json(
        messages::list_user_inbox_messages(&state.pool, &auth.user_id, &bot_id).await?,
    ))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct AckInboxRequest {
    pub message_ids: Vec<String>,
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/bot-inbox/{bot_id}/ack",
    tag = "Bot User",
    params(("bot_id" = String, Path, description = "Bot ID")),
    request_body = AckInboxRequest,
    responses(
        (status = 200, description = "Acknowledged messages"),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn ack_inbox_messages(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
    Json(req): Json<AckInboxRequest>,
) -> Result<Json<Value>, ApiError> {
    let count = messages::ack_user_inbox_messages(&state.pool, &auth.user_id, &bot_id, req.message_ids).await?;
    Ok(Json(json!({ "acknowledged": count })))
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/bots/{bot_id}/preferences",
    tag = "Bot User",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses(
        (status = 200, description = "Current bot preferences for this user"),
        (status = 404, description = "Bot not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_bot_preferences(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        messages::get_user_bot_preference(&state.pool, &auth.user_id, &bot_id).await?,
    ))
}

#[utoipa::path(
    put,
    path = "/api/v1/users/me/bots/{bot_id}/preferences",
    tag = "Bot User",
    params(("bot_id" = String, Path, description = "Bot ID")),
    request_body = UpdateBotPreferenceRequest,
    responses(
        (status = 200, description = "Bot preferences updated"),
        (status = 404, description = "Bot not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn update_bot_preferences(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
    Json(req): Json<UpdateBotPreferenceRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        messages::update_user_bot_preference(&state.pool, &auth.user_id, &bot_id, req).await?,
    ))
}


#[derive(Debug, Deserialize, IntoParams)]
pub struct PublisherKeyQuery {
    pub epoch: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{room_id}/publisher-keys",
    tag = "Bot Messaging",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        PublisherKeyQuery
    ),
    responses(
        (status = 200, description = "Publisher keys for epoch"),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_publisher_keys(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
    axum::extract::Query(query): axum::extract::Query<PublisherKeyQuery>,
) -> Result<Json<Value>, ApiError> {
    require_room_member(&state.pool, &room_id, &auth.user_id).await?;
    let (epoch, keys) = messages::list_publisher_keys(&state.pool, &room_id, query.epoch).await?;
    Ok(Json(json!({ "roomId": room_id, "epoch": epoch, "keys": keys })))
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{room_id}/publisher-keys",
    tag = "Bot Messaging",
    params(("room_id" = String, Path, description = "Room ID")),
    request_body = PublishPublisherKeyRequest,
    responses(
        (status = 200, description = "Publisher key published", body = PublisherKeyView),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn publish_publisher_key(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
    Json(req): Json<PublishPublisherKeyRequest>,
) -> Result<Json<PublisherKeyView>, ApiError> {
    Ok(Json(
        messages::publish_publisher_key(&state, &room_id, &auth.user_id, req).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/rooms/{room_id}/publisher-keys",
    tag = "Bot API",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        PublisherKeyQuery
    ),
    responses(
        (status = 200, description = "Publisher keys for epoch"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_publisher_keys_bot(
    State(state): State<AppState>,
    auth: crate::bot::auth::BotAuth,
    Path(room_id): Path<String>,
    axum::extract::Query(query): axum::extract::Query<PublisherKeyQuery>,
) -> Result<Json<Value>, ApiError> {
    crate::bot::grants::require_any_capability(
        &state.pool,
        &auth.bot_id,
        &room_id,
        &["read_content", "manage_state"],
    )
    .await?;
    let (epoch, keys) = messages::list_publisher_keys(&state.pool, &room_id, query.epoch).await?;
    Ok(Json(json!({ "roomId": room_id, "epoch": epoch, "keys": keys })))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/operators",
    tag = "Bot API",
    responses(
        (status = 200, description = "Bound operators for this bot", body = Vec<crate::bot::operators::OperatorView>),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bot_list_operators(
    State(state): State<AppState>,
    auth: crate::bot::auth::BotAuth,
) -> Result<Json<Vec<crate::bot::operators::OperatorView>>, ApiError> {
    Ok(Json(
        crate::bot::operators::list_operators(&state.pool, &auth.bot_id).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/kt/user/{user_id}",
    tag = "Bot API",
    params(("user_id" = String, Path, description = "Target user ID")),
    responses(
        (status = 200, description = "User public key metadata for bot encryption/verification"),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bot_get_user_key(
    State(state): State<AppState>,
    _auth: crate::bot::auth::BotAuth,
    Path(user_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let identity_pubkey: Option<String> =
        sqlx::query_scalar("SELECT identity_pubkey FROM users WHERE id = ?")
            .bind(&user_id)
            .fetch_optional(&state.pool)
            .await?;
    let identity_pubkey = identity_pubkey.ok_or_else(|| ApiError::NotFound("user_not_found".to_string()))?;
    let enc: Option<(i64, String, Option<i64>)> = sqlx::query_as(
        "SELECT version, pubkey, kt_leaf_index FROM user_encryption_keys WHERE user_id = ?",
    )
    .bind(&user_id)
    .fetch_optional(&state.pool)
    .await?;
    Ok(Json(json!({
        "user_id": user_id,
        "identity_pubkey": identity_pubkey,
        "encryption_pubkey": enc.as_ref().map(|e| e.1.clone()),
        "encryption_key_version": enc.as_ref().map(|e| e.0),
        "kt_leaf_index": enc.as_ref().and_then(|e| e.2),
    })))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/users/{user_id}",
    tag = "Bot API",
    params(("user_id" = String, Path, description = "Target user or bot ID")),
    responses(
        (status = 200, description = "Public lookup metadata for a user or bot"),
        (status = 403, description = "Missing read_metadata capability", body = ErrorResponse),
        (status = 404, description = "User or bot not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bot_lookup_user(
    State(state): State<AppState>,
    auth: crate::bot::auth::BotAuth,
    Path(user_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    crate::bot::grants::require_any_room_capability(&state.pool, &auth.bot_id, "read_metadata")
        .await?;
    let bot_row: Option<(String, String)> = sqlx::query_as(
        "SELECT display_name, handle FROM bot_identities WHERE id = ? AND status != 'deleted'",
    )
    .bind(&user_id)
    .fetch_optional(&state.pool)
    .await?;
    if let Some((display_name, handle)) = bot_row {
        let identity_pubkey: Option<String> = sqlx::query_scalar(
            "SELECT bot_identity_pubkey FROM bot_key_bundles WHERE bot_id = ? AND active = 1 ORDER BY version DESC LIMIT 1",
        )
        .bind(&user_id)
        .fetch_optional(&state.pool)
        .await?;
        return Ok(Json(json!({
            "userId": user_id,
            "displayName": display_name,
            "handle": handle,
            "roles": [],
            "isBot": true,
            "identityPubkey": identity_pubkey
        })));
    }
    let user_row: Option<String> = sqlx::query_scalar(
        "SELECT identity_pubkey FROM users WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(&user_id)
    .fetch_optional(&state.pool)
    .await?;
    let identity_pubkey = user_row.ok_or_else(|| ApiError::NotFound("user_not_found".to_string()))?;
    let roles: Vec<String> = sqlx::query_scalar(
        "SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.name",
    )
    .bind(&user_id)
    .fetch_all(&state.pool)
    .await?;
    let enc: Option<(i64, String, Option<i64>)> = sqlx::query_as(
        "SELECT version, pubkey, kt_leaf_index FROM user_encryption_keys WHERE user_id = ?",
    )
    .bind(&user_id)
    .fetch_optional(&state.pool)
    .await?;
    Ok(Json(json!({
        "userId": user_id,
        "displayName": Value::Null,
        "roles": roles,
        "isBot": false,
        "identityPubkey": identity_pubkey,
        "encryptionPubkey": enc.as_ref().map(|entry| entry.1.clone()),
        "encryptionKeyVersion": enc.as_ref().map(|entry| entry.0),
        "ktLeafIndex": enc.as_ref().and_then(|entry| entry.2)
    })))
}

#[utoipa::path(
    get,
    path = "/api/v1/kt/bot/{bot_id}",
    tag = "Key Transparency",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses(
        (status = 200, description = "Bot key bundle history"),
        (status = 404, description = "Bot not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_bot_kt(
    State(state): State<AppState>,
    _auth: AuthUser,
    Path(bot_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let rows = sqlx::query_as::<_, (i64, String, String, String, i64, String, Option<String>)>(
        "SELECT version, bot_identity_pubkey, bot_command_pubkey, bot_mls_identity_pubkey, active, CAST(created_at AS TEXT), CAST(rotated_at AS TEXT) FROM bot_key_bundles WHERE bot_id = ? ORDER BY version ASC",
    )
    .bind(&bot_id)
    .fetch_all(&state.pool)
    .await?;
    if rows.is_empty() {
        return Err(ApiError::NotFound("bot_keys_not_found".to_string()));
    }
    let keys: Vec<Value> = rows
        .iter()
        .map(|r| json!({
            "version": r.0,
            "bot_identity_pubkey": r.1,
            "bot_command_pubkey": r.2,
            "bot_mls_identity_pubkey": r.3,
            "active": r.4 == 1,
            "created_at": r.5,
            "rotated_at": r.6,
        }))
        .collect();
    Ok(Json(json!({ "bot_id": bot_id, "keys": keys })))
}
