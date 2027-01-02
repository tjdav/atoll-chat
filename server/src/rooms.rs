use base64::engine::general_purpose::{STANDARD as BASE64_STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use ulid::Ulid;
use utoipa::ToSchema;

use crate::limits::{InstanceLimits, ServerHardMax};
use crate::sockudo::Publisher;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow, ToSchema)]
pub struct Room {
    pub id: String,
    pub owner_id: String,
    pub metadata: Option<String>,
    pub metadata_version: i64,
    pub retention_days: Option<i64>,
    pub max_file_size_bytes: Option<i64>,
    pub moderation_override: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RoomWithRole {
    #[serde(flatten)]
    pub room: Room,
    pub current_user_role: String,
    pub member_count: u32,
    pub effective_max_file_size_bytes: i64,
    pub effective_message_retention_days: i64,
}

/// Computes the effective file-size limit for a room.
/// Effective = MIN(room_override, instance_limit, server_max).
/// `room_override` is nullable; when None, the instance limit is used.
pub fn effective_file_size_limit(
    room_override: Option<i64>,
    instance_limit: i64,
    server_max: i64,
) -> i64 {
    let candidate = match room_override {
        Some(r) => r.min(instance_limit),
        None => instance_limit,
    };
    candidate.min(server_max)
}

/// Computes the effective message retention for a room, in days.
/// Returns 0 when retention is "forever" (no pruning).
/// Effective = MIN(room_override, instance_limit, server_max).
/// `room_override` is nullable; when None, the instance limit is used.
/// A value of 0 means "forever" and short-circuits the MIN — 0 is the
/// least restrictive value, so it wins over any larger limit.
pub fn effective_message_retention_days(
    room_override: Option<i64>,
    instance_limit: i64,
    server_max: i64,
) -> i64 {
    let candidate = match room_override {
        Some(r) if r > 0 => r.min(instance_limit),
        _ if room_override == Some(0) => 0,
        _ => instance_limit,
    };
    if candidate == 0 || instance_limit == 0 || server_max == 0 {
        0
    } else {
        candidate.min(server_max)
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PendingRemove {
    pub id: String,
    pub room_id: String,
    pub target_user_id: Option<String>,
    pub target_bot_id: Option<String>,
    pub target_client_id: Option<String>,
    pub queued_at: DateTime<Utc>,
    pub stale_at: Option<DateTime<Utc>>,
    pub remove_confirmed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RoomMember {
    pub user_id: String,
    pub username_token: String,
    pub encrypted_display: Option<String>,
    pub role: String,
    pub joined_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RoomMemberItem {
    User {
        user_id: String,
        role: String,
        joined_at: DateTime<Utc>,
    },
    Bot {
        bot_id: String,
        display_name: String,
        handle: String,
        role: String,
        joined_at: DateTime<Utc>,
    },
}

pub enum MlsTarget<'a> {
    User(&'a str),
    Bot(&'a str),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct QueuedAdd {
    pub add_id: String,
    pub target_client_id: String,
    pub key_package_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AddMemberOutcome {
    pub member: RoomMember,
    pub added_client_ids: Vec<String>,
    pub member_added: bool,
    pub welcome_created: bool,
    pub welcome_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PendingAddView {
    pub id: String,
    pub target_user_id: Option<String>,
    pub target_bot_id: Option<String>,
    pub target_client_id: String,
    pub key_package_id: String,
    pub cipher_suite: i64,
    #[schema(value_type = String, format = Binary)]
    pub key_package_data: String,
    pub queued_at: DateTime<Utc>,
    /// Set when a self-repair request needs an exact-client remove/re-add
    /// because the device is already in the group roster.
    pub repair: bool,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RoomMlsClient {
    pub user_id: String,
    pub client_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SelfRepairOutcome {
    pub pending_add: PendingAddView,
    pub created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemberCursor {
    pub room_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub segment: Option<String>,
}

impl MemberCursor {
    pub fn encode(&self) -> String {
        let json = serde_json::to_string(self).unwrap_or_default();
        URL_SAFE_NO_PAD.encode(json.as_bytes())
    }

    pub fn decode(encoded: &str) -> Option<Self> {
        let bytes = URL_SAFE_NO_PAD.decode(encoded.trim()).ok()?;
        serde_json::from_slice(&bytes).ok()
    }
}

#[derive(Debug, Clone)]
pub struct ListMembersQuery {
    pub room_id: String,
    pub requester_id: String,
    pub limit: usize,
    pub cursor: Option<MemberCursor>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListMembersResult {
    pub members: Vec<RoomMemberItem>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Default)]
pub struct CreateRoomOptions {
    pub retention_days: Option<i64>,
    pub max_file_size_bytes: Option<i64>,
    pub creator_client_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LeaveOutcome {
    Left,
    TransferredOwnership { new_owner_id: String },
    RoomDeleted,
}

#[derive(Debug, thiserror::Error)]
pub enum RoomError {
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("room not found")]
    RoomNotFound,
    #[error("user not a member of this room")]
    NotAMember,
    #[error("insufficient privileges")]
    Forbidden,
    #[error("room is full")]
    RoomFull,
    #[error("user not found")]
    UserNotFound,
    #[error("user already a member")]
    AlreadyMember,
    #[error("rooms per user limit reached")]
    RoomLimitReached,
    #[error("invalid retention value")]
    InvalidRetention,
    #[error("invalid file size value")]
    InvalidFileSize,
    #[error("target is not a member of this room")]
    TargetNotAMember,
    #[error("cannot kick the room owner")]
    CannotKickOwner,
    #[error("cannot kick yourself")]
    CannotKickSelf,
    #[error("moderation requires Discord mode")]
    ModerationDisabled,
    #[error("target is already a moderator")]
    AlreadyModerator,
    #[error("target is not a moderator")]
    NotAModerator,
    #[error("cannot promote or demote the room owner")]
    CannotModifyOwner,
    #[error("target is already the room owner")]
    AlreadyOwner,
    #[error("cannot transfer ownership to yourself")]
    CannotTransferToSelf,
    #[error("no pending ownership transfer")]
    NoPendingTransfer,
    #[error("target user has no registered devices")]
    TargetHasNoDevice,
    #[error("target user has no available key packages")]
    TargetHasNoKeyPackage,
    #[error("client id does not belong to the user")]
    InvalidClientId,
    #[error("pending remove not found")]
    RemoveNotFound,
    #[error("pending add not found")]
    PendingAddNotFound,
    #[error("pending add already consumed")]
    AlreadyConsumed,
}

#[derive(Debug, thiserror::Error)]
pub enum RoomMetadataError {
    #[error("metadata exceeds {0} bytes (got {1})")]
    TooLarge(usize, usize),
    #[error("metadata must be valid base64url")]
    InvalidEncoding,
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("room not found")]
    RoomNotFound,
    #[error("not a member")]
    NotAMember,
    #[error("insufficient privileges")]
    Forbidden,
    #[error("invalid retention value")]
    InvalidRetention,
    #[error("invalid moderation mode")]
    InvalidModerationMode,
}

/// Validates that the metadata blob is a well-formed base64url string
/// that decodes to at most `max_bytes` bytes.
pub fn validate_metadata_blob(value: &str, max_bytes: usize) -> Result<(), RoomMetadataError> {
    use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};

    let bytes = URL_SAFE_NO_PAD
        .decode(value)
        .or_else(|_| URL_SAFE.decode(value))
        .map_err(|_| RoomMetadataError::InvalidEncoding)?;

    if bytes.len() > max_bytes {
        return Err(RoomMetadataError::TooLarge(max_bytes, bytes.len()));
    }

    Ok(())
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RoomMetadataResult {
    pub room_id: String,
    pub metadata: Option<String>,
    pub metadata_version: i64,
    pub retention_days: Option<i64>,
    pub effective_message_retention_days: i64,
    pub moderation_override: Option<String>,
}

/// A PATCH /rooms/:id body. `Some(None)` clears a nullable field, `None`
/// leaves it untouched.
#[derive(Debug, Default)]
pub struct RoomUpdate {
    pub metadata: Option<Option<String>>,
    pub retention_days: Option<Option<i64>>,
    /// Per-room moderation mode (`messenger`/`discord`); `null` clears it.
    pub moderation_override: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RetentionPreviewResult {
    pub current_retention_days: i64,
    pub proposed_retention_days: i64,
    pub messages_affected: i64,
    pub attachments_affected: i64,
    pub oldest_affected_at: Option<DateTime<Utc>>,
    pub newest_affected_at: Option<DateTime<Utc>>,
}

pub async fn preview_retention_change(
    pool: &SqlitePool,
    room_id: &str,
    proposed_retention_days: i64,
    limits: &InstanceLimits,
    server_max: &ServerHardMax,
) -> Result<RetentionPreviewResult, RoomError> {
    let room_row: Option<(Option<i64>,)> =
        sqlx::query_as("SELECT retention_days FROM rooms WHERE id = ?")
            .bind(room_id)
            .fetch_optional(pool)
            .await?;

    let room_retention = match room_row {
        Some((r,)) => r,
        None => return Err(RoomError::RoomNotFound),
    };

    let current_retention_days = effective_message_retention_days(
        room_retention,
        limits.attachment_retention_days,
        server_max.attachment_retention_days,
    );

    if proposed_retention_days == 0 {
        return Ok(RetentionPreviewResult {
            current_retention_days,
            proposed_retention_days: 0,
            messages_affected: 0,
            attachments_affected: 0,
            oldest_affected_at: None,
            newest_affected_at: None,
        });
    }

    let msg_stats: (i64, Option<DateTime<Utc>>, Option<DateTime<Utc>>) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            MIN(created_at),
            MAX(created_at)
        FROM room_messages
        WHERE room_id = ?
          AND created_at < datetime('now', '-' || ? || ' days')
          AND deleted_at IS NULL
          AND content_type NOT IN ('commit', 'proposal')
        "#,
    )
    .bind(room_id)
    .bind(proposed_retention_days)
    .fetch_one(pool)
    .await?;

    let att_stats: (i64, Option<DateTime<Utc>>, Option<DateTime<Utc>>) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*),
            MIN(created_at),
            MAX(created_at)
        FROM attachments
        WHERE room_id = ?
          AND created_at < datetime('now', '-' || ? || ' days')
        "#,
    )
    .bind(room_id)
    .bind(proposed_retention_days)
    .fetch_one(pool)
    .await?;

    let messages_affected = msg_stats.0;
    let attachments_affected = att_stats.0;

    let oldest_affected_at = match (msg_stats.1, att_stats.1) {
        (Some(m), Some(a)) => Some(m.min(a)),
        (Some(m), None) => Some(m),
        (None, Some(a)) => Some(a),
        (None, None) => None,
    };

    let newest_affected_at = match (msg_stats.2, att_stats.2) {
        (Some(m), Some(a)) => Some(m.max(a)),
        (Some(m), None) => Some(m),
        (None, Some(a)) => Some(a),
        (None, None) => None,
    };

    Ok(RetentionPreviewResult {
        current_retention_days,
        proposed_retention_days,
        messages_affected,
        attachments_affected,
        oldest_affected_at,
        newest_affected_at,
    })
}

pub async fn update_room_metadata(
    pool: &SqlitePool,
    publisher: &Publisher,
    room_id: &str,
    requester_id: &str,
    update: RoomUpdate,
    max_metadata_bytes: usize,
    instance_moderation_mode: &str,
    limits: &InstanceLimits,
    server_max: &ServerHardMax,
) -> Result<RoomMetadataResult, RoomMetadataError> {
    let mut tx = pool.begin().await?;

    // 1. Verify requester membership and fetch current values.
    let member_row: Option<(String, Option<String>, i64, Option<String>, Option<i64>)> =
        sqlx::query_as(
            r#"
            SELECT rm.role, r.metadata, r.metadata_version, r.moderation_override, r.retention_days
            FROM room_members rm
            JOIN rooms r ON r.id = rm.room_id
            WHERE rm.room_id = ? AND rm.user_id = ?
            "#,
        )
        .bind(room_id)
        .bind(requester_id)
        .fetch_optional(&mut *tx)
        .await?;

    let (role, current_metadata, current_version, moderation_override, current_retention) =
        match member_row {
            Some(row) => row,
            None => return Err(RoomMetadataError::RoomNotFound),
        };

    // Effective moderation mode resolves per-room override, falling back to instance setting.
    let effective_moderation_mode = moderation_override
        .as_deref()
        .unwrap_or(instance_moderation_mode);

    // 2. Authorization per §3.2: metadata is owner or Discord moderator;
    //    retention and the moderation override are owner-only.
    let metadata_changing = update.metadata.is_some();
    let retention_changing = update.retention_days.is_some();
    let moderation_changing = update.moderation_override.is_some();
    let can_edit_metadata =
        role == "owner" || (role == "moderator" && effective_moderation_mode == "discord");
    if metadata_changing && !can_edit_metadata {
        return Err(RoomMetadataError::Forbidden);
    }
    if (retention_changing || moderation_changing) && role != "owner" {
        return Err(RoomMetadataError::Forbidden);
    }

    // The override is the room's own moderation mode or nothing (inherit).
    let next_moderation = match update.moderation_override {
        Some(Some(ref mode)) => {
            let normalized = mode.trim().to_lowercase();
            if normalized != "messenger" && normalized != "discord" {
                return Err(RoomMetadataError::InvalidModerationMode);
            }
            Some(normalized)
        }
        Some(None) => None,
        None => moderation_override.clone(),
    };
    let moderation_changed = moderation_changing && next_moderation != moderation_override;

    // 3. Validate the metadata blob when the field is present.
    let clean_metadata = match &update.metadata {
        Some(Some(m)) => {
            validate_metadata_blob(m, max_metadata_bytes)?;
            use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
            let decoded = URL_SAFE_NO_PAD
                .decode(m)
                .or_else(|_| URL_SAFE.decode(m))
                .map_err(|_| RoomMetadataError::InvalidEncoding)?;
            Some(URL_SAFE_NO_PAD.encode(decoded))
        }
        Some(None) => None,
        None => current_metadata.clone(),
    };

    // 4. Validate and clamp retention (0 = forever, the least restrictive).
    let next_retention = match update.retention_days {
        Some(Some(retention)) => {
            if !(0..=365).contains(&retention) {
                return Err(RoomMetadataError::InvalidRetention);
            }
            let mut clamped = retention;
            if limits.attachment_retention_days > 0 {
                clamped = clamped.min(limits.attachment_retention_days);
            }
            if server_max.attachment_retention_days > 0 {
                clamped = clamped.min(server_max.attachment_retention_days);
            }
            Some(clamped)
        }
        Some(None) => None,
        None => current_retention,
    };

    let metadata_changed = metadata_changing && clean_metadata != current_metadata;
    let retention_changed = retention_changing && next_retention != current_retention;
    let effective_message_retention_days = effective_message_retention_days(
        next_retention,
        limits.attachment_retention_days,
        server_max.attachment_retention_days,
    );

    // 5. No-Op: nothing actually changed; keep the version and skip the event.
    if !metadata_changed && !retention_changed && !moderation_changed {
        tx.commit().await?;
        return Ok(RoomMetadataResult {
            room_id: room_id.to_string(),
            metadata: clean_metadata,
            metadata_version: current_version,
            retention_days: next_retention,
            effective_message_retention_days,
            moderation_override: next_moderation,
        });
    }

    // 6. Update row; the metadata version only moves for metadata changes.
    let new_version = if metadata_changed {
        current_version + 1
    } else {
        current_version
    };
    sqlx::query(
        r#"
        UPDATE rooms
        SET metadata = ?,
            metadata_version = ?,
            retention_days = ?,
            moderation_override = ?
        WHERE id = ?
        "#,
    )
    .bind(&clean_metadata)
    .bind(new_version)
    .bind(next_retention)
    .bind(&next_moderation)
    .bind(room_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let result = RoomMetadataResult {
        room_id: room_id.to_string(),
        metadata: clean_metadata,
        metadata_version: new_version,
        retention_days: next_retention,
        effective_message_retention_days,
        moderation_override: next_moderation.clone(),
    };

    // 7. Post-commit: publish room.updated on private-room-{room_id} per §8.9.
    //    Only changed fields travel, so a retention change cannot clear an
    //    unrelated encrypted metadata blob on receivers.
    let mut payload = serde_json::Map::new();
    payload.insert("room_id".to_string(), serde_json::json!(result.room_id));
    if metadata_changed {
        payload.insert("metadata".to_string(), serde_json::json!(result.metadata));
    }
    if retention_changed {
        payload.insert(
            "retention_days".to_string(),
            serde_json::json!(result.retention_days),
        );
    }
    if moderation_changed {
        payload.insert(
            "moderation_override".to_string(),
            serde_json::json!(result.moderation_override),
        );
    }
    let channel = format!("private-room-{}", room_id);
    if let Err(e) = publisher
        .publish(&channel, "room.updated", serde_json::Value::Object(payload))
        .await
    {
        tracing::warn!(error = %e, room_id = %room_id, "room.updated publish failed");
    }

    Ok(result)
}

pub async fn create_room(
    pool: &SqlitePool,
    owner_id: &str,
    options: CreateRoomOptions,
    limits: &InstanceLimits,
    server_max: &ServerHardMax,
) -> Result<Room, RoomError> {
    let mut tx = pool.begin().await?;

    // 1. Check room count for owner
    let count_row: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM room_members WHERE user_id = ?")
        .bind(owner_id)
        .fetch_one(&mut *tx)
        .await?;

    let effective_limit = limits.rooms_per_user.min(server_max.rooms_per_user);
    if count_row.0 >= effective_limit {
        return Err(RoomError::RoomLimitReached);
    }

    // 2. Validate retention_days
    let clamped_retention = if let Some(r) = options.retention_days {
        if !(0..=365).contains(&r) {
            return Err(RoomError::InvalidRetention);
        }

        let mut clamped = r;
        if limits.attachment_retention_days > 0 {
            clamped = clamped.min(limits.attachment_retention_days);
        }
        if server_max.attachment_retention_days > 0 {
            clamped = clamped.min(server_max.attachment_retention_days);
        }
        Some(clamped)
    } else {
        None
    };

    // 3. Validate max_file_size_bytes
    let clamped_file_size = if let Some(f) = options.max_file_size_bytes {
        if f < 1 || f > server_max.file_size_bytes {
            return Err(RoomError::InvalidFileSize);
        }

        Some(
            f.min(limits.file_size_bytes)
                .min(server_max.file_size_bytes),
        )
    } else {
        None
    };

    // 4. Generate room ID (16 random bytes base64url unpadded = 22 chars)
    let mut bytes = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let room_id = URL_SAFE_NO_PAD.encode(bytes);

    // 5. Insert into rooms
    sqlx::query(
        r#"
        INSERT INTO rooms (id, owner_id, retention_days, max_file_size_bytes)
        VALUES (?, ?, ?, ?)
        "#,
    )
    .bind(&room_id)
    .bind(owner_id)
    .bind(clamped_retention)
    .bind(clamped_file_size)
    .execute(&mut *tx)
    .await?;

    // 6. Insert into room_members
    sqlx::query(
        r#"
        INSERT INTO room_members (room_id, user_id, role, joined_via)
        VALUES (?, ?, 'owner', 'create')
        "#,
    )
    .bind(&room_id)
    .bind(owner_id)
    .execute(&mut *tx)
    .await?;

    // 7. Insert into room_epochs
    sqlx::query(
        r#"
        INSERT INTO room_epochs (room_id, epoch, sequence)
        VALUES (?, 0, 0)
        "#,
    )
    .bind(&room_id)
    .execute(&mut *tx)
    .await?;

    // 7b. Best-effort queue adds for the creator's other registered devices
    // so the same account can join the MLS group from every device. Missing
    // KeyPackages only skip that device; self-repair can fill the gap later.
    if let Some(creator_client_id) = options.creator_client_id.as_deref() {
        let creator_client_id = creator_client_id.trim();
        if creator_client_id.is_empty() {
            return Err(RoomError::InvalidClientId);
        }
        let device_exists: Option<(i32,)> =
            sqlx::query_as("SELECT 1 FROM devices WHERE user_id = ? AND client_id = ?")
                .bind(owner_id)
                .bind(creator_client_id)
                .fetch_optional(&mut *tx)
                .await?;
        if device_exists.is_none() {
            return Err(RoomError::InvalidClientId);
        }
        queue_pending_user_adds_excluding(&mut tx, &room_id, owner_id, &[creator_client_id])
            .await?;
    }

    // 8. Fetch the created room to get created_at
    let room = sqlx::query_as::<_, Room>(
        r#"
        SELECT id, owner_id, metadata, metadata_version, retention_days, max_file_size_bytes, moderation_override, created_at
        FROM rooms
        WHERE id = ?
        "#,
    )
    .bind(&room_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(room)
}

pub async fn list_rooms_for_user(
    pool: &SqlitePool,
    user_id: &str,
) -> Result<Vec<RoomWithRole>, RoomError> {
    let rows = sqlx::query(
        r#"
        SELECT r.id, r.owner_id, r.metadata, r.metadata_version, r.retention_days, r.max_file_size_bytes, r.moderation_override, r.created_at,
               rm.role AS current_user_role,
               (SELECT COUNT(*) FROM room_members WHERE room_id = r.id) AS member_count
        FROM rooms r
        JOIN room_members rm ON rm.room_id = r.id
        WHERE rm.user_id = ?
        ORDER BY rm.joined_at DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    let mut result = Vec::new();
    for row in rows {
        let room = Room {
            id: row.get("id"),
            owner_id: row.get("owner_id"),
            metadata: row.get("metadata"),
            metadata_version: row.get("metadata_version"),
            retention_days: row.get("retention_days"),
            max_file_size_bytes: row.get("max_file_size_bytes"),
            moderation_override: row.get("moderation_override"),
            created_at: row.get("created_at"),
        };
        let current_user_role: String = row.get("current_user_role");
        let member_count: i64 = row.get("member_count");

        result.push(RoomWithRole {
            room,
            current_user_role,
            member_count: member_count as u32,
            effective_max_file_size_bytes: 0,
            effective_message_retention_days: 0,
        });
    }

    Ok(result)
}

pub async fn get_room_for_user(
    pool: &SqlitePool,
    room_id: &str,
    user_id: &str,
) -> Result<Option<RoomWithRole>, RoomError> {
    let row_opt = sqlx::query(
        r#"
        SELECT r.id, r.owner_id, r.metadata, r.metadata_version, r.retention_days, r.max_file_size_bytes, r.moderation_override, r.created_at,
               rm.role AS current_user_role,
               (SELECT COUNT(*) FROM room_members WHERE room_id = r.id) AS member_count
        FROM rooms r
        JOIN room_members rm ON rm.room_id = r.id
        WHERE r.id = ? AND rm.user_id = ?
        "#,
    )
    .bind(room_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;

    if let Some(row) = row_opt {
        let room = Room {
            id: row.get("id"),
            owner_id: row.get("owner_id"),
            metadata: row.get("metadata"),
            metadata_version: row.get("metadata_version"),
            retention_days: row.get("retention_days"),
            max_file_size_bytes: row.get("max_file_size_bytes"),
            moderation_override: row.get("moderation_override"),
            created_at: row.get("created_at"),
        };
        let current_user_role: String = row.get("current_user_role");
        let member_count: i64 = row.get("member_count");

        Ok(Some(RoomWithRole {
            room,
            current_user_role,
            member_count: member_count as u32,
            effective_max_file_size_bytes: 0,
            effective_message_retention_days: 0,
        }))
    } else {
        Ok(None)
    }
}

/// Tells room subscribers that the room itself is gone (deleted by the owner
/// or because the last member left), so clients can drop it locally.
async fn publish_room_deleted(publisher: &Publisher, room_id: &str) {
    let channel = format!("private-room-{}", room_id);
    let payload = serde_json::json!({ "room_id": room_id });
    if let Err(e) = publisher.publish(&channel, "room.deleted", payload).await {
        tracing::warn!(error = %e, room_id = %room_id, "room.deleted publish failed");
    }
}

async fn publish_room_sessions_deleted(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    publisher: &Publisher,
    occupancy: Option<&crate::sessions::OccupancyStore>,
    room_id: &str,
) {
    let sessions: Vec<(String, String)> =
        match sqlx::query_as("SELECT id, extension_id FROM room_sessions WHERE room_id = ?")
            .bind(room_id)
            .fetch_all(&mut **tx)
            .await
        {
            Ok(rows) => rows,
            Err(_) => return,
        };

    let channel = format!("private-room-{}", room_id);
    for (session_id, extension_id) in sessions {
        if let Some(occ) = occupancy {
            occ.teardown_session(publisher, room_id, &session_id).await;
        }
        let event_payload = serde_json::json!({
            "room_id": room_id,
            "session_id": session_id,
            "extension_id": extension_id,
        });
        if let Err(e) = publisher
            .publish(&channel, "session.deleted", event_payload)
            .await
        {
            tracing::warn!(error = %e, room_id = %room_id, session_id = %session_id, "session.deleted publish failed during room deletion");
        }
    }
}

pub async fn delete_room(
    pool: &SqlitePool,
    publisher: &Publisher,
    occupancy: &crate::sessions::OccupancyStore,
    room_id: &str,
    user_id: &str,
) -> Result<(), RoomError> {
    let mut tx = pool.begin().await?;

    // 1. Fetch room
    let room_exists: Option<(String,)> = sqlx::query_as("SELECT owner_id FROM rooms WHERE id = ?")
        .bind(room_id)
        .fetch_optional(&mut *tx)
        .await?;

    if room_exists.is_none() {
        return Err(RoomError::RoomNotFound);
    }

    // 2. Fetch membership
    let member_role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;

    let role = match member_role {
        Some((r,)) => r,
        None => return Err(RoomError::NotAMember),
    };

    // 3. Check ownership
    if role != "owner" {
        return Err(RoomError::Forbidden);
    }

    // Publish session.deleted for every session in room prior to deletion
    publish_room_sessions_deleted(&mut tx, publisher, Some(occupancy), room_id).await;

    // Cascade bot data owned by the room before the room row is removed.
    crate::bot::cascade::cascade_room(&mut tx, room_id).await?;

    // 4. Delete room (ON DELETE CASCADE handles relations)
    sqlx::query("DELETE FROM rooms WHERE id = ?")
        .bind(room_id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;
    publish_room_deleted(publisher, room_id).await;

    Ok(())
}

pub async fn list_pending_removes(
    pool: &SqlitePool,
    room_id: &str,
    requester_id: &str,
) -> Result<Vec<PendingRemove>, RoomError> {
    let is_member: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(pool)
            .await?;

    if is_member.is_none() {
        return Err(RoomError::NotAMember);
    }

    let rows = sqlx::query(
        r#"
        SELECT id, room_id, target_user_id, target_bot_id, target_client_id, queued_at, stale_at, remove_confirmed_at
        FROM pending_mls_removes
        WHERE room_id = ? AND consumed_at IS NULL AND cancelled_at IS NULL
        ORDER BY queued_at ASC, id ASC
        "#,
    )
    .bind(room_id)
    .fetch_all(pool)
    .await?;

    let mut removes = Vec::new();
    for row in rows {
        removes.push(PendingRemove {
            id: row.get("id"),
            room_id: row.get("room_id"),
            target_user_id: row.get("target_user_id"),
            target_bot_id: row.get("target_bot_id"),
            target_client_id: row.get("target_client_id"),
            queued_at: row.get("queued_at"),
            stale_at: row.get("stale_at"),
            remove_confirmed_at: row.get("remove_confirmed_at"),
        });
    }

    Ok(removes)
}

pub async fn consume_pending_remove(
    pool: &SqlitePool,
    publisher: &Publisher,
    room_id: &str,
    remove_id: &str,
    requester_id: &str,
) -> Result<(), RoomError> {
    let mut tx = pool.begin().await?;

    let is_member: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(&mut *tx)
            .await?;

    if is_member.is_none() {
        return Err(RoomError::NotAMember);
    }

    #[derive(sqlx::FromRow)]
    struct RemoveDetails {
        consumed_at: Option<DateTime<Utc>>,
        target_user_id: Option<String>,
        target_bot_id: Option<String>,
        target_client_id: Option<String>,
    }

    let row: Option<RemoveDetails> =
        sqlx::query_as("SELECT consumed_at, target_user_id, target_bot_id, target_client_id FROM pending_mls_removes WHERE id = ? AND room_id = ?")
            .bind(remove_id)
            .bind(room_id)
            .fetch_optional(&mut *tx)
            .await?;

    let (consumed_at_opt, target_user_id, target_bot_id, target_client_id) = match row {
        Some(r) => (r.consumed_at, r.target_user_id, r.target_bot_id, r.target_client_id),
        None => return Err(RoomError::RemoveNotFound),
    };

    if consumed_at_opt.is_some() {
        return Err(RoomError::RemoveNotFound);
    }

    let now = Utc::now();

    sqlx::query(
        "UPDATE pending_mls_removes SET consumed_at = ?, remove_confirmed_at = ? WHERE id = ? AND room_id = ?",
    )
    .bind(now)
    .bind(now)
    .bind(remove_id)
    .bind(room_id)
    .execute(&mut *tx)
    .await?;

    if let Some(ref tb_id) = target_bot_id {
        crate::bot::mls::mark_removed_in_tx(&mut tx, room_id, tb_id).await?;
    }

    let mut seq_targets: Vec<(String, i64)> = Vec::new();

    if let Some(ref tu_id) = target_user_id {
        let target_seq = crate::sync::allocate_user_seq(&mut tx, tu_id)
            .await
            .map_err(|e| RoomError::Database(sqlx::Error::Protocol(e.to_string())))?;
        seq_targets.push((tu_id.clone(), target_seq));
    }

    if target_user_id.as_deref() != Some(requester_id) {
        let req_seq = crate::sync::allocate_user_seq(&mut tx, requester_id)
            .await
            .map_err(|e| RoomError::Database(sqlx::Error::Protocol(e.to_string())))?;
        seq_targets.push((requester_id.to_string(), req_seq));
    }

    tx.commit().await?;

    let room_payload = serde_json::json!({
        "room_id": room_id,
        "target_user_id": target_user_id,
        "target_bot_id": target_bot_id,
        "target_client_id": target_client_id,
        "confirmed_at": now.to_rfc3339(),
    });
    let room_channel = format!("private-room-{}", room_id);
    if let Err(e) = publisher
        .publish(&room_channel, "mls.remove_confirmed", room_payload)
        .await
    {
        tracing::warn!(error = %e, room_id = %room_id, "mls.remove_confirmed room publish failed");
    }

    for (uid, user_seq) in seq_targets {
        let user_payload = serde_json::json!({
            "room_id": room_id,
            "target_user_id": target_user_id,
            "target_bot_id": target_bot_id,
            "target_client_id": target_client_id,
            "confirmed_at": now.to_rfc3339(),
            "user_seq": user_seq,
        });
        let envelope =
            crate::sync::UserEventEnvelope::new("mls.remove_confirmed", user_seq, user_payload);
        if let Err(e) = crate::sync::publish_user_event(publisher, &uid, &envelope).await {
            tracing::warn!(error = %e, user_id = %uid, "mls.remove_confirmed user publish failed");
        }
    }

    Ok(())
}

pub async fn leave_room(
    pool: &SqlitePool,
    publisher: &Publisher,
    occupancy: &crate::sessions::OccupancyStore,
    room_id: &str,
    user_id: &str,
) -> Result<LeaveOutcome, RoomError> {
    let mut tx = pool.begin().await?;

    // 1. Fetch requester membership
    let member_role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;

    if member_role.is_none() {
        return Err(RoomError::NotAMember);
    }

    // 2. Fetch room
    let room_opt: Option<(String,)> = sqlx::query_as("SELECT owner_id FROM rooms WHERE id = ?")
        .bind(room_id)
        .fetch_optional(&mut *tx)
        .await?;

    let owner_id = match room_opt {
        Some((o,)) => o,
        None => return Err(RoomError::RoomNotFound),
    };

    // 3. Count other members
    let other_count: (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM room_members WHERE room_id = ? AND user_id != ?")
            .bind(room_id)
            .bind(user_id)
            .fetch_one(&mut *tx)
            .await?;

    if other_count.0 == 0 {
        publish_room_sessions_deleted(&mut tx, publisher, Some(occupancy), room_id).await;
        crate::bot::cascade::cascade_room(&mut tx, room_id).await?;
        // Delete room
        sqlx::query("DELETE FROM rooms WHERE id = ?")
            .bind(room_id)
            .execute(&mut *tx)
            .await?;

        tx.commit().await?;
        publish_room_deleted(publisher, room_id).await;
        return Ok(LeaveOutcome::RoomDeleted);
    }

    if user_id != owner_id {
        // Regular member leave
        sqlx::query("DELETE FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
        cleanup_member_mls_artifacts(&mut tx, room_id, user_id).await?;
        crate::bot::cascade::cascade_user_room(&mut tx, user_id, room_id).await?;

        tx.commit().await?;
        return Ok(LeaveOutcome::Left);
    }

    // Owner leave with other members -> find successor
    let successor: Option<(String,)> = sqlx::query_as(
        r#"
        SELECT user_id FROM room_members
        WHERE room_id = ? AND user_id != ?
        ORDER BY CASE role
            WHEN 'moderator' THEN 0
            WHEN 'member' THEN 1
            ELSE 2
        END, joined_at ASC
        LIMIT 1
        "#,
    )
    .bind(room_id)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;

    let new_owner_id = match successor {
        Some((id,)) => id,
        None => {
            publish_room_sessions_deleted(&mut tx, publisher, Some(occupancy), room_id).await;
            crate::bot::cascade::cascade_room(&mut tx, room_id).await?;
            // Fallback: delete room if no successor found
            sqlx::query("DELETE FROM rooms WHERE id = ?")
                .bind(room_id)
                .execute(&mut *tx)
                .await?;

            tx.commit().await?;
            publish_room_deleted(publisher, room_id).await;
            return Ok(LeaveOutcome::RoomDeleted);
        }
    };

    // Promote successor to owner
    sqlx::query("UPDATE room_members SET role = 'owner' WHERE room_id = ? AND user_id = ?")
        .bind(room_id)
        .bind(&new_owner_id)
        .execute(&mut *tx)
        .await?;

    // Update room owner_id
    sqlx::query("UPDATE rooms SET owner_id = ? WHERE id = ?")
        .bind(&new_owner_id)
        .bind(room_id)
        .execute(&mut *tx)
        .await?;

    // Delete requester's membership
    sqlx::query("DELETE FROM room_members WHERE room_id = ? AND user_id = ?")
        .bind(room_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    cleanup_member_mls_artifacts(&mut tx, room_id, user_id).await?;
    crate::bot::cascade::cascade_user_room(&mut tx, user_id, room_id).await?;

    tx.commit().await?;

    Ok(LeaveOutcome::TransferredOwnership { new_owner_id })
}

/// Pagination is best-effort under concurrent membership changes.
pub async fn list_members(
    pool: &SqlitePool,
    query: ListMembersQuery,
) -> Result<ListMembersResult, RoomError> {
    // 1. Verify requester is a member
    let is_member: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(&query.room_id)
            .bind(&query.requester_id)
            .fetch_optional(pool)
            .await?;

    if is_member.is_none() {
        return Err(RoomError::NotAMember);
    }

    let fetch_limit = query.limit + 1;
    let mut members = Vec::new();
    let cursor_segment = query.cursor.as_ref().and_then(|c| c.segment.as_deref());
    let last_id = query.cursor.as_ref().and_then(|c| c.last_user_id.clone());
    let mut next_cursor: Option<String> = None;

    // 2. Users segment (unless the cursor has already advanced to bots).
    if cursor_segment != Some("bots") {
        let user_rows = if let Some(ref l_uid) = last_id {
            sqlx::query(
                r#"
                SELECT rm.user_id, rm.role, rm.joined_at
                FROM room_members rm
                WHERE rm.room_id = ? AND rm.user_id > ?
                ORDER BY rm.user_id ASC
                LIMIT ?
                "#,
            )
            .bind(&query.room_id)
            .bind(l_uid)
            .bind(fetch_limit as i64)
            .fetch_all(pool)
            .await?
        } else {
            sqlx::query(
                r#"
                SELECT rm.user_id, rm.role, rm.joined_at
                FROM room_members rm
                WHERE rm.room_id = ?
                ORDER BY rm.user_id ASC
                LIMIT ?
                "#,
            )
            .bind(&query.room_id)
            .bind(fetch_limit as i64)
            .fetch_all(pool)
            .await?
        };

        let user_overflow = user_rows.len() > query.limit;
        for row in user_rows.into_iter().take(query.limit) {
            members.push(RoomMemberItem::User {
                user_id: row.get("user_id"),
                role: row.get("role"),
                joined_at: row.get("joined_at"),
            });
        }
        if user_overflow {
            if let Some(last) = members.last() {
                let last_user_id = match last {
                    RoomMemberItem::User { user_id, .. } => user_id.clone(),
                    RoomMemberItem::Bot { bot_id, .. } => bot_id.clone(),
                };
                next_cursor = Some(
                    MemberCursor {
                        room_id: query.room_id.clone(),
                        last_user_id: Some(last_user_id),
                        segment: Some("users".to_string()),
                    }
                    .encode(),
                );
            }
            return Ok(ListMembersResult {
                members,
                next_cursor,
            });
        }
    }

    // 3. Member-tier bot entries follow users. Bots with read_content in
    // their grant closure occupy the member list; observer/write-only bots do
    // not appear as members.
    let remaining = query.limit.saturating_sub(members.len());
    let bot_cursor = if cursor_segment == Some("bots") {
        last_id.clone()
    } else {
        None
    };
    let room_has_member_bots: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS(
            SELECT 1 FROM room_bot_grants g
            WHERE g.room_id = ? AND g.status = 'active'
              AND EXISTS (
                  SELECT 1 FROM room_bot_scopes s
                  WHERE s.grant_id = g.id AND s.scope IN (
                      'read_content', 'read_history', 'post_reaction',
                      'edit_message', 'delete_message', 'manage_sessions'
                  )
              )
        )
        "#,
    )
    .bind(&query.room_id)
    .fetch_one(pool)
    .await?;

    if remaining > 0 && room_has_member_bots {
        let bot_rows = if let Some(ref l_bot) = bot_cursor {
            sqlx::query(
                r#"
                SELECT g.bot_id, b.display_name, b.handle, g.granted_at, g.created_at
                FROM room_bot_grants g
                JOIN bot_identities b ON b.id = g.bot_id
                WHERE g.room_id = ? AND g.status = 'active'
                  AND g.bot_id > ?
                  AND EXISTS (
                      SELECT 1 FROM room_bot_scopes s
                      WHERE s.grant_id = g.id AND s.scope IN (
                          'read_content', 'read_history', 'post_reaction',
                          'edit_message', 'delete_message', 'manage_sessions'
                      )
                  )
                ORDER BY g.bot_id ASC
                LIMIT ?
                "#,
            )
            .bind(&query.room_id)
            .bind(l_bot)
            .bind((remaining + 1) as i64)
            .fetch_all(pool)
            .await?
        } else {
            sqlx::query(
                r#"
                SELECT g.bot_id, b.display_name, b.handle, g.granted_at, g.created_at
                FROM room_bot_grants g
                JOIN bot_identities b ON b.id = g.bot_id
                WHERE g.room_id = ? AND g.status = 'active'
                  AND EXISTS (
                      SELECT 1 FROM room_bot_scopes s
                      WHERE s.grant_id = g.id AND s.scope IN (
                          'read_content', 'read_history', 'post_reaction',
                          'edit_message', 'delete_message', 'manage_sessions'
                      )
                  )
                ORDER BY g.bot_id ASC
                LIMIT ?
                "#,
            )
            .bind(&query.room_id)
            .bind((remaining + 1) as i64)
            .fetch_all(pool)
            .await?
        };

        let bot_overflow = bot_rows.len() > remaining;
        for row in bot_rows.into_iter().take(remaining) {
            let granted_at: Option<DateTime<Utc>> = row.try_get("granted_at").ok().flatten();
            let created_at: DateTime<Utc> = row.try_get("created_at")?;
            members.push(RoomMemberItem::Bot {
                bot_id: row.get("bot_id"),
                display_name: row.get("display_name"),
                handle: row.get("handle"),
                role: "bot".to_string(),
                joined_at: granted_at.unwrap_or(created_at),
            });
        }
        if bot_overflow {
            if let Some(RoomMemberItem::Bot { bot_id, .. }) = members.last() {
                next_cursor = Some(
                    MemberCursor {
                        room_id: query.room_id.clone(),
                        last_user_id: Some(bot_id.clone()),
                        segment: Some("bots".to_string()),
                    }
                    .encode(),
                );
            }
        }
    } else if remaining == 0 && room_has_member_bots {
        // Users filled the page exactly; point the next page at the users
        // cursor so it drains into the bots segment without skipping them.
        if let Some(RoomMemberItem::User { user_id, .. }) = members.last() {
            next_cursor = Some(
                MemberCursor {
                    room_id: query.room_id.clone(),
                    last_user_id: Some(user_id.clone()),
                    segment: Some("users".to_string()),
                }
                .encode(),
            );
        }
    }

    Ok(ListMembersResult {
        members,
        next_cursor,
    })
}

/// Queues a `pending_mls_removes` row for a target user in a room. Returns inserted row ID.
pub async fn queue_pending_mls_remove_batch(
    tx: &mut sqlx::SqliteConnection,
    room_id: &str,
    target: MlsTarget<'_>,
) -> Result<String, RoomError> {
    queue_pending_mls_remove_for_client(tx, room_id, target, None).await
}

/// Queues a pending MLS remove for one target client, or for all clients of
/// the target when `target_client_id` is `None`.
pub async fn queue_pending_mls_remove_for_client(
    tx: &mut sqlx::SqliteConnection,
    room_id: &str,
    target: MlsTarget<'_>,
    target_client_id: Option<&str>,
) -> Result<String, RoomError> {
    let remove_id = Ulid::new().to_string();
    match target {
        MlsTarget::User(uid) => {
            sqlx::query(
                r#"
                INSERT INTO pending_mls_removes (id, room_id, target_user_id, target_client_id)
                VALUES (?, ?, ?, ?)
                "#,
            )
            .bind(&remove_id)
            .bind(room_id)
            .bind(uid)
            .bind(target_client_id)
            .execute(&mut *tx)
            .await?;
        }
        MlsTarget::Bot(bot_id) => {
            sqlx::query(
                r#"
                INSERT INTO pending_mls_removes (id, room_id, target_bot_id, target_client_id)
                VALUES (?, ?, ?, ?)
                "#,
            )
            .bind(&remove_id)
            .bind(room_id)
            .bind(bot_id)
            .bind(target_client_id)
            .execute(&mut *tx)
            .await?;
        }
    }

    Ok(remove_id)
}

/// Queues `pending_mls_adds` rows across a batch of client device key packages for a target user.
/// Inserts one `pending_mls_adds` row per `(client_id, key_package_id)` pair. Returns inserted row IDs and client IDs.
pub async fn queue_pending_mls_add_batch(
    tx: &mut sqlx::SqliteConnection,
    room_id: &str,
    target: MlsTarget<'_>,
    key_package_selections: &[(String, String)],
) -> Result<Vec<QueuedAdd>, RoomError> {
    let mut queued_adds = Vec::new();

    for (client_id, key_package_id) in key_package_selections {
        let add_id = Ulid::new().to_string();
        match target {
            MlsTarget::User(target_user_id) => {
                sqlx::query(
                    r#"
                    INSERT INTO pending_mls_adds (id, room_id, target_user_id, target_client_id, key_package_id)
                    VALUES (?, ?, ?, ?, ?)
                    "#,
                )
                .bind(&add_id)
                .bind(room_id)
                .bind(target_user_id)
                .bind(client_id)
                .bind(key_package_id)
                .execute(&mut *tx)
                .await?;
            }
            MlsTarget::Bot(target_bot_id) => {
                sqlx::query(
                    r#"
                    INSERT INTO pending_mls_adds (id, room_id, target_bot_id, target_client_id, key_package_id)
                    VALUES (?, ?, ?, ?, ?)
                    "#,
                )
                .bind(&add_id)
                .bind(room_id)
                .bind(target_bot_id)
                .bind(client_id)
                .bind(key_package_id)
                .execute(&mut *tx)
                .await?;
            }
        }

        queued_adds.push(QueuedAdd {
            add_id,
            target_client_id: client_id.clone(),
            key_package_id: key_package_id.clone(),
        });
    }

    Ok(queued_adds)
}

pub async fn list_pending_adds(
    pool: &SqlitePool,
    room_id: &str,
    requester_id: &str,
) -> Result<Vec<PendingAddView>, RoomError> {
    let is_member: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(pool)
            .await?;

    if is_member.is_none() {
        return Err(RoomError::NotAMember);
    }

    let rows = sqlx::query(
        r#"
        SELECT p.id, p.target_user_id, p.target_bot_id, p.target_client_id,
               p.key_package_id, p.queued_at, p.repair, kp.cipher_suite, kp.key_package
        FROM pending_mls_adds p
        JOIN key_packages kp ON kp.id = p.key_package_id
        WHERE p.room_id = ? AND p.consumed_at IS NULL
        ORDER BY p.queued_at ASC, p.id ASC
        "#,
    )
    .bind(room_id)
    .fetch_all(pool)
    .await?;

    let mut pending_adds = Vec::new();
    for row in rows {
        let key_package: Vec<u8> = row.get("key_package");
        pending_adds.push(PendingAddView {
            id: row.get("id"),
            target_user_id: row.get("target_user_id"),
            target_bot_id: row.get("target_bot_id"),
            target_client_id: row.get("target_client_id"),
            key_package_id: row.get("key_package_id"),
            cipher_suite: row.get("cipher_suite"),
            key_package_data: BASE64_STANDARD.encode(&key_package),
            queued_at: row.get("queued_at"),
            repair: row.get::<i64, _>("repair") != 0,
        });
    }

    Ok(pending_adds)
}

pub async fn consume_pending_add(
    pool: &SqlitePool,
    room_id: &str,
    add_id: &str,
    requester_id: &str,
) -> Result<DateTime<Utc>, RoomError> {
    let mut tx = pool.begin().await?;

    let is_member: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(&mut *tx)
            .await?;

    if is_member.is_none() {
        return Err(RoomError::NotAMember);
    }

    let row_opt: Option<(Option<DateTime<Utc>>,)> =
        sqlx::query_as("SELECT consumed_at FROM pending_mls_adds WHERE id = ? AND room_id = ?")
            .bind(add_id)
            .bind(room_id)
            .fetch_optional(&mut *tx)
            .await?;

    let consumed_at_opt = match row_opt {
        Some((c,)) => c,
        None => return Err(RoomError::PendingAddNotFound),
    };

    if consumed_at_opt.is_some() {
        return Err(RoomError::AlreadyConsumed);
    }

    let now = Utc::now();

    sqlx::query("UPDATE pending_mls_adds SET consumed_at = ? WHERE id = ? AND room_id = ?")
        .bind(now)
        .bind(add_id)
        .bind(room_id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    Ok(now)
}

async fn fetch_room_member(
    tx: &mut sqlx::SqliteConnection,
    room_id: &str,
    target_user_id: &str,
) -> Result<RoomMember, RoomError> {
    let row = sqlx::query(
        r#"
        SELECT rm.user_id, u.username_token, u.encrypted_display, rm.role, rm.joined_at
        FROM room_members rm
        JOIN users u ON u.id = rm.user_id
        WHERE rm.room_id = ? AND rm.user_id = ?
        "#,
    )
    .bind(room_id)
    .bind(target_user_id)
    .fetch_one(&mut *tx)
    .await?;

    Ok(RoomMember {
        user_id: row.get("user_id"),
        username_token: row.get("username_token"),
        encrypted_display: row.get("encrypted_display"),
        role: row.get("role"),
        joined_at: row.get("joined_at"),
    })
}

async fn resolve_welcome_client_id(
    tx: &mut sqlx::SqliteConnection,
    target_user_id: &str,
    requested_client_id: Option<&str>,
) -> Result<String, RoomError> {
    if let Some(client_id) = requested_client_id {
        let exists: Option<(i32,)> = sqlx::query_as(
            "SELECT 1 FROM devices WHERE user_id = ? AND client_id = ?",
        )
        .bind(target_user_id)
        .bind(client_id)
        .fetch_optional(&mut *tx)
        .await?;
        if exists.is_none() {
            return Err(RoomError::TargetHasNoDevice);
        }
        return Ok(client_id.to_string());
    }

    let client_row: Option<(String,)> = sqlx::query_as(
        "SELECT client_id FROM devices WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
    )
    .bind(target_user_id)
    .fetch_optional(&mut *tx)
    .await?;

    match client_row {
        Some((c,)) => Ok(c),
        None => Err(RoomError::TargetHasNoDevice),
    }
}

async fn store_welcome_replace(
    tx: &mut sqlx::SqliteConnection,
    room_id: &str,
    target_user_id: &str,
    client_id: &str,
    blob: &[u8],
) -> Result<String, RoomError> {
    // One active welcome per recipient device: retries replace the previous
    // unconsumed welcome instead of accumulating duplicates.
    sqlx::query(
        r#"
        DELETE FROM welcomes
        WHERE room_id = ? AND recipient_user_id = ? AND recipient_client_id = ? AND consumed = 0
        "#,
    )
    .bind(room_id)
    .bind(target_user_id)
    .bind(client_id)
    .execute(&mut *tx)
    .await?;

    crate::welcomes::create_welcome(&mut *tx, room_id, target_user_id, client_id, blob)
        .await
        .map_err(|e| match e {
            crate::welcomes::WelcomeError::Database(err) => RoomError::Database(err),
            _ => RoomError::Database(sqlx::Error::RowNotFound),
        })
}

async fn select_client_key_package(
    tx: &mut sqlx::SqliteConnection,
    user_id: &str,
    client_id: &str,
) -> Result<Option<(String, i64)>, RoomError> {
    let normal_pkg: Option<(String, i64)> = sqlx::query_as(
        r#"
        SELECT id, is_last_resort
        FROM key_packages
        WHERE user_id = ? AND client_id = ? AND consumed = 0 AND is_last_resort = 0
        ORDER BY created_at ASC, id ASC
        LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(client_id)
    .fetch_optional(&mut *tx)
    .await?;

    let fallback_pkg: Option<(String, i64)> = if normal_pkg.is_none() {
        sqlx::query_as(
            r#"
            SELECT id, is_last_resort
            FROM key_packages
            WHERE user_id = ? AND client_id = ? AND consumed = 0 AND is_last_resort = 1
            ORDER BY created_at ASC, id ASC
            LIMIT 1
            "#,
        )
        .bind(user_id)
        .bind(client_id)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        None
    };

    let pkg = normal_pkg.or(fallback_pkg);
    if let Some((ref kp_id, is_last_resort_i64)) = pkg {
        if is_last_resort_i64 == 0 {
            sqlx::query(
                "UPDATE key_packages SET consumed = 1, consumed_at = CURRENT_TIMESTAMP WHERE id = ?",
            )
            .bind(kp_id)
            .execute(&mut *tx)
            .await?;
        }
    }
    Ok(pkg)
}

pub(crate) async fn fetch_pending_add_view(
    tx: &mut sqlx::SqliteConnection,
    add_id: &str,
) -> Result<PendingAddView, RoomError> {
    let row = sqlx::query(
        r#"
        SELECT p.id, p.target_user_id, p.target_bot_id, p.target_client_id,
               p.key_package_id, p.queued_at, p.repair, kp.cipher_suite, kp.key_package
        FROM pending_mls_adds p
        JOIN key_packages kp ON kp.id = p.key_package_id
        WHERE p.id = ?
        "#,
    )
    .bind(add_id)
    .fetch_one(&mut *tx)
    .await?;
    let key_package: Vec<u8> = row.get("key_package");
    Ok(PendingAddView {
        id: row.get("id"),
        target_user_id: row.get("target_user_id"),
        target_bot_id: row.get("target_bot_id"),
        target_client_id: row.get("target_client_id"),
        key_package_id: row.get("key_package_id"),
        cipher_suite: row.get("cipher_suite"),
        key_package_data: BASE64_STANDARD.encode(&key_package),
        queued_at: row.get("queued_at"),
        repair: row.get::<i64, _>("repair") != 0,
    })
}

/// Selects one unconsumed key package per target device (oldest prefer normal,
/// falling back to last-resort) and queues `pending_mls_adds` rows for them,
/// skipping devices in `excluded_client_ids`.
pub async fn queue_pending_user_adds_excluding(
    tx: &mut sqlx::SqliteConnection,
    room_id: &str,
    target_user_id: &str,
    excluded_client_ids: &[&str],
) -> Result<Vec<QueuedAdd>, RoomError> {
    let devices: Vec<(String,)> =
        sqlx::query_as("SELECT client_id FROM devices WHERE user_id = ? ORDER BY created_at ASC")
            .bind(target_user_id)
            .fetch_all(&mut *tx)
            .await?;

    // A device that already has an active pending add in this room must not
    // claim another KeyPackage or accumulate a duplicate row.
    let existing_clients: Vec<(String,)> = sqlx::query_as(
        r#"
        SELECT DISTINCT target_client_id
        FROM pending_mls_adds
        WHERE room_id = ? AND target_user_id = ? AND consumed_at IS NULL
        "#,
    )
    .bind(room_id)
    .bind(target_user_id)
    .fetch_all(&mut *tx)
    .await?;

    let mut selections = Vec::new();
    for (client_id,) in devices {
        if excluded_client_ids
            .iter()
            .any(|excluded| *excluded == client_id)
            || existing_clients
                .iter()
                .any(|(existing,)| existing == &client_id)
        {
            continue;
        }
        if let Some((kp_id, _)) = select_client_key_package(tx, target_user_id, &client_id).await? {
            selections.push((client_id, kp_id));
        } else {
            tracing::warn!(
                user_id = %target_user_id,
                client_id = %client_id,
                "Failed to select key package for target device"
            );
        }
    }

    queue_pending_mls_add_batch(tx, room_id, MlsTarget::User(target_user_id), &selections).await
}

/// Selects one unconsumed key package per target device (oldest prefer normal,
/// falling back to last-resort) and queues `pending_mls_adds` rows for them.
pub async fn queue_pending_user_adds(
    tx: &mut sqlx::SqliteConnection,
    room_id: &str,
    target_user_id: &str,
) -> Result<Vec<QueuedAdd>, RoomError> {
    queue_pending_user_adds_excluding(tx, room_id, target_user_id, &[]).await
}

/// Queues a pending add for one exact caller device so an existing group
/// member can commit it and deliver a Welcome. Reuses any active pending add
/// for the same room/user/client instead of consuming another KeyPackage.
pub async fn self_repair_client(
    pool: &SqlitePool,
    room_id: &str,
    user_id: &str,
    client_id: &str,
) -> Result<SelfRepairOutcome, RoomError> {
    let client_id = client_id.trim();
    if client_id.is_empty() {
        return Err(RoomError::InvalidClientId);
    }

    let mut tx = pool.begin().await?;

    let is_member: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
    if is_member.is_none() {
        return Err(RoomError::NotAMember);
    }

    let device_exists: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM devices WHERE user_id = ? AND client_id = ?")
            .bind(user_id)
            .bind(client_id)
            .fetch_optional(&mut *tx)
            .await?;
    if device_exists.is_none() {
        return Err(RoomError::InvalidClientId);
    }

    let active_welcome: Option<(i32,)> = sqlx::query_as(
        "SELECT 1 FROM welcomes WHERE room_id = ? AND recipient_user_id = ? AND recipient_client_id = ? AND consumed = 0 LIMIT 1",
    )
    .bind(room_id)
    .bind(user_id)
    .bind(client_id)
    .fetch_optional(&mut *tx)
    .await?;
    let repair = active_welcome.is_none();

    let existing: Option<(String,)> = sqlx::query_as(
        r#"
        SELECT id
        FROM pending_mls_adds
        WHERE room_id = ? AND target_user_id = ? AND target_client_id = ? AND consumed_at IS NULL
        ORDER BY queued_at ASC, id ASC
        LIMIT 1
        "#,
    )
    .bind(room_id)
    .bind(user_id)
    .bind(client_id)
    .fetch_optional(&mut *tx)
    .await?;

    if let Some((add_id,)) = existing {
        sqlx::query("UPDATE pending_mls_adds SET repair = ? WHERE id = ?")
            .bind(if repair { 1 } else { 0 })
            .bind(&add_id)
            .execute(&mut *tx)
            .await?;
        let pending_add = fetch_pending_add_view(&mut tx, &add_id).await?;
        tx.commit().await?;
        return Ok(SelfRepairOutcome {
            pending_add,
            created: false,
        });
    }

    let Some((kp_id, _)) = select_client_key_package(&mut tx, user_id, client_id).await? else {
        return Err(RoomError::TargetHasNoKeyPackage);
    };
    let queued = queue_pending_mls_add_batch(
        &mut tx,
        room_id,
        MlsTarget::User(user_id),
        &[(client_id.to_string(), kp_id)],
    )
    .await?;
    let add_id = queued
        .first()
        .map(|add| add.add_id.clone())
        .ok_or(RoomError::PendingAddNotFound)?;
    if repair {
        sqlx::query("UPDATE pending_mls_adds SET repair = 1 WHERE id = ?")
            .bind(&add_id)
            .execute(&mut *tx)
            .await?;
    }
    let pending_add = fetch_pending_add_view(&mut tx, &add_id).await?;
    tx.commit().await?;

    Ok(SelfRepairOutcome {
        pending_add,
        created: true,
    })
}

/// Owner-only roster of MLS client devices for every user member in a room.
pub async fn list_mls_clients(
    pool: &SqlitePool,
    room_id: &str,
    requester_id: &str,
) -> Result<Vec<RoomMlsClient>, RoomError> {
    let role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(pool)
            .await?;

    match role {
        None => return Err(RoomError::NotAMember),
        Some((role,)) if role != "owner" => return Err(RoomError::Forbidden),
        Some(_) => {}
    }

    let rows = sqlx::query(
        r#"
        SELECT rm.user_id, d.client_id
        FROM room_members rm
        JOIN devices d ON d.user_id = rm.user_id
        WHERE rm.room_id = ?
        ORDER BY rm.user_id ASC, d.created_at ASC, d.client_id ASC
        "#,
    )
    .bind(room_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| RoomMlsClient {
            user_id: row.get("user_id"),
            client_id: row.get("client_id"),
        })
        .collect())
}

pub async fn add_member(
    pool: &SqlitePool,
    room_id: &str,
    requester_id: &str,
    target_user_id: &str,
    welcome_data: Option<Vec<u8>>,
    welcome_client_id: Option<&str>,
    pending_add_id: Option<&str>,
    limits: &InstanceLimits,
    server_max: &ServerHardMax,
) -> Result<AddMemberOutcome, RoomError> {
    let mut tx = pool.begin().await?;

    // 1. Verify requester is member
    let requester_role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(&mut *tx)
            .await?;

    let role = match requester_role {
        Some((r,)) => r,
        None => return Err(RoomError::NotAMember),
    };

    // 2. Fetch room
    let room_opt: Option<(String,)> = sqlx::query_as("SELECT owner_id FROM rooms WHERE id = ?")
        .bind(room_id)
        .fetch_optional(&mut *tx)
        .await?;

    let owner_id = match room_opt {
        Some((o,)) => o,
        None => return Err(RoomError::RoomNotFound),
    };
    let is_owner = role == "owner" || requester_id == owner_id;

    // 3. Resolve an optional pending add for an existing room member.
    let pending_add_client_id: Option<String> = if let Some(add_id) = pending_add_id {
        if add_id.trim().is_empty() {
            return Err(RoomError::PendingAddNotFound);
        }
        let row: Option<(Option<String>, String, Option<DateTime<Utc>>)> = sqlx::query_as(
            "SELECT target_user_id, target_client_id, consumed_at FROM pending_mls_adds WHERE id = ? AND room_id = ?",
        )
        .bind(add_id)
        .bind(room_id)
        .fetch_optional(&mut *tx)
        .await?;
        match row {
            None => return Err(RoomError::PendingAddNotFound),
            Some((_, _, Some(_))) => return Err(RoomError::AlreadyConsumed),
            Some((target, client_id, None)) => {
                if target.as_deref() != Some(target_user_id) {
                    return Err(RoomError::PendingAddNotFound);
                }
                Some(client_id)
            }
        }
    } else {
        None
    };

    if let (Some(pending_client), Some(requested_client)) =
        (pending_add_client_id.as_deref(), welcome_client_id)
    {
        if pending_client != requested_client {
            return Err(RoomError::PendingAddNotFound);
        }
    }

    // Any room member may complete a queued add; only the owner may add new
    // members or run a repair welcome without a pending add.
    if !is_owner && pending_add_client_id.is_none() {
        return Err(RoomError::Forbidden);
    }

    // 4. Verify target user exists and deleted_at IS NULL
    let target_user: Option<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT id, username_token, encrypted_display FROM users WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(target_user_id)
    .fetch_optional(&mut *tx)
    .await?;

    if target_user.is_none() {
        return Err(RoomError::UserNotFound);
    }

    // 5. Check whether target is already a member
    let already: Option<(String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT role, joined_at FROM room_members WHERE room_id = ? AND user_id = ?",
    )
    .bind(room_id)
    .bind(target_user_id)
    .fetch_optional(&mut *tx)
    .await?;

    if already.is_some() {
        let Some(blob) = welcome_data else {
            if pending_add_client_id.is_some() {
                return Err(RoomError::AlreadyMember);
            }
            // Owner repair queues pending adds for all of the existing
            // member's devices without inserting a second membership row.
            let added_client_ids = queue_pending_user_adds(&mut tx, room_id, target_user_id)
                .await?
                .into_iter()
                .map(|q| q.target_client_id)
                .collect();
            let member = fetch_room_member(&mut tx, room_id, target_user_id).await?;
            tx.commit().await?;
            return Ok(AddMemberOutcome {
                member,
                added_client_ids,
                member_added: false,
                welcome_created: false,
                welcome_id: None,
            });
        };
        if pending_add_client_id.is_none() && !is_owner {
            return Err(RoomError::Forbidden);
        }
        let requested = pending_add_client_id.as_deref().or(welcome_client_id);
        let client_id = resolve_welcome_client_id(&mut tx, target_user_id, requested).await?;
        let welcome_id = store_welcome_replace(
            &mut tx,
            room_id,
            target_user_id,
            &client_id,
            &blob,
        )
        .await?;
        let member = fetch_room_member(&mut tx, room_id, target_user_id).await?;
        tx.commit().await?;
        return Ok(AddMemberOutcome {
            member,
            added_client_ids: Vec::new(),
            member_added: false,
            welcome_created: true,
            welcome_id: Some(welcome_id),
        });
    }

    if pending_add_client_id.is_some() {
        return Err(RoomError::TargetNotAMember);
    }

    // 6. Count current members
    let current_count: (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM room_members WHERE room_id = ?")
            .bind(room_id)
            .fetch_one(&mut *tx)
            .await?;

    let effective_max_size = limits.room_size.min(server_max.room_size);
    if current_count.0 >= effective_max_size {
        return Err(RoomError::RoomFull);
    }

    // 7. Handle welcome if provided (direct MLS add): one welcome for the
    // claimed client, and no pending-add rows because the add is complete.
    let welcome_id = if let Some(blob) = welcome_data {
        let client_id = resolve_welcome_client_id(&mut tx, target_user_id, welcome_client_id).await?;
        Some(store_welcome_replace(&mut tx, room_id, target_user_id, &client_id, &blob).await?)
    } else {
        None
    };

    // 8. Insert into room_members
    sqlx::query(
        r#"
        INSERT INTO room_members (room_id, user_id, role, joined_via)
        VALUES (?, ?, 'member', 'add')
        "#,
    )
    .bind(room_id)
    .bind(target_user_id)
    .execute(&mut *tx)
    .await?;

    // 9. Queue pending MLS adds only when no direct welcome was supplied.
    let added_client_ids: Vec<String> = if welcome_id.is_none() {
        let queued: Vec<String> = queue_pending_user_adds(&mut tx, room_id, target_user_id)
            .await?
            .into_iter()
            .map(|q| q.target_client_id)
            .collect();
        if queued.is_empty() {
            return Err(RoomError::TargetHasNoKeyPackage);
        }
        queued
    } else {
        Vec::new()
    };

    // 10. Fetch the new member record
    let member = fetch_room_member(&mut tx, room_id, target_user_id).await?;
    let welcome_created = welcome_id.is_some();

    tx.commit().await?;

    Ok(AddMemberOutcome {
        member,
        added_client_ids,
        member_added: true,
        welcome_created,
        welcome_id,
    })
}

async fn cleanup_member_mls_artifacts(
    tx: &mut sqlx::SqliteConnection,
    room_id: &str,
    user_id: &str,
) -> Result<(), RoomError> {
    sqlx::query(
        "DELETE FROM pending_mls_adds WHERE room_id = ? AND target_user_id = ? AND consumed_at IS NULL",
    )
    .bind(room_id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM welcomes WHERE room_id = ? AND recipient_user_id = ? AND consumed = 0",
    )
    .bind(room_id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

pub async fn kick_member(
    pool: &SqlitePool,
    room_id: &str,
    requester_id: &str,
    target_user_id: &str,
    moderation_mode: &str,
) -> Result<(), RoomError> {
    let mut tx = pool.begin().await?;

    // 1. Fetch requester's membership
    let requester_role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(&mut *tx)
            .await?;

    let req_role = match requester_role {
        Some((r,)) => r,
        None => return Err(RoomError::NotAMember),
    };

    // 2. Fetch target's membership
    let target_role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(target_user_id)
            .fetch_optional(&mut *tx)
            .await?;

    let targ_role = match target_role {
        Some((r,)) => r,
        None => return Err(RoomError::TargetNotAMember),
    };

    // 3. Authorization check
    if !(req_role == "owner" || (req_role == "moderator" && moderation_mode == "discord")) {
        return Err(RoomError::Forbidden);
    }

    // 4. Target checks
    if target_user_id == requester_id {
        return Err(RoomError::CannotKickSelf);
    }
    if targ_role == "owner" {
        return Err(RoomError::CannotKickOwner);
    }

    // 5. Delete target's room_members row and pending MLS add/welcome artifacts
    sqlx::query("DELETE FROM room_members WHERE room_id = ? AND user_id = ?")
        .bind(room_id)
        .bind(target_user_id)
        .execute(&mut *tx)
        .await?;
    cleanup_member_mls_artifacts(&mut tx, room_id, target_user_id).await?;
    crate::bot::cascade::cascade_user_room(&mut tx, target_user_id, room_id).await?;

    // 6. Queue MLS Remove for target user
    queue_pending_mls_remove_batch(&mut tx, room_id, MlsTarget::User(target_user_id)).await?;

    tx.commit().await?;

    Ok(())
}

pub async fn promote_member(
    pool: &SqlitePool,
    room_id: &str,
    requester_id: &str,
    target_user_id: &str,
    moderation_mode: &str,
) -> Result<(), RoomError> {
    if moderation_mode != "discord" {
        return Err(RoomError::ModerationDisabled);
    }

    let mut tx = pool.begin().await?;

    // 1. Fetch requester's membership
    let requester_role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(&mut *tx)
            .await?;

    let req_role = match requester_role {
        Some((r,)) => r,
        None => return Err(RoomError::NotAMember),
    };

    if req_role != "owner" {
        return Err(RoomError::Forbidden);
    }

    // 2. Fetch target's membership
    let target_role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(target_user_id)
            .fetch_optional(&mut *tx)
            .await?;

    let targ_role = match target_role {
        Some((r,)) => r,
        None => return Err(RoomError::TargetNotAMember),
    };

    if targ_role == "owner" {
        return Err(RoomError::CannotModifyOwner);
    }
    if targ_role == "moderator" {
        return Err(RoomError::AlreadyModerator);
    }

    // 3. Update target role
    sqlx::query("UPDATE room_members SET role = 'moderator' WHERE room_id = ? AND user_id = ?")
        .bind(room_id)
        .bind(target_user_id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    Ok(())
}

pub async fn demote_member(
    pool: &SqlitePool,
    room_id: &str,
    requester_id: &str,
    target_user_id: &str,
    moderation_mode: &str,
) -> Result<(), RoomError> {
    if moderation_mode != "discord" {
        return Err(RoomError::ModerationDisabled);
    }

    let mut tx = pool.begin().await?;

    // 1. Fetch requester's membership
    let requester_role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(&mut *tx)
            .await?;

    let req_role = match requester_role {
        Some((r,)) => r,
        None => return Err(RoomError::NotAMember),
    };

    if req_role != "owner" {
        return Err(RoomError::Forbidden);
    }

    // 2. Fetch target's membership
    let target_role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(target_user_id)
            .fetch_optional(&mut *tx)
            .await?;

    let targ_role = match target_role {
        Some((r,)) => r,
        None => return Err(RoomError::TargetNotAMember),
    };

    if targ_role == "owner" {
        return Err(RoomError::CannotModifyOwner);
    }
    if targ_role != "moderator" {
        return Err(RoomError::NotAModerator);
    }

    // 3. Update target role
    sqlx::query("UPDATE room_members SET role = 'member' WHERE room_id = ? AND user_id = ?")
        .bind(room_id)
        .bind(target_user_id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    Ok(())
}

async fn apply_ownership_swap(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    room_id: &str,
    from_user_id: &str,
    to_user_id: &str,
) -> Result<(), RoomError> {
    sqlx::query("UPDATE room_members SET role = 'owner' WHERE room_id = ? AND user_id = ?")
        .bind(room_id)
        .bind(to_user_id)
        .execute(&mut **tx)
        .await?;

    sqlx::query("UPDATE room_members SET role = 'member' WHERE room_id = ? AND user_id = ?")
        .bind(room_id)
        .bind(from_user_id)
        .execute(&mut **tx)
        .await?;

    sqlx::query("UPDATE rooms SET owner_id = ? WHERE id = ?")
        .bind(to_user_id)
        .bind(room_id)
        .execute(&mut **tx)
        .await?;

    Ok(())
}

async fn require_room_owner(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    room_id: &str,
    user_id: &str,
) -> Result<(), RoomError> {
    let role: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(user_id)
            .fetch_optional(&mut **tx)
            .await?;
    match role {
        Some((role,)) if role == "owner" => Ok(()),
        Some(_) => Err(RoomError::Forbidden),
        None => Err(RoomError::NotAMember),
    }
}

async fn allocate_transfer_seqs(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    first: &str,
    second: &str,
) -> Result<Vec<(String, i64)>, RoomError> {
    let mut targets = Vec::new();
    for user_id in [first, second] {
        if targets.iter().any(|(uid, _)| uid == user_id) {
            continue;
        }
        let seq = crate::sync::allocate_user_seq(tx, user_id)
            .await
            .map_err(|e| RoomError::Database(sqlx::Error::Protocol(e.to_string())))?;
        targets.push((user_id.to_string(), seq));
    }
    Ok(targets)
}

async fn publish_transfer_event(
    publisher: &Publisher,
    event: &str,
    room_id: &str,
    from_user_id: &str,
    to_user_id: &str,
    targets: &[(String, i64)],
) {
    for (uid, user_seq) in targets {
        let payload = serde_json::json!({
            "room_id": room_id,
            "from_user_id": from_user_id,
            "to_user_id": to_user_id,
            "user_seq": user_seq,
        });
        let envelope = crate::sync::UserEventEnvelope::new(event, *user_seq, payload);
        if let Err(e) = crate::sync::publish_user_event(publisher, uid, &envelope).await {
            tracing::warn!(error = %e, user_id = %uid, event, "ownership transfer publish failed");
        }
    }
}

/// Starts a three-step ownership transfer (initiate / accept / cancel).
pub async fn initiate_ownership_transfer(
    pool: &SqlitePool,
    publisher: &Publisher,
    room_id: &str,
    requester_id: &str,
    target_user_id: &str,
) -> Result<(), RoomError> {
    if requester_id == target_user_id {
        return Err(RoomError::CannotTransferToSelf);
    }

    let mut tx = pool.begin().await?;
    require_room_owner(&mut tx, room_id, requester_id).await?;

    let target: Option<(String,)> =
        sqlx::query_as("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(target_user_id)
            .fetch_optional(&mut *tx)
            .await?;
    if target.is_none() {
        return Err(RoomError::TargetNotAMember);
    }

    sqlx::query(
        "INSERT INTO room_transfers (room_id, from_user_id, to_user_id) VALUES (?, ?, ?)
         ON CONFLICT (room_id) DO UPDATE SET
           from_user_id = excluded.from_user_id,
           to_user_id = excluded.to_user_id,
           created_at = CURRENT_TIMESTAMP",
    )
    .bind(room_id)
    .bind(requester_id)
    .bind(target_user_id)
    .execute(&mut *tx)
    .await?;

    let targets = allocate_transfer_seqs(&mut tx, requester_id, target_user_id).await?;
    tx.commit().await?;

    publish_transfer_event(publisher, "room.transfer_initiated", room_id, requester_id, target_user_id, &targets).await;
    Ok(())
}

/// The target accepts; ownership swaps atomically.
pub async fn accept_ownership_transfer(
    pool: &SqlitePool,
    publisher: &Publisher,
    room_id: &str,
    requester_id: &str,
) -> Result<(), RoomError> {
    let mut tx = pool.begin().await?;

    let pending: Option<(String, String)> =
        sqlx::query_as("SELECT from_user_id, to_user_id FROM room_transfers WHERE room_id = ?")
            .bind(room_id)
            .fetch_optional(&mut *tx)
            .await?;
    let (from_user_id, to_user_id) = pending.ok_or(RoomError::NoPendingTransfer)?;
    if to_user_id != requester_id {
        return Err(RoomError::Forbidden);
    }

    apply_ownership_swap(&mut tx, room_id, &from_user_id, &to_user_id).await?;
    sqlx::query("DELETE FROM room_transfers WHERE room_id = ?")
        .bind(room_id)
        .execute(&mut *tx)
        .await?;

    let targets = allocate_transfer_seqs(&mut tx, &from_user_id, &to_user_id).await?;
    tx.commit().await?;

    publish_transfer_event(publisher, "room.transfer_accepted", room_id, &from_user_id, &to_user_id, &targets).await;
    Ok(())
}

/// Either party cancels a pending transfer.
pub async fn cancel_ownership_transfer(
    pool: &SqlitePool,
    publisher: &Publisher,
    room_id: &str,
    requester_id: &str,
) -> Result<(), RoomError> {
    let mut tx = pool.begin().await?;

    let pending: Option<(String, String)> =
        sqlx::query_as("SELECT from_user_id, to_user_id FROM room_transfers WHERE room_id = ?")
            .bind(room_id)
            .fetch_optional(&mut *tx)
            .await?;
    let (from_user_id, to_user_id) = pending.ok_or(RoomError::NoPendingTransfer)?;
    if requester_id != from_user_id && requester_id != to_user_id {
        return Err(RoomError::Forbidden);
    }

    sqlx::query("DELETE FROM room_transfers WHERE room_id = ?")
        .bind(room_id)
        .execute(&mut *tx)
        .await?;

    let targets = allocate_transfer_seqs(&mut tx, &from_user_id, &to_user_id).await?;
    tx.commit().await?;

    publish_transfer_event(publisher, "room.transfer_cancelled", room_id, &from_user_id, &to_user_id, &targets).await;
    Ok(())
}

