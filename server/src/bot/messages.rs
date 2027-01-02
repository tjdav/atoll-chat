use crate::bot::auth::BotAuth;
use crate::bot::commands::{decode_ciphertext, encode_ciphertext};
use crate::bot::grants::{has_capability, require_capability};
use crate::bot::util::{allocate_bot_sync_event, new_id, require_room_member};
use crate::error::ApiError;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use chrono::{DateTime, Duration, Utc};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

pub fn message_sign_bytes(room_id: &str, ciphertext: &[u8]) -> Vec<u8> {
    let mut out = b"atoll-bot-message-v1\0".to_vec();
    out.extend_from_slice(room_id.as_bytes());
    out.push(0);
    out.extend_from_slice(ciphertext);
    out
}

pub fn action_sign_bytes(action: &str, room_id: &str, message_id: &str, extra: &[u8]) -> Vec<u8> {
    let mut out = format!("atoll-bot-{action}-v1\0{room_id}\0{message_id}\0").into_bytes();
    out.extend_from_slice(extra);
    out
}

pub async fn verify_bot_signature(
    pool: &SqlitePool,
    bot_id: &str,
    bytes: &[u8],
    signature_b64: &str,
) -> Result<i64, ApiError> {
    let row = sqlx::query(
        "SELECT version, bot_identity_pubkey FROM bot_key_bundles WHERE bot_id = ? AND active = 1 ORDER BY version DESC LIMIT 1",
    )
    .bind(bot_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::Forbidden("bot_key_bundle_missing".to_string()))?;
    let version: i64 = row.try_get("version")?;
    let pubkey_b64: String = row.try_get("bot_identity_pubkey")?;
    let pub_bytes = URL_SAFE_NO_PAD
        .decode(pubkey_b64)
        .map_err(|_| ApiError::Internal(anyhow::anyhow!("invalid stored bot pubkey")))?;
    let pub_array: [u8; 32] = pub_bytes
        .try_into()
        .map_err(|_| ApiError::Internal(anyhow::anyhow!("invalid stored bot pubkey length")))?;
    let verifying = VerifyingKey::from_bytes(&pub_array)
        .map_err(|_| ApiError::Internal(anyhow::anyhow!("invalid stored bot pubkey")))?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(signature_b64)
        .map_err(|_| ApiError::BadRequest("invalid_signature".to_string()))?;
    let sig_array: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| ApiError::BadRequest("invalid_signature".to_string()))?;
    verifying
        .verify(bytes, &Signature::from_bytes(&sig_array))
        .map_err(|_| ApiError::Forbidden("invalid_signature".to_string()))?;
    Ok(version)
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PostBotMessageRequest {
    pub ciphertext: String,
    pub content_type: Option<String>,
    pub reply_to: Option<String>,
    pub attachment_ids: Option<Vec<String>>,
    pub request_id: Option<String>,
    /// Base64url Ed25519 signature over `atoll-bot-message-v1\0room_id\0ciphertext_bytes`.
    pub signature: String,
    pub kt_leaf_index: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BotMessageResponse {
    pub message_id: String,
    pub room_id: String,
    pub bot_id: String,
    pub epoch: i64,
    pub seq: i64,
    pub created_at: DateTime<Utc>,
}

pub async fn post_bot_message(
    state: &crate::AppState,
    auth: &BotAuth,
    room_id: &str,
    req: PostBotMessageRequest,
) -> Result<BotMessageResponse, ApiError> {
    require_capability(&state.pool, &auth.bot_id, room_id, "post_message").await?;
    if req
        .attachment_ids
        .as_ref()
        .map(|a| !a.is_empty())
        .unwrap_or(false)
    {
        require_capability(&state.pool, &auth.bot_id, room_id, "post_attachment").await?;
    }
    let ciphertext = decode_ciphertext(&req.ciphertext)?;
    if ciphertext.is_empty() || ciphertext.len() > 1024 * 1024 {
        return Err(ApiError::BadRequest("invalid_message_size".to_string()));
    }
    let signed_version = verify_bot_signature(
        &state.pool,
        &auth.bot_id,
        &message_sign_bytes(room_id, &ciphertext),
        &req.signature,
    )
    .await?;
    if let Some(leaf) = req.kt_leaf_index {
        if leaf != signed_version {
            return Err(ApiError::BadRequest("kt_leaf_mismatch".to_string()));
        }
    }
    let content_type = req.content_type.unwrap_or_else(|| "application".to_string());
    if content_type != "application" {
        return Err(ApiError::BadRequest("invalid_content_type".to_string()));
    }
    // Idempotent request ID check via synthetic client id suffix.
    if let Some(ref rid) = req.request_id {
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT id FROM room_messages WHERE room_id = ? AND bot_id = ? AND sender_client_id = ?",
        )
        .bind(room_id)
        .bind(&auth.bot_id)
        .bind(format!("{}:{rid}", auth.bot_id))
        .fetch_optional(&state.pool)
        .await?;
        if let Some(id) = existing {
            let row = sqlx::query("SELECT epoch, seq, created_at FROM room_messages WHERE id = ?")
                .bind(&id)
                .fetch_one(&state.pool)
                .await?;
            return Ok(BotMessageResponse {
                message_id: id,
                room_id: room_id.to_string(),
                bot_id: auth.bot_id.clone(),
                epoch: row.try_get("epoch")?,
                seq: row.try_get("seq")?,
                created_at: row.try_get("created_at")?,
            });
        }
    }
    if let Some(ref target) = req.reply_to {
        let target_room: Option<String> = sqlx::query_scalar(
            "SELECT room_id FROM room_messages WHERE id = ?",
        )
        .bind(target)
        .fetch_optional(&state.pool)
        .await?;
        if target_room.as_deref() != Some(room_id) {
            return Err(ApiError::BadRequest("reply_to_invalid".to_string()));
        }
    }
    // Server-side safety net for noisy watchers (for example keyword-alert):
    // cap bot-authored room messages per minute using the existing bot event
    // rate budget so recipes cannot flood a room even if wakeup events are
    // coalesced or a catch-up batch contains many matches.
    let recent_bot_messages: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM room_messages WHERE bot_id = ? AND sender_type = 'bot' AND created_at > datetime('now', '-1 minute')",
    )
    .bind(&auth.bot_id)
    .fetch_one(&state.pool)
    .await?;
    let message_limit = state.config.bot.max_events_per_minute.max(1) as i64;
    if recent_bot_messages >= message_limit {
        return Err(ApiError::TooManyRequests {
            message: "bot_message_rate_limit_exceeded".to_string(),
            reset_at: Utc::now() + Duration::minutes(1),
        });
    }
    let mut tx = state.pool.begin().await?;
    let epoch_row: Option<(i64, i64)> = sqlx::query_as(
        "SELECT epoch, sequence FROM room_epochs WHERE room_id = ?",
    )
    .bind(room_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (epoch, sequence) = epoch_row.unwrap_or((0, 0));
    let next_seq = sequence + 1;
    let message_id = new_id("msg");
    let client_id = match req.request_id {
        Some(rid) => format!("{}:{rid}", auth.bot_id),
        None => auth.bot_id.clone(),
    };
    let attachment_json = req.attachment_ids.map(|v| json!(v).to_string());
    sqlx::query(
        r#"
        INSERT INTO room_messages
            (id, room_id, sender_user_id, sender_client_id, sender_type, bot_id,
             bot_signature, bot_kt_leaf_index, attachment_ids_json, epoch, seq,
             content_type, ciphertext, reply_to)
        VALUES (?, ?, ?, ?, 'bot', ?, ?, ?, ?, ?, ?, 'application', ?, ?)
        "#,
    )
    .bind(&message_id)
    .bind(room_id)
    .bind(&auth.owner_user_id)
    .bind(&client_id)
    .bind(&auth.bot_id)
    .bind(&req.signature)
    .bind(signed_version)
    .bind(&attachment_json)
    .bind(epoch)
    .bind(next_seq)
    .bind(&ciphertext)
    .bind(&req.reply_to)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE room_epochs SET sequence = ?, updated_at = CURRENT_TIMESTAMP WHERE room_id = ?")
        .bind(next_seq)
        .bind(room_id)
        .execute(&mut *tx)
        .await?;
    let created_at: DateTime<Utc> =
        sqlx::query_scalar("SELECT created_at FROM room_messages WHERE id = ?")
            .bind(&message_id)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;

    crate::bot::mls::spawn_content_wakeups(
        state,
        crate::bot::mls::RoomContentWakeup {
            room_id: room_id.to_string(),
            message_id: message_id.clone(),
            epoch,
            seq: next_seq,
            content_type: "application".to_string(),
            sender_type: "bot".to_string(),
            sender_user_id: Some(auth.owner_user_id.clone()),
            sender_bot_id: Some(auth.bot_id.clone()),
            created_at: created_at.to_rfc3339(),
        },
    );

    let channel = format!("private-room-{}", room_id);
    let mut event_payload = json!({
        "id": message_id,
        "room_id": room_id,
        "sender_type": "bot",
        "sender_id": auth.bot_id,
        "bot_id": auth.bot_id,
        "sender_client_id": client_id,
        "epoch": epoch,
        "seq": next_seq,
        "content_type": "application",
        "reply_to": req.reply_to,
        "bot_key_leaf_index": signed_version,
        "bot_signature": req.signature,
        "created_at": created_at.to_rfc3339(),
    });
    let ciphertext_b64 = URL_SAFE_NO_PAD.encode(&ciphertext);
    if ciphertext_b64.len() <= 64 * 1024 {
        event_payload["ciphertext"] = json!(ciphertext_b64);
    }
    if let Err(e) = state
        .publisher
        .publish(&channel, "message.new", event_payload)
        .await
    {
        tracing::warn!(error = %e, channel = %channel, "sockudo bot message.new publish failed");
    }

    Ok(BotMessageResponse {
        message_id,
        room_id: room_id.to_string(),
        bot_id: auth.bot_id.clone(),
        epoch,
        seq: next_seq,
        created_at,
    })
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BotReactionRequest {
    pub reaction: String,
    pub signature: String,
}

pub async fn add_bot_reaction(
    state: &crate::AppState,
    auth: &BotAuth,
    room_id: &str,
    message_id: &str,
    req: BotReactionRequest,
) -> Result<Value, ApiError> {
    require_capability(&state.pool, &auth.bot_id, room_id, "post_reaction").await?;
    let exists: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM room_messages WHERE id = ? AND room_id = ?")
            .bind(message_id)
            .bind(room_id)
            .fetch_optional(&state.pool)
            .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound("message_not_found".to_string()));
    }
    verify_bot_signature(
        &state.pool,
        &auth.bot_id,
        &action_sign_bytes("reaction-add", room_id, message_id, req.reaction.as_bytes()),
        &req.signature,
    )
    .await?;
    let id = new_id("react");
    sqlx::query(
        "INSERT INTO reactions (id, room_id, message_id, sender_user_id, sender_client_id, reaction) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(message_id, sender_user_id, sender_client_id, reaction) DO NOTHING",
    )
    .bind(&id)
    .bind(room_id)
    .bind(message_id)
    .bind(&auth.owner_user_id)
    .bind(&auth.bot_id)
    .bind(&req.reaction)
    .execute(&state.pool)
    .await?;
    Ok(json!({ "id": id, "messageId": message_id, "reaction": req.reaction }))
}

