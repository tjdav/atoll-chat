use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64;
use base64::Engine;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use ulid::Ulid;
use utoipa::ToSchema;

use crate::reactions::list::ReactionSummary;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, ToSchema)]
pub struct MessageCursor {
    pub epoch: i64,
    pub seq: i64,
}

pub struct ListMessagesQuery {
    pub room_id: String,
    pub requester_id: String,
    pub since: Option<MessageCursor>,
    pub limit: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ListMessagesResult {
    pub messages: Vec<RoomMessageView>,
    pub next_cursor: Option<MessageCursor>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RoomMessageView {
    pub id: String,
    pub room_id: String,
    pub sender_type: String,
    pub sender_id: String,
    pub sender_client_id: String,
    /// Set for bot-authored messages (`sender_type == "bot"`).
    pub bot_id: Option<String>,
    pub epoch: i64,
    pub seq: i64,
    pub content_type: String,
    /// MLS message envelope (base64url unpadded). Null on tombstones. See §6.4.
    #[schema(value_type = Option<String>, format = Binary)]
    pub ciphertext: Option<String>,
    /// Nullable message ID this message replies to. See §7.6.
    pub reply_to: Option<String>,
    /// Array of target user IDs for whisper messages, null for public messages. See §7.6.
    pub target_user_ids: Option<Vec<String>>,
    /// Original message ID if this is an edit. See §7.6.
    pub edit_of: Option<String>,
    /// Sequence number of edit if edit_of is present. See §7.6.
    pub edit_sequence: i64,
    pub read_by_count: i64,
    /// Edit timestamp if edited. See §7.6.
    #[schema(value_type = Option<String>, example = "2026-10-12T00:00:00Z")]
    pub edited_at: Option<DateTime<Utc>>,
    /// Tombstone timestamp if deleted. See §14.5.
    #[schema(value_type = Option<String>, example = "2026-10-12T00:00:00Z")]
    pub deleted_at: Option<DateTime<Utc>>,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub created_at: DateTime<Utc>,
    pub reactions: Vec<ReactionSummary>,
    /// KT leaf index / key-bundle version recorded for a bot-authored message.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_key_leaf_index: Option<i64>,
    /// Ed25519 signature over the bot message ciphertext (bot messages only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_signature: Option<String>,
}

pub struct EditRequest {
    pub room_id: String,
    pub message_id: String,
    pub requester_user_id: String,
    pub requester_client_id: String,
    pub new_ciphertext: Vec<u8>,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct EditResult {
    pub edit_id: String,
    pub original_id: String,
    pub edit_sequence: i64,
    pub epoch: i64,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(untagged)]
pub enum SubmitOutcome {
    Application {
        message_id: String,
        epoch: i64,
        seq: i64,
        reply_to: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        target_user_ids: Option<Vec<String>>,
        #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
        created_at: DateTime<Utc>,
    },
    Commit {
        message_id: String,
        new_epoch: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        /// Transcript hash bytes for commits (base64url)
        #[schema(value_type = Option<String>, format = Binary)]
        transcript_hash: Option<Vec<u8>>,
        #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
        created_at: DateTime<Utc>,
    },
}

#[derive(Debug)]
pub struct SubmitRequest {
    pub room_id: String,
    pub sender_user_id: String,
    pub sender_client_id: String,
    pub epoch: i64,
    pub content_type: MessageContentType,
    pub ciphertext: Vec<u8>,
    pub transcript_hash: Option<Vec<u8>>,
    pub reply_to: Option<String>,
    pub target_user_ids: Option<Vec<String>>,
    pub client_message_id: Option<String>,
}

#[derive(Debug)]
pub struct SubmitResult {
    pub outcome: SubmitOutcome,
    pub replayed: bool,
}

#[derive(Debug)]
pub struct DeleteRequest {
    pub room_id: String,
    pub message_id: String,
    pub requester_id: String,
    pub moderation_mode: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MessageContentType {
    Application,
    Commit,
    Proposal,
}

impl MessageContentType {
    pub fn as_str(&self) -> &'static str {
        match self {
            MessageContentType::Application => "application",
            MessageContentType::Commit => "commit",
            MessageContentType::Proposal => "proposal",
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum RoomMessageError {
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("room not found")]
    RoomNotFound,
    #[error("not a member")]
    NotAMember,
    #[error("epoch mismatch: expected {expected}, received {received}")]
    EpochMismatch { expected: i64, received: i64 },
    #[error("commit requires a transcript hash")]
    MissingTranscriptHash,
    #[error("application message requires an existing epoch")]
    NoEpochEstablished,
    #[error("reply target not found")]
    ReplyToNotFound,
    #[error("reply target not in room")]
    ReplyToNotInRoom,
    #[error("message not found")]
    MessageNotFound,
    #[error("message already deleted")]
    AlreadyDeleted,
    #[error("forbidden")]
    Forbidden,
    #[error("message deleted")]
    MessageDeleted,
    #[error("cannot edit deleted message")]
    EditDeleted,
    #[error("cannot edit an edit")]
    CannotEditEdit,
    #[error("content type mismatch")]
    ContentTypeMismatch,
    #[error("not sender")]
    NotSender,
    #[error("edit window expired")]
    WindowExpired,
    #[error("not editable")]
    NotEditable,
}

pub async fn submit_message(
    pool: &SqlitePool,
    req: SubmitRequest,
) -> Result<SubmitResult, RoomMessageError> {
    let mut conn = pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;

    let result = async {
        // 1. Verify sender is member
        let member_role: Option<(String,)> =
            sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
                .bind(&req.room_id)
                .bind(&req.sender_user_id)
                .fetch_optional(&mut *conn)
                .await?;

        if member_role.is_none() {
            return Err(RoomMessageError::NotAMember);
        }

        // 1b. Idempotent replay: the client_message_id is authoritative for
        // this room/sender/client tuple. Return the original outcome even if
        // the row was later soft-deleted or the request was re-encrypted.
        if let Some(ref client_message_id) = req.client_message_id {
            let existing = sqlx::query(
                r#"
                SELECT id, epoch, seq, content_type, reply_to, target_user_ids,
                       transcript_hash, created_at
                FROM room_messages
                WHERE room_id = ?
                  AND sender_user_id = ?
                  AND sender_client_id = ?
                  AND client_message_id = ?
                "#,
            )
            .bind(&req.room_id)
            .bind(&req.sender_user_id)
            .bind(&req.sender_client_id)
            .bind(client_message_id)
            .fetch_optional(&mut *conn)
            .await?;

            if let Some(row) = existing {
                let message_id: String = row.try_get("id")?;
                let row_epoch: i64 = row.try_get("epoch")?;
                let seq: i64 = row.try_get("seq")?;
                let content_type: String = row.try_get("content_type")?;
                let reply_to: Option<String> = row.try_get("reply_to")?;
                let target_json: Option<String> = row.try_get("target_user_ids")?;
                let transcript_hash: Option<Vec<u8>> = row.try_get("transcript_hash")?;
                let created_at: DateTime<Utc> = row.try_get("created_at")?;
                let outcome = if content_type == "commit" {
                    SubmitOutcome::Commit {
                        message_id,
                        new_epoch: row_epoch + 1,
                        transcript_hash,
                        created_at,
                    }
                } else {
                    let target_user_ids = target_json
                        .as_deref()
                        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok());
                    SubmitOutcome::Application {
                        message_id,
                        epoch: row_epoch,
                        seq,
                        reply_to,
                        target_user_ids,
                        created_at,
                    }
                };
                return Ok(SubmitResult {
                    outcome,
                    replayed: true,
                });
            }
        }

        // 2. Fetch current epoch row
        let epoch_row: Option<(i64, i64)> =
            sqlx::query_as("SELECT epoch, sequence FROM room_epochs WHERE room_id = ?")
                .bind(&req.room_id)
                .fetch_optional(&mut *conn)
                .await?;

        let (current_epoch, current_sequence) = match epoch_row {
            Some(row) => row,
            None => return Err(RoomMessageError::RoomNotFound),
        };

        // 3. Handle by content_type
        match req.content_type {
            MessageContentType::Commit => {
                if req.epoch != current_epoch {
                    return Err(RoomMessageError::EpochMismatch {
                        expected: current_epoch,
                        received: req.epoch,
                    });
                }

                // Optional: CoreCrypto clients cannot compute the confirmed
                // transcript hash. The epoch check above is authoritative.
                let transcript_hash = req.transcript_hash.clone();

                let message_id = Ulid::new().to_string();

                sqlx::query(
                    r#"
                    INSERT INTO room_messages (
                        id, room_id, sender_user_id, sender_client_id, epoch, seq,
                        content_type, ciphertext, transcript_hash, client_message_id
                    )
                    VALUES (?, ?, ?, ?, ?, 0, 'commit', ?, ?, ?)
                    "#,
                )
                .bind(&message_id)
                .bind(&req.room_id)
                .bind(&req.sender_user_id)
                .bind(&req.sender_client_id)
                .bind(current_epoch)
                .bind(&req.ciphertext)
                .bind(&req.transcript_hash)
                .bind(&req.client_message_id)
                .execute(&mut *conn)
                .await?;

                let new_epoch = current_epoch + 1;

                sqlx::query(
                    r#"
                    UPDATE room_epochs
                    SET epoch = ?, sequence = 0, confirmed_transcript_hash = COALESCE(?, confirmed_transcript_hash), updated_at = CURRENT_TIMESTAMP
                    WHERE room_id = ?
                    "#,
                )
                .bind(new_epoch)
                .bind(&transcript_hash)
                .bind(&req.room_id)
                .execute(&mut *conn)
                .await?;

                let (created_at,): (DateTime<Utc>,) =
                    sqlx::query_as("SELECT created_at FROM room_messages WHERE id = ?")
                        .bind(&message_id)
                        .fetch_one(&mut *conn)
                        .await?;

                Ok(SubmitResult {
                    outcome: SubmitOutcome::Commit {
                        message_id,
                        new_epoch,
                        transcript_hash,
                        created_at,
                    },
                    replayed: false,
                })
            }
            MessageContentType::Application | MessageContentType::Proposal => {
                if req.epoch != current_epoch {
                    return Err(RoomMessageError::EpochMismatch {
                        expected: current_epoch,
                        received: req.epoch,
                    });
                }

                // Validate reply_to if present
                if let Some(ref target_id) = req.reply_to {
                    let target_room_id: Option<(String,)> =
                        sqlx::query_as("SELECT room_id FROM room_messages WHERE id = ?")
                            .bind(target_id)
                            .fetch_optional(&mut *conn)
                            .await?;

                    match target_room_id {
                        None => {
                            return Err(RoomMessageError::ReplyToNotFound);
                        }
                        Some((target_room_id,)) => {
                            if target_room_id != req.room_id {
                                return Err(RoomMessageError::ReplyToNotInRoom);
                            }
                        }
                    }
                }

                let next_sequence = current_sequence + 1;
                let message_id = Ulid::new().to_string();

                let target_user_ids_json = req
                    .target_user_ids
                    .as_ref()
                    .map(|t| serde_json::to_string(t).unwrap_or_default());

                sqlx::query(
                    r#"
                    INSERT INTO room_messages (
                        id, room_id, sender_user_id, sender_client_id, epoch, seq,
                        content_type, ciphertext, reply_to, target_user_ids, client_message_id
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    "#,
                )
                .bind(&message_id)
                .bind(&req.room_id)
                .bind(&req.sender_user_id)
                .bind(&req.sender_client_id)
                .bind(current_epoch)
                .bind(next_sequence)
                .bind(req.content_type.as_str())
                .bind(&req.ciphertext)
                .bind(&req.reply_to)
                .bind(&target_user_ids_json)
                .bind(&req.client_message_id)
                .execute(&mut *conn)
                .await?;

                sqlx::query("UPDATE room_epochs SET sequence = ? WHERE room_id = ?")
                    .bind(next_sequence)
                    .bind(&req.room_id)
                    .execute(&mut *conn)
                    .await?;

                let (created_at,): (DateTime<Utc>,) =
                    sqlx::query_as("SELECT created_at FROM room_messages WHERE id = ?")
                        .bind(&message_id)
                        .fetch_one(&mut *conn)
                        .await?;

                Ok(SubmitResult {
                    outcome: SubmitOutcome::Application {
                        message_id,
                        epoch: current_epoch,
                        seq: next_sequence,
                        reply_to: req.reply_to,
                        target_user_ids: req.target_user_ids,
                        created_at,
                    },
                    replayed: false,
                })
            }
        }
    }
    .await;

    match result {
        Ok(outcome) => {
            sqlx::query("COMMIT").execute(&mut *conn).await?;
            Ok(outcome)
        }
        Err(err) => {
            let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
            Err(err)
        }
    }
}

pub async fn get_current_epoch(
    pool: &SqlitePool,
    room_id: &str,
    user_id: &str,
) -> Result<(i64, i64), RoomMessageError> {
    let is_member: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(user_id)
            .fetch_optional(pool)
            .await?;

    if is_member.is_none() {
        return Err(RoomMessageError::NotAMember);
    }

    let epoch_row: Option<(i64, i64)> =
        sqlx::query_as("SELECT epoch, sequence FROM room_epochs WHERE room_id = ?")
            .bind(room_id)
            .fetch_optional(pool)
            .await?;

    match epoch_row {
        Some(row) => Ok(row),
        None => Err(RoomMessageError::RoomNotFound),
    }
}

pub async fn list_messages(
    pool: &SqlitePool,
    query: ListMessagesQuery,
) -> Result<ListMessagesResult, RoomMessageError> {
    let is_member: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(&query.room_id)
            .bind(&query.requester_id)
            .fetch_optional(pool)
            .await?;

    if is_member.is_none() {
        return Err(RoomMessageError::NotAMember);
    }

    let limit = if query.limit <= 0 {
        50
    } else {
        query.limit.clamp(1, 500)
    };

    let fetch_limit = limit + 1;

    let like_pattern = format!("%\"{}\"%", query.requester_id);

    let (messages, has_more) = match query.since {
        Some(since) => {
            let rows = sqlx::query(
                r#"
                    SELECT id, room_id, sender_user_id, sender_client_id, sender_type, bot_id, epoch, seq, content_type, ciphertext, reply_to, target_user_ids, edit_of, edit_sequence, edited_at, deleted_at, created_at, bot_signature, bot_kt_leaf_index
                FROM room_messages
                WHERE room_id = ?
                      AND (target_user_ids IS NULL OR sender_user_id = ? OR target_user_ids LIKE ?)
                  AND (epoch, seq) > (?, ?)
                ORDER BY epoch ASC, seq ASC
                LIMIT ?
                "#,
            )
            .bind(&query.room_id)
                .bind(&query.requester_id)
                .bind(&like_pattern)
            .bind(since.epoch)
            .bind(since.seq)
            .bind(fetch_limit)
            .fetch_all(pool)
            .await?;

            let msg_ids: Vec<String> = rows.iter().map(|r| r.get("id")).collect();
            let reactions_map = crate::reactions::list::list_reactions_for_messages(
                pool,
                &query.room_id,
                &query.requester_id,
                &msg_ids,
            )
            .await
            .unwrap_or_default();

            let mut msgs: Vec<RoomMessageView> = rows
                .into_iter()
                .filter_map(|row| {
                    let id: String = row.get("id");
                    let sender_user_id: Option<String> = row.get("sender_user_id");
                    let target_user_ids_raw: Option<String> = row.get("target_user_ids");
                    let target_user_ids: Option<Vec<String>> =
                        target_user_ids_raw.and_then(|s| serde_json::from_str(&s).ok());

                    if let Some(ref targets) = target_user_ids {
                        let is_sender = match &sender_user_id {
                            Some(uid) => uid == &query.requester_id,
                            None => false,
                        };
                        if !is_sender && !targets.contains(&query.requester_id) {
                            return None;
                        }
                    }

                    let sender_type: String = row.try_get("sender_type").unwrap_or_else(|_| "user".to_string());
                    let bot_id: Option<String> = row.try_get("bot_id").ok().flatten();
                    let sender_id = if sender_type == "bot" {
                        bot_id.clone().unwrap_or_default()
                    } else {
                        sender_user_id.unwrap_or_default()
                    };
                    let ciphertext_bytes: Option<Vec<u8>> = row.get("ciphertext");
                    let ciphertext = ciphertext_bytes.map(|b| BASE64.encode(&b));

                    let reactions = reactions_map.get(&id).cloned().unwrap_or_default();
                    let is_bot = sender_type == "bot";
                    let bot_key_leaf_index: Option<i64> = if is_bot {
                        row.try_get("bot_kt_leaf_index").ok().flatten()
                    } else {
                        None
                    };
                    let bot_signature: Option<String> = if is_bot {
                        row.try_get("bot_signature").ok().flatten()
                    } else {
                        None
                    };
                    Some(RoomMessageView {
                        id,
                        room_id: row.get("room_id"),
                        sender_type,
                        sender_id,
                        sender_client_id: row.get("sender_client_id"),
                        bot_id,
                        epoch: row.get("epoch"),
                        seq: row.get("seq"),
                        content_type: row.get("content_type"),
                        ciphertext,
                        reply_to: row.get("reply_to"),
                        target_user_ids,
                        edit_of: row.get("edit_of"),
                        edit_sequence: row.get("edit_sequence"),
                        read_by_count: 0,
                        edited_at: row.get("edited_at"),
                        deleted_at: row.get("deleted_at"),
                        created_at: row.get("created_at"),
                        reactions,
                        bot_key_leaf_index,
                        bot_signature,
                    })
                })
                .collect();

            let has_more = msgs.len() as i64 > limit;
            if has_more {
                msgs.pop();
            }
            (msgs, has_more)
        }
        None => {
            let rows = sqlx::query(
                r#"
                    SELECT id, room_id, sender_user_id, sender_client_id, sender_type, bot_id, epoch, seq, content_type, ciphertext, reply_to, target_user_ids, edit_of, edit_sequence, edited_at, deleted_at, created_at, bot_signature, bot_kt_leaf_index
                FROM room_messages
                WHERE room_id = ?
                      AND (target_user_ids IS NULL OR sender_user_id = ? OR target_user_ids LIKE ?)
                ORDER BY epoch DESC, seq DESC
                LIMIT ?
                "#,
            )
            .bind(&query.room_id)
                .bind(&query.requester_id)
                .bind(&like_pattern)
            .bind(fetch_limit)
            .fetch_all(pool)
            .await?;

            let msg_ids: Vec<String> = rows.iter().map(|r| r.get("id")).collect();
            let reactions_map = crate::reactions::list::list_reactions_for_messages(
                pool,
                &query.room_id,
                &query.requester_id,
                &msg_ids,
            )
            .await
            .unwrap_or_default();

            let mut msgs: Vec<RoomMessageView> = rows
                .into_iter()
                .filter_map(|row| {
                    let id: String = row.get("id");
                    let sender_user_id: Option<String> = row.get("sender_user_id");
                    let target_user_ids_raw: Option<String> = row.get("target_user_ids");
                    let target_user_ids: Option<Vec<String>> =
                        target_user_ids_raw.and_then(|s| serde_json::from_str(&s).ok());

                    if let Some(ref targets) = target_user_ids {
                        let is_sender = match &sender_user_id {
                            Some(uid) => uid == &query.requester_id,
                            None => false,
                        };
                        if !is_sender && !targets.contains(&query.requester_id) {
                            return None;
                        }
                    }

                    let sender_type: String = row.try_get("sender_type").unwrap_or_else(|_| "user".to_string());
                    let bot_id: Option<String> = row.try_get("bot_id").ok().flatten();
                    let sender_id = if sender_type == "bot" {
                        bot_id.clone().unwrap_or_default()
                    } else {
                        sender_user_id.unwrap_or_default()
                    };
                    let ciphertext_bytes: Option<Vec<u8>> = row.get("ciphertext");
                    let ciphertext = ciphertext_bytes.map(|b| BASE64.encode(&b));

                    let reactions = reactions_map.get(&id).cloned().unwrap_or_default();
                    let is_bot = sender_type == "bot";
                    let bot_key_leaf_index: Option<i64> = if is_bot {
                        row.try_get("bot_kt_leaf_index").ok().flatten()
                    } else {
                        None
                    };
                    let bot_signature: Option<String> = if is_bot {
                        row.try_get("bot_signature").ok().flatten()
                    } else {
                        None
                    };
                    Some(RoomMessageView {
                        id,
                        room_id: row.get("room_id"),
                        sender_type,
                        sender_id,
                        sender_client_id: row.get("sender_client_id"),
                        bot_id,
                        epoch: row.get("epoch"),
                        seq: row.get("seq"),
                        content_type: row.get("content_type"),
                        ciphertext,
                        reply_to: row.get("reply_to"),
                        target_user_ids,
                        edit_of: row.get("edit_of"),
                        edit_sequence: row.get("edit_sequence"),
                        read_by_count: 0,
                        edited_at: row.get("edited_at"),
                        deleted_at: row.get("deleted_at"),
                        created_at: row.get("created_at"),
                        reactions,
                        bot_key_leaf_index,
                        bot_signature,
                    })
                })
                .collect();

            let has_more = msgs.len() as i64 > limit;
            if has_more {
                msgs.pop();
            }
            msgs.reverse();
            (msgs, has_more)
        }
    };

    let next_cursor = messages.last().map(|m| MessageCursor {
        epoch: m.epoch,
        seq: m.seq,
    });

    Ok(ListMessagesResult {
        messages,
        next_cursor,
        has_more,
    })
}

pub async fn get_message_ciphertext(
    pool: &SqlitePool,
    room_id: &str,
    user_id: &str,
    message_id: &str,
) -> Result<Vec<u8>, RoomMessageError> {
    let is_member: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(user_id)
            .fetch_optional(pool)
            .await?;

    if is_member.is_none() {
        return Err(RoomMessageError::NotAMember);
    }

    let row_opt: Option<(Vec<u8>, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT ciphertext, deleted_at FROM room_messages WHERE id = ? AND room_id = ?",
    )
    .bind(message_id)
    .bind(room_id)
    .fetch_optional(pool)
    .await?;

    match row_opt {
        Some((_, Some(_))) => Err(RoomMessageError::MessageDeleted),
        Some((ct, None)) => Ok(ct),
        None => Err(RoomMessageError::MessageNotFound),
    }
}

#[derive(Debug, Clone)]
pub struct DeleteResult {
    pub sender_user_id: String,
    pub target_user_ids: Option<Vec<String>>,
}

pub async fn delete_message(
    pool: &SqlitePool,
    req: DeleteRequest,
) -> Result<DeleteResult, RoomMessageError> {
    let mut conn = pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;

    let result = async {
        // 1. Verify requester is member
        let member_role: Option<(String,)> =
            sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
                .bind(&req.room_id)
                .bind(&req.requester_id)
                .fetch_optional(&mut *conn)
                .await?;

        let role = match member_role {
            Some((r,)) => r,
            None => return Err(RoomMessageError::NotAMember),
        };

        // 2. Fetch message
        let msg_row: Option<(String, Option<DateTime<Utc>>, Option<String>)> = sqlx::query_as(
            "SELECT sender_user_id, deleted_at, target_user_ids FROM room_messages WHERE id = ? AND room_id = ?",
        )
        .bind(&req.message_id)
        .bind(&req.room_id)
        .fetch_optional(&mut *conn)
        .await?;

        let (sender_user_id, deleted_at, target_user_ids_raw) = match msg_row {
            Some(row) => row,
            None => return Err(RoomMessageError::MessageNotFound),
        };

        if deleted_at.is_some() {
            return Err(RoomMessageError::AlreadyDeleted);
        }

        // 3. Verify authorization
        let authorized = req.requester_id == sender_user_id
            || role == "owner"
            || (role == "moderator" && req.moderation_mode == "discord");

        if !authorized {
            return Err(RoomMessageError::Forbidden);
        }

        // 4. Tombstone message
        sqlx::query(
            "UPDATE room_messages SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND room_id = ?",
        )
        .bind(&req.message_id)
        .bind(&req.room_id)
        .execute(&mut *conn)
        .await?;

        let target_user_ids: Option<Vec<String>> = target_user_ids_raw
            .as_ref()
            .and_then(|s| serde_json::from_str(s).ok());

        Ok(DeleteResult {
            sender_user_id,
            target_user_ids,
        })
    }
    .await;

    match result {
        Ok(res) => {
            sqlx::query("COMMIT").execute(&mut *conn).await?;
            Ok(res)
        }
        Err(err) => {
            let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
            Err(err)
        }
    }
}

pub async fn edit_message(
    pool: &SqlitePool,
    req: EditRequest,
    edit_window_seconds: i64,
) -> Result<RoomMessageView, RoomMessageError> {
    let mut conn = pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;

    let result = async {
        // 1. Verify requester is member
        let member_role: Option<(String,)> =
            sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
                .bind(&req.room_id)
                .bind(&req.requester_user_id)
                .fetch_optional(&mut *conn)
                .await?;

        if member_role.is_none() {
            return Err(RoomMessageError::NotAMember);
        }

        // 2. Fetch original message
        #[derive(sqlx::FromRow)]
        struct OrigMsgRow {
            sender_user_id: String,
            content_type: String,
            created_at: DateTime<Utc>,
            deleted_at: Option<DateTime<Utc>>,
            epoch: i64,
            edit_of: Option<String>,
            reply_to: Option<String>,
            target_user_ids: Option<String>,
        }

        let orig_row: Option<OrigMsgRow> =
            sqlx::query_as(
                "SELECT sender_user_id, content_type, created_at, deleted_at, epoch, edit_of, reply_to, target_user_ids FROM room_messages WHERE id = ? AND room_id = ?"
            )
            .bind(&req.message_id)
            .bind(&req.room_id)
            .fetch_optional(&mut *conn)
            .await?;

        let OrigMsgRow { sender_user_id, content_type: orig_content_type, created_at, deleted_at, epoch: original_epoch, edit_of, reply_to: orig_reply_to, target_user_ids: orig_target_user_ids_raw } = match orig_row {
            Some(row) => row,
            None => return Err(RoomMessageError::MessageNotFound),
        };

        let orig_target_user_ids: Option<Vec<String>> = orig_target_user_ids_raw
            .as_ref()
            .and_then(|s| serde_json::from_str(s).ok());

        // Flat chain check: Edits cannot chain off other edits
        if edit_of.is_some() {
            return Err(RoomMessageError::CannotEditEdit);
        }

        // Reject if deleted
        if deleted_at.is_some() {
            return Err(RoomMessageError::EditDeleted);
        }

        // Only application messages are editable.
        if orig_content_type != "application" {
            return Err(RoomMessageError::NotEditable);
        }

        // Validate request content_type if provided
        if let Some(ref req_ct) = req.content_type {
            if req_ct != &orig_content_type {
                return Err(RoomMessageError::ContentTypeMismatch);
            }
        }

        // Verify requester is sender
        if sender_user_id != req.requester_user_id {
            return Err(RoomMessageError::NotSender);
        }

        // Enforce edit window (created_at + window_seconds < now)
        let now = Utc::now();
        let elapsed = (now - created_at).num_seconds();
        if elapsed > edit_window_seconds {
            return Err(RoomMessageError::WindowExpired);
        }

        // Fetch MAX(edit_sequence) for this original
        let max_seq_row: Option<(Option<i64>,)> =
            sqlx::query_as("SELECT MAX(edit_sequence) FROM room_messages WHERE edit_of = ?")
                .bind(&req.message_id)
                .fetch_optional(&mut *conn)
                .await?;

        let next_edit_sequence = match max_seq_row {
            Some((Some(max_seq),)) => max_seq + 1,
            _ => 1,
        };

        let final_content_type = req.content_type.as_deref().unwrap_or(&orig_content_type);

        // Insert edit row (edited_at is set on the edit row itself per §7.6)
        let edit_id = Ulid::new().to_string();
        sqlx::query(
            r#"
            INSERT INTO room_messages (
                id, room_id, sender_user_id, sender_client_id,
                epoch, seq, content_type, ciphertext, reply_to, target_user_ids,
                edit_of, edit_sequence, edited_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            "#,
        )
        .bind(&edit_id)
        .bind(&req.room_id)
        .bind(&req.requester_user_id)
        .bind(&req.requester_client_id)
        .bind(original_epoch)
        .bind(final_content_type)
        .bind(&req.new_ciphertext)
        .bind(&orig_reply_to)
        .bind(&orig_target_user_ids_raw)
        .bind(&req.message_id)
        .bind(next_edit_sequence)
        .execute(&mut *conn)
        .await?;

        let (edit_created_at,): (DateTime<Utc>,) =
            sqlx::query_as("SELECT created_at FROM room_messages WHERE id = ?")
                .bind(&edit_id)
                .fetch_one(&mut *conn)
                .await?;

        Ok(RoomMessageView {
            id: edit_id,
            room_id: req.room_id,
            sender_type: "user".to_string(),
            sender_id: req.requester_user_id,
            sender_client_id: req.requester_client_id,
            bot_id: None,
            epoch: original_epoch,
            seq: 0,
            content_type: final_content_type.to_string(),
            ciphertext: Some(BASE64.encode(&req.new_ciphertext)),
            reply_to: orig_reply_to,
            target_user_ids: orig_target_user_ids,
            edit_of: Some(req.message_id),
            edit_sequence: next_edit_sequence,
            read_by_count: 0,
            edited_at: Some(edit_created_at),
            deleted_at: None,
            created_at: edit_created_at,
            reactions: vec![],
            bot_key_leaf_index: None,
            bot_signature: None,
        })
    }
    .await;

    match result {
        Ok(res) => {
            sqlx::query("COMMIT").execute(&mut *conn).await?;
            Ok(res)
        }
        Err(err) => {
            let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
            Err(err)
        }
    }
}