pub async fn remove_bot_reaction(
    state: &crate::AppState,
    auth: &BotAuth,
    room_id: &str,
    message_id: &str,
    reaction: &str,
    signature: &str,
) -> Result<(), ApiError> {
    require_capability(&state.pool, &auth.bot_id, room_id, "post_reaction").await?;
    verify_bot_signature(
        &state.pool,
        &auth.bot_id,
        &action_sign_bytes("reaction-remove", room_id, message_id, reaction.as_bytes()),
        signature,
    )
    .await?;
    let res = sqlx::query(
        "DELETE FROM reactions WHERE room_id = ? AND message_id = ? AND sender_user_id = ? AND sender_client_id = ? AND reaction = ? AND deleted_at IS NULL",
    )
    .bind(room_id)
    .bind(message_id)
    .bind(&auth.owner_user_id)
    .bind(&auth.bot_id)
    .bind(reaction)
    .execute(&state.pool)
    .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::NotFound("reaction_not_found".to_string()));
    }
    Ok(())
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct EditBotMessageRequest {
    pub ciphertext: String,
    pub signature: String,
}

pub async fn edit_bot_message(
    state: &crate::AppState,
    auth: &BotAuth,
    room_id: &str,
    message_id: &str,
    req: EditBotMessageRequest,
) -> Result<Value, ApiError> {
    require_capability(&state.pool, &auth.bot_id, room_id, "edit_message").await?;
    let row = sqlx::query(
        "SELECT bot_id, deleted_at FROM room_messages WHERE id = ? AND room_id = ?",
    )
    .bind(message_id)
    .bind(room_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("message_not_found".to_string()))?;
    if row.try_get::<Option<String>, _>("bot_id")?.as_deref() != Some(&auth.bot_id) {
        return Err(ApiError::Forbidden("not_bot_message".to_string()));
    }
    if row.try_get::<Option<DateTime<Utc>>, _>("deleted_at")?.is_some() {
        return Err(ApiError::Conflict("message_deleted".to_string()));
    }
    let bytes = decode_ciphertext(&req.ciphertext)?;
    let signed_version = verify_bot_signature(
        &state.pool,
        &auth.bot_id,
        &action_sign_bytes("edit", room_id, message_id, &bytes),
        &req.signature,
    )
    .await?;
    sqlx::query(
        "UPDATE room_messages SET ciphertext = ?, bot_signature = ?, bot_kt_leaf_index = ?, edit_sequence = edit_sequence + 1, edited_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(&bytes)
    .bind(&req.signature)
    .bind(signed_version)
    .bind(message_id)
    .execute(&state.pool)
    .await?;
    let edit_sequence: i64 = sqlx::query_scalar(
        "SELECT edit_sequence FROM room_messages WHERE id = ?",
    )
    .bind(message_id)
    .fetch_one(&state.pool)
    .await?;
    let channel = format!("private-room-{}", room_id);
    let mut event_payload = json!({
        "id": message_id,
        "edit_of": message_id,
        "edit_sequence": edit_sequence,
        "room_id": room_id,
        "sender_type": "bot",
        "sender_id": auth.bot_id,
        "bot_id": auth.bot_id,
        "bot_key_leaf_index": signed_version,
        "bot_signature": req.signature,
        "created_at": Utc::now().to_rfc3339(),
    });
    let ciphertext_b64 = URL_SAFE_NO_PAD.encode(&bytes);
    if ciphertext_b64.len() <= 64 * 1024 {
        event_payload["ciphertext"] = json!(ciphertext_b64);
    }
    if let Err(e) = state
        .publisher
        .publish(&channel, "message.edited", event_payload)
        .await
    {
        tracing::warn!(error = %e, channel = %channel, "sockudo bot message.edited publish failed");
    }
    Ok(json!({ "messageId": message_id, "edited": true }))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct DeleteBotMessageRequest {
    pub signature: String,
}

pub async fn delete_bot_message(
    state: &crate::AppState,
    auth: &BotAuth,
    room_id: &str,
    message_id: &str,
    signature: &str,
) -> Result<Value, ApiError> {
    require_capability(&state.pool, &auth.bot_id, room_id, "delete_message").await?;
    let row = sqlx::query(
        "SELECT bot_id, deleted_at FROM room_messages WHERE id = ? AND room_id = ?",
    )
    .bind(message_id)
    .bind(room_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("message_not_found".to_string()))?;
    if row.try_get::<Option<String>, _>("bot_id")?.as_deref() != Some(&auth.bot_id) {
        return Err(ApiError::Forbidden("not_bot_message".to_string()));
    }
    verify_bot_signature(
        &state.pool,
        &auth.bot_id,
        &action_sign_bytes("delete", room_id, message_id, &[]),
        signature,
    )
    .await?;
    sqlx::query("UPDATE room_messages SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(message_id)
        .execute(&state.pool)
        .await?;
    let channel = format!("private-room-{}", room_id);
    let event_payload = json!({
        "id": message_id,
        "message_id": message_id,
        "room_id": room_id,
    });
    if let Err(e) = state
        .publisher
        .publish(&channel, "message.deleted", event_payload)
        .await
    {
        tracing::warn!(error = %e, channel = %channel, "sockudo bot message.deleted publish failed");
    }
    Ok(json!({ "messageId": message_id, "deleted": true }))
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BotHistoryMessage {
    pub id: String,
    pub room_id: String,
    pub sender_type: String,
    pub sender_id: String,
    pub sender_client_id: String,
    pub bot_id: Option<String>,
    pub epoch: i64,
    pub seq: i64,
    pub content_type: String,
    pub ciphertext: Option<String>,
    pub reply_to: Option<String>,
    pub attachment_ids: Option<Vec<String>>,
    pub created_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Default)]
pub struct BotHistoryFilters<'a> {
    pub before: Option<&'a str>,
    pub after: Option<&'a str>,
    pub epoch: Option<i64>,
    pub sender_id: Option<&'a str>,
    pub sender_type: Option<&'a str>,
    pub content_type: Option<&'a str>,
}

pub async fn bot_room_history(
    state: &crate::AppState,
    auth: &BotAuth,
    room_id: &str,
    filters: BotHistoryFilters<'_>,
    limit: i64,
) -> Result<Vec<BotHistoryMessage>, ApiError> {
    let before = filters.before;
    let after = filters.after;
    let epoch = filters.epoch;
    let sender_id = filters.sender_id;
    let sender_type = filters.sender_type;
    let content_type = filters.content_type;
    let grant_row = sqlx::query(
        "SELECT granted_at FROM room_bot_grants WHERE room_id = ? AND bot_id = ? AND status = 'active'",
    )
    .bind(room_id)
    .bind(&auth.bot_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::Forbidden("bot_not_granted_in_room".to_string()))?;
    let granted_at: Option<String> = grant_row.try_get("granted_at").ok().flatten();
    require_capability(&state.pool, &auth.bot_id, room_id, "read_content").await?;
    require_capability(&state.pool, &auth.bot_id, room_id, "read_history").await?;
    let rows = sqlx::query(
        r#"
        SELECT id, room_id, sender_user_id, sender_client_id, sender_type, bot_id, epoch, seq,
               content_type, ciphertext, reply_to, attachment_ids_json, created_at, deleted_at
        FROM (
            SELECT m.id, m.room_id, m.sender_user_id, m.sender_client_id,
                   m.sender_type, m.bot_id, m.epoch, m.seq, m.content_type, m.ciphertext,
                   m.reply_to, m.attachment_ids_json, m.created_at, m.deleted_at
            FROM room_messages m
            WHERE m.room_id = ?
              AND m.deleted_at IS NULL
              AND m.edit_of IS NULL
              AND NOT (m.sender_type = 'bot' AND m.bot_id = ?)
              AND (? IS NULL OR m.epoch = ?)
              AND (? IS NULL OR m.created_at >= ?)
              AND (? IS NULL OR m.content_type = ?)
              AND (? IS NULL OR (CASE WHEN m.sender_type = 'bot' THEN m.bot_id ELSE m.sender_user_id END) = ?)
              AND (? IS NULL OR m.sender_type = ?)
              AND (? IS NULL OR EXISTS (
                  SELECT 1 FROM room_messages b
                  WHERE b.id = ? AND b.room_id = m.room_id
                    AND (m.epoch < b.epoch OR (m.epoch = b.epoch AND m.seq < b.seq))
              ))
              AND (? IS NULL OR EXISTS (
                  SELECT 1 FROM room_messages a
                  WHERE a.id = ? AND a.room_id = m.room_id
                    AND (m.epoch > a.epoch OR (m.epoch = a.epoch AND m.seq > a.seq))
              ))
            ORDER BY m.epoch DESC, m.seq DESC
            LIMIT ?
        )
        ORDER BY epoch ASC, seq ASC
        "#,
    )
    .bind(room_id)
    .bind(&auth.bot_id)
    .bind(epoch)
    .bind(epoch)
    .bind(&granted_at)
    .bind(&granted_at)
    .bind(content_type)
    .bind(content_type)
    .bind(sender_id)
    .bind(sender_id)
    .bind(sender_type)
    .bind(sender_type)
    .bind(before)
    .bind(before)
    .bind(after)
    .bind(after)
    .bind(limit.clamp(1, 500))
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        let sender_type: String = row.try_get("sender_type").unwrap_or_else(|_| "user".to_string());
        let bot_id: Option<String> = row.try_get("bot_id").ok().flatten();
        let sender_user_id: String = row.try_get("sender_user_id")?;
        let sender_client_id: String = row.try_get("sender_client_id")?;
        let ciphertext: Vec<u8> = row.try_get("ciphertext")?;
        let attachment_json: Option<String> = row.try_get("attachment_ids_json").ok().flatten();
        out.push(BotHistoryMessage {
            id: row.try_get("id")?,
            room_id: row.try_get("room_id")?,
            sender_id: if sender_type == "bot" {
                bot_id.clone().unwrap_or_default()
            } else {
                sender_user_id
            },
            sender_type,
            sender_client_id,
            bot_id,
            epoch: row.try_get("epoch")?,
            seq: row.try_get("seq")?,
            content_type: row.try_get("content_type")?,
            ciphertext: Some(encode_ciphertext(&ciphertext)),
            reply_to: row.try_get("reply_to").ok().flatten(),
            attachment_ids: attachment_json.and_then(|s| serde_json::from_str(&s).ok()),
            created_at: row.try_get("created_at")?,
            deleted_at: row.try_get("deleted_at").ok().flatten(),
        });
    }
    Ok(out)
}

// ---------------- Publisher keys ----------------

#[derive(Debug, Serialize, ToSchema)]
pub struct PublisherKeyView {
    pub room_id: String,
    pub epoch: i64,
    pub user_id: String,
    pub public_key: String,
    pub signature: Option<String>,
    pub kt_leaf_index: Option<i64>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PublishPublisherKeyRequest {
    pub epoch: i64,
    pub public_key: String,
    pub signature: Option<String>,
    pub kt_leaf_index: Option<i64>,
}

pub async fn publish_publisher_key(
    state: &crate::AppState,
    room_id: &str,
    user_id: &str,
    req: PublishPublisherKeyRequest,
) -> Result<PublisherKeyView, ApiError> {
    let pool = &state.pool;
    require_room_member(pool, room_id, user_id).await?;
    let current_epoch: Option<i64> =
        sqlx::query_scalar("SELECT epoch FROM room_epochs WHERE room_id = ?")
            .bind(room_id)
            .fetch_optional(pool)
            .await?;
    let current_epoch = current_epoch.unwrap_or(0);
    if req.epoch < 0 || req.epoch > current_epoch {
        return Err(ApiError::BadRequest("invalid_epoch".to_string()));
    }
    if req.public_key.is_empty() || req.public_key.len() > 128 {
        return Err(ApiError::BadRequest("invalid_public_key".to_string()));
    }
    sqlx::query(
        r#"
        INSERT INTO room_publisher_keys (id, room_id, epoch, user_id, public_key, signature, kt_leaf_index)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(room_id, epoch, user_id) DO UPDATE SET
            public_key = excluded.public_key,
            signature = excluded.signature,
            kt_leaf_index = excluded.kt_leaf_index,
            updated_at = CURRENT_TIMESTAMP
        "#,
    )
    .bind(new_id("pubkey"))
    .bind(room_id)
    .bind(req.epoch)
    .bind(user_id)
    .bind(&req.public_key)
    .bind(&req.signature)
    .bind(req.kt_leaf_index)
    .execute(pool)
    .await?;
    let row = sqlx::query(
        "SELECT room_id, epoch, user_id, public_key, signature, kt_leaf_index, created_at, updated_at FROM room_publisher_keys WHERE room_id = ? AND epoch = ? AND user_id = ?",
    )
    .bind(room_id)
    .bind(req.epoch)
    .bind(user_id)
    .fetch_one(pool)
    .await?;
    let view = PublisherKeyView {
        room_id: row.try_get("room_id")?,
        epoch: row.try_get("epoch")?,
        user_id: row.try_get("user_id")?,
        public_key: row.try_get("public_key")?,
        signature: row.try_get("signature").ok().flatten(),
        kt_leaf_index: row.try_get("kt_leaf_index").ok().flatten(),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    };
    let channel = format!("private-room-{}", room_id);
    let event_payload = json!({
        "room_id": room_id,
        "epoch": view.epoch,
        "publisher_public_key": view.public_key,
        "signer_user_id": view.user_id,
        "signature": view.signature,
        "kt_leaf_index": view.kt_leaf_index,
    });
    if let Err(e) = state
        .publisher
        .publish(&channel, "room.publisher_key_updated", event_payload)
        .await
    {
        tracing::warn!(error = %e, channel = %channel, "sockudo publisher key event publish failed");
    }
    Ok(view)
}

pub async fn list_publisher_keys(
    pool: &SqlitePool,
    room_id: &str,
    epoch: Option<i64>,
) -> Result<(i64, Vec<PublisherKeyView>), ApiError> {
    let epoch = match epoch {
        Some(e) => e,
        None => {
            let e: Option<i64> =
                sqlx::query_scalar("SELECT epoch FROM room_epochs WHERE room_id = ?")
                    .bind(room_id)
                    .fetch_optional(pool)
                    .await?;
            e.unwrap_or(0)
        }
    };
    let rows = sqlx::query(
        "SELECT room_id, epoch, user_id, public_key, signature, kt_leaf_index, created_at, updated_at FROM room_publisher_keys WHERE room_id = ? AND epoch = ? ORDER BY user_id",
    )
    .bind(room_id)
    .bind(epoch)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(PublisherKeyView {
            room_id: row.try_get("room_id")?,
            epoch: row.try_get("epoch")?,
            user_id: row.try_get("user_id")?,
            public_key: row.try_get("public_key")?,
            signature: row.try_get("signature").ok().flatten(),
            kt_leaf_index: row.try_get("kt_leaf_index").ok().flatten(),
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
        });
    }
    Ok((epoch, out))
}

// ---------------- Bot -> user messages / inbox ----------------

#[derive(Debug, Deserialize, ToSchema)]
pub struct SendBotUserMessageRequest {
    /// `invoker`, `owner`, or `user`.
    pub target: String,
    pub recipient_user_id: Option<String>,
    pub command_id: Option<String>,
    pub kind: Option<String>,
    pub result_type: Option<String>,
    pub ciphertext: String,
    pub signature: String,
    pub reply_to: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct UserMessageView {
    pub id: String,
    pub bot_id: String,
    pub recipient_user_id: String,
    pub command_id: Option<String>,
    pub kind: String,
    pub result_type: String,
    pub ciphertext: String,
    pub created_at: DateTime<Utc>,
    pub expires_at: Option<DateTime<Utc>>,
    pub acked_at: Option<DateTime<Utc>>,
    pub reply_to: Option<String>,
}

pub async fn send_bot_user_message(
    state: &crate::AppState,
    auth: &BotAuth,
    req: SendBotUserMessageRequest,
) -> Result<UserMessageView, ApiError> {
    let recipient = match req.target.as_str() {
        "owner" => auth.owner_user_id.clone(),
        "invoker" => {
            let command_id = req
                .command_id
                .as_deref()
                .ok_or_else(|| ApiError::BadRequest("command_id_required".to_string()))?;
            let sender: Option<String> = sqlx::query_scalar(
                "SELECT sender_user_id FROM bot_commands WHERE id = ? AND bot_id = ?",
            )
            .bind(command_id)
            .bind(&auth.bot_id)
            .fetch_optional(&state.pool)
            .await?;
            sender.ok_or_else(|| ApiError::NotFound("command_not_found".to_string()))?
        }
        "user" => {
            let rid = req
                .recipient_user_id
                .clone()
                .ok_or_else(|| ApiError::BadRequest("recipient_user_id_required".to_string()))?;
            // Requires send_direct_messages in any active grant and per-user opt-in.
            let grants: Vec<String> = sqlx::query_scalar(
                "SELECT room_id FROM room_bot_grants WHERE bot_id = ? AND status = 'active'",
            )
            .bind(&auth.bot_id)
            .fetch_all(&state.pool)
            .await?;
            let mut allowed = false;
            for rid_room in grants {
                if has_capability(&state.pool, &auth.bot_id, &rid_room, "send_direct_messages")
                    .await?
                {
                    allowed = true;
                    break;
                }
            }
            if !allowed {
                return Err(ApiError::Forbidden(
                    "missing_capability:send_direct_messages".to_string(),
                ));
            }
            let pref: Option<(i64, i64)> = sqlx::query_as(
                "SELECT allow_direct_messages, blocked FROM bot_user_preferences WHERE user_id = ? AND bot_id = ?",
            )
            .bind(&rid)
            .bind(&auth.bot_id)
            .fetch_optional(&state.pool)
            .await?;
            match pref {
                Some((_, blocked)) if blocked == 1 => {
                    return Err(ApiError::Forbidden("bot_blocked".to_string()))
                }
                Some((allow, _)) if allow == 1 => {}
                _ => {
                    return Err(ApiError::Forbidden("direct_messages_not_opted_in".to_string()))
                }
            }
            rid
        }
        _ => return Err(ApiError::BadRequest("invalid_message_target".to_string())),
    };
    let kind = req.kind.unwrap_or_else(|| {
        if req.target == "user" {
            "direct_message".to_string()
        } else {
            "local_message".to_string()
        }
    });
    if !matches!(
        kind.as_str(),
        "command_result" | "local_message" | "direct_message" | "error"
    ) {
        return Err(ApiError::BadRequest("invalid_message_kind".to_string()));
    }
    let result_type = req.result_type.unwrap_or_else(|| "text".to_string());
    let bytes = decode_ciphertext(&req.ciphertext)?;
    verify_bot_signature(
        &state.pool,
        &auth.bot_id,
        &action_sign_bytes("user-message", &recipient, kind.as_str(), &bytes),
        &req.signature,
    )
    .await?;
    let expires_at = Utc::now() + Duration::days(30);
    let id = new_id("bmsg");
    sqlx::query(
        r#"
        INSERT INTO bot_user_messages
            (id, bot_id, recipient_user_id, command_id, kind, result_type, ciphertext, expires_at, reply_to)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(&auth.bot_id)
    .bind(&recipient)
    .bind(&req.command_id)
    .bind(&kind)
    .bind(&result_type)
    .bind(&bytes)
    .bind(expires_at)
    .bind(&req.reply_to)
    .execute(&state.pool)
    .await?;
    let _ = allocate_bot_sync_event(
        &state.pool,
        &recipient,
        "bot.inbox.updated",
        json!({ "messageId": id, "botId": auth.bot_id, "kind": kind }),
    )
    .await;
    let created_at: DateTime<Utc> =
        sqlx::query_scalar("SELECT created_at FROM bot_user_messages WHERE id = ?")
            .bind(&id)
            .fetch_one(&state.pool)
            .await?;
    Ok(UserMessageView {
        id,
        bot_id: auth.bot_id.clone(),
        recipient_user_id: recipient,
        command_id: req.command_id,
        kind,
        result_type,
        ciphertext: encode_ciphertext(&bytes),
        created_at,
        expires_at: Some(expires_at),
        acked_at: None,
        reply_to: req.reply_to,
    })
}

pub async fn list_user_inbox_threads(
    pool: &SqlitePool,
    user_id: &str,
) -> Result<Vec<Value>, ApiError> {
    let rows = sqlx::query(
        r#"
        SELECT m.bot_id, b.display_name, b.handle, COUNT(*) AS count,
               SUM(CASE WHEN m.acked_at IS NULL THEN 1 ELSE 0 END) AS unread,
               MAX(m.created_at) AS last_at
        FROM bot_user_messages m
        JOIN bot_identities b ON b.id = m.bot_id
        WHERE m.recipient_user_id = ?
          AND (m.expires_at IS NULL OR m.expires_at > CURRENT_TIMESTAMP)
        GROUP BY m.bot_id
        ORDER BY last_at DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(json!({
            "botId": row.try_get::<String, _>("bot_id")?,
            "displayName": row.try_get::<String, _>("display_name")?,
            "handle": row.try_get::<String, _>("handle")?,
            "messageCount": row.try_get::<i64, _>("count")?,
            "unreadCount": row.try_get::<i64, _>("unread").unwrap_or(0),
            "lastMessageAt": row.try_get::<DateTime<Utc>, _>("last_at").ok(),
        }));
    }
    Ok(out)
}

pub async fn list_user_inbox_messages(
    pool: &SqlitePool,
    user_id: &str,
    bot_id: &str,
) -> Result<Vec<UserMessageView>, ApiError> {
    let rows = sqlx::query(
        r#"
        SELECT id, bot_id, recipient_user_id, command_id, kind, result_type, ciphertext,
               created_at, expires_at, acked_at, reply_to
        FROM bot_user_messages
        WHERE recipient_user_id = ? AND bot_id = ?
          AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
        ORDER BY created_at DESC LIMIT 200
        "#,
    )
    .bind(user_id)
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        let bytes: Vec<u8> = row.try_get("ciphertext")?;
        out.push(UserMessageView {
            id: row.try_get("id")?,
            bot_id: row.try_get("bot_id")?,
            recipient_user_id: row.try_get("recipient_user_id")?,
            command_id: row.try_get("command_id").ok().flatten(),
            kind: row.try_get("kind")?,
            result_type: row.try_get("result_type")?,
            ciphertext: encode_ciphertext(&bytes),
            created_at: row.try_get("created_at")?,
            expires_at: row.try_get("expires_at").ok().flatten(),
            acked_at: row.try_get("acked_at").ok().flatten(),
            reply_to: row.try_get("reply_to").ok().flatten(),
        });
    }
    Ok(out)
}

pub async fn ack_user_inbox_messages(
    pool: &SqlitePool,
    user_id: &str,
    bot_id: &str,
    message_ids: Vec<String>,
) -> Result<u64, ApiError> {
    let mut count = 0u64;
    for id in message_ids {
        let res = sqlx::query(
            "UPDATE bot_user_messages SET acked_at = CURRENT_TIMESTAMP WHERE id = ? AND recipient_user_id = ? AND bot_id = ? AND acked_at IS NULL",
        )
        .bind(&id)
        .bind(user_id)
        .bind(bot_id)
        .execute(pool)
        .await?;
        count += res.rows_affected();
    }
    Ok(count)
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateBotPreferenceRequest {
    pub allow_direct_messages: Option<bool>,
    pub blocked: Option<bool>,
    pub muted: Option<bool>,
}

pub async fn get_user_bot_preference(
    pool: &SqlitePool,
    user_id: &str,
    bot_id: &str,
) -> Result<Value, ApiError> {
    let bot_exists: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM bot_identities WHERE id = ?")
            .bind(bot_id)
            .fetch_optional(pool)
            .await?;
    if bot_exists.is_none() {
        return Err(ApiError::NotFound("bot_not_found".to_string()));
    }
    let existing: Option<(i64, i64, i64)> = sqlx::query_as(
        "SELECT allow_direct_messages, blocked, muted FROM bot_user_preferences WHERE user_id = ? AND bot_id = ?",
    )
    .bind(user_id)
    .bind(bot_id)
    .fetch_optional(pool)
    .await?;
    let (allow, blocked, muted) = existing.unwrap_or((0, 0, 0));
    Ok(json!({
        "botId": bot_id,
        "allowDirectMessages": allow == 1,
        "blocked": blocked == 1,
        "muted": muted == 1
    }))
}

pub async fn update_user_bot_preference(
    pool: &SqlitePool,
    user_id: &str,
    bot_id: &str,
    req: UpdateBotPreferenceRequest,
) -> Result<Value, ApiError> {
    let bot_exists: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM bot_identities WHERE id = ?")
            .bind(bot_id)
            .fetch_optional(pool)
            .await?;
    if bot_exists.is_none() {
        return Err(ApiError::NotFound("bot_not_found".to_string()));
    }
    let existing: Option<(i64, i64, i64)> = sqlx::query_as(
        "SELECT allow_direct_messages, blocked, muted FROM bot_user_preferences WHERE user_id = ? AND bot_id = ?",
    )
    .bind(user_id)
    .bind(bot_id)
    .fetch_optional(pool)
    .await?;
    let (mut allow, mut blocked, mut muted) = existing.unwrap_or((0, 0, 0));
    if let Some(v) = req.allow_direct_messages {
        allow = if v { 1 } else { 0 };
    }
    if let Some(v) = req.blocked {
        blocked = if v { 1 } else { 0 };
    }
    if blocked == 1 {
        // Blocking revokes direct-message consent; unblocking requires an
        // explicit opt-in again instead of silently restoring delivery.
        allow = 0;
    }
    if let Some(v) = req.muted {
        muted = if v { 1 } else { 0 };
    }
    sqlx::query(
        r#"
        INSERT INTO bot_user_preferences (user_id, bot_id, allow_direct_messages, blocked, muted, updated_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id, bot_id) DO UPDATE SET
            allow_direct_messages = excluded.allow_direct_messages,
            blocked = excluded.blocked,
            muted = excluded.muted,
            updated_at = CURRENT_TIMESTAMP
        "#,
    )
    .bind(user_id)
    .bind(bot_id)
    .bind(allow)
    .bind(blocked)
    .bind(muted)
    .execute(pool)
    .await?;
    Ok(json!({
        "botId": bot_id,
        "allowDirectMessages": allow == 1,
        "blocked": blocked == 1,
        "muted": muted == 1
    }))
}
