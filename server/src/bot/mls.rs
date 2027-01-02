//! Bot MLS content membership: key-package lifecycle, pending adds/removes,
//! per-(room, bot) state, content stream and wakeup events.

use crate::bot::events::{actor_kind, actor_user, append_event, event_context};
use crate::bot::util::new_id;
use crate::error::ApiError;
use crate::bot_signing::ServerSigningKey;
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::json;
use sqlx::{Row, SqliteConnection, SqlitePool, Transaction};
use std::sync::Arc;
use ulid::Ulid;
use utoipa::ToSchema;

pub const STATE_NONE: &str = "none";
pub const STATE_KEY_PACKAGE_READY: &str = "key-package-ready";
pub const STATE_PENDING_ADD: &str = "pending-add";
pub const STATE_WELCOME_READY: &str = "welcome-ready";
pub const STATE_JOINED: &str = "joined";
pub const STATE_PENDING_REMOVE: &str = "pending-remove";
pub const STATE_REMOVED: &str = "removed";

pub fn bot_client_id(bot_id: &str) -> String {
    format!("bot-{bot_id}")
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BotMlsMembershipView {
    pub room_id: String,
    pub bot_id: String,
    pub state: String,
    pub detail: Option<String>,
    pub failure_count: u32,
    pub last_error: Option<String>,
    pub repair_requested: bool,
    pub joined_epoch: i64,
    pub joined_seq: i64,
    pub joined_at: Option<DateTime<Utc>>,
    pub updated_at: Option<DateTime<Utc>>,
}

fn empty_membership(room_id: &str, bot_id: &str) -> BotMlsMembershipView {
    BotMlsMembershipView {
        room_id: room_id.to_string(),
        bot_id: bot_id.to_string(),
        state: STATE_NONE.to_string(),
        detail: None,
        failure_count: 0,
        last_error: None,
        repair_requested: false,
        joined_epoch: 0,
        joined_seq: 0,
        joined_at: None,
        updated_at: None,
    }
}

fn membership_from_row(row: &sqlx::sqlite::SqliteRow) -> BotMlsMembershipView {
    BotMlsMembershipView {
        room_id: row.get("room_id"),
        bot_id: row.get("bot_id"),
        state: row.get("state"),
        detail: row.get("detail"),
        failure_count: row.get::<i64, _>("failure_count").max(0) as u32,
        last_error: row.get("last_error"),
        repair_requested: row.get::<i64, _>("repair_requested") != 0,
        joined_epoch: row.get("joined_epoch"),
        joined_seq: row.get("joined_seq"),
        joined_at: row.get("joined_at"),
        updated_at: row.get("updated_at"),
    }
}

pub async fn get_membership(
    pool: &SqlitePool,
    room_id: &str,
    bot_id: &str,
) -> Result<Option<BotMlsMembershipView>, sqlx::Error> {
    let row = sqlx::query(
        r#"
        SELECT room_id, bot_id, state, detail, failure_count, last_error,
               repair_requested, joined_epoch, joined_seq, joined_at, updated_at
        FROM bot_mls_memberships
        WHERE room_id = ? AND bot_id = ?
        "#,
    )
    .bind(room_id)
    .bind(bot_id)
    .fetch_optional(pool)
    .await?;
    Ok(row.as_ref().map(membership_from_row))
}

pub async fn load_membership(
    pool: &SqlitePool,
    room_id: &str,
    bot_id: &str,
) -> Result<BotMlsMembershipView, sqlx::Error> {
    Ok(get_membership(pool, room_id, bot_id)
        .await?
        .unwrap_or_else(|| empty_membership(room_id, bot_id)))
}

pub async fn list_memberships_for_bot(
    pool: &SqlitePool,
    bot_id: &str,
) -> Result<Vec<BotMlsMembershipView>, sqlx::Error> {
    let rows = sqlx::query(
        r#"
        SELECT room_id, bot_id, state, detail, failure_count, last_error,
               repair_requested, joined_epoch, joined_seq, joined_at, updated_at
        FROM bot_mls_memberships
        WHERE bot_id = ?
        ORDER BY updated_at DESC, room_id ASC
        "#,
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(membership_from_row).collect())
}

async fn ensure_membership_conn(
    conn: &mut SqliteConnection,
    room_id: &str,
    bot_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT OR IGNORE INTO bot_mls_memberships (room_id, bot_id, state) VALUES (?, ?, 'none')",
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn set_state_conn(
    conn: &mut SqliteConnection,
    room_id: &str,
    bot_id: &str,
    state: &str,
    detail: Option<&str>,
) -> Result<(), sqlx::Error> {
    ensure_membership_conn(&mut *conn, room_id, bot_id).await?;
    sqlx::query(
        r#"
        UPDATE bot_mls_memberships
        SET state = ?, detail = ?, updated_at = CURRENT_TIMESTAMP
        WHERE room_id = ? AND bot_id = ?
        "#,
    )
    .bind(state)
    .bind(detail)
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

pub async fn mark_joined_in_tx(
    tx: &mut Transaction<'_, sqlx::Sqlite>,
    room_id: &str,
    bot_id: &str,
) -> Result<(), sqlx::Error> {
    ensure_membership_conn(&mut **tx, room_id, bot_id).await?;
    let epoch_row: Option<(i64, i64)> =
        sqlx::query_as("SELECT epoch, sequence FROM room_epochs WHERE room_id = ?")
            .bind(room_id)
            .fetch_optional(&mut **tx)
            .await?;
    let (epoch, sequence) = epoch_row.unwrap_or((0, 0));
    sqlx::query(
        r#"
        UPDATE bot_mls_memberships
        SET state = 'joined', detail = NULL, failure_count = 0, last_error = NULL,
            repair_requested = 0, joined_epoch = ?, joined_seq = ?,
            joined_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE room_id = ? AND bot_id = ?
        "#,
    )
    .bind(epoch)
    .bind(sequence)
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "UPDATE pending_mls_adds SET consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP) WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL",
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "UPDATE pending_mls_removes SET cancelled_at = CURRENT_TIMESTAMP WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL AND cancelled_at IS NULL",
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "UPDATE bot_mls_triggers SET status = 'consumed', consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP) WHERE room_id = ? AND bot_id = ? AND kind = 'add' AND status = 'pending'",
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn mark_removed_in_tx(
    tx: &mut Transaction<'_, sqlx::Sqlite>,
    room_id: &str,
    bot_id: &str,
) -> Result<(), sqlx::Error> {
    ensure_membership_conn(&mut **tx, room_id, bot_id).await?;
    sqlx::query(
        "DELETE FROM pending_mls_adds WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL",
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "DELETE FROM welcomes WHERE room_id = ? AND recipient_bot_id = ? AND consumed = 0",
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        r#"
        UPDATE bot_mls_memberships
        SET state = 'removed', detail = NULL, repair_requested = 0,
            updated_at = CURRENT_TIMESTAMP
        WHERE room_id = ? AND bot_id = ?
        "#,
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn active_read_content_grant(
    conn: &mut SqliteConnection,
    room_id: &str,
    bot_id: &str,
) -> Result<bool, sqlx::Error> {
    let exists: i64 = sqlx::query_scalar(
        r#"
        SELECT EXISTS(
            SELECT 1
            FROM room_bot_grants g
            JOIN room_bot_scopes s ON s.grant_id = g.id
            WHERE g.room_id = ? AND g.bot_id = ?
              AND g.status = 'active' AND s.scope = 'read_content'
        )
        "#,
    )
    .bind(room_id)
    .bind(bot_id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(exists != 0)
}

async fn queue_bot_add_conn(
    conn: &mut SqliteConnection,
    room_id: &str,
    bot_id: &str,
    repair: bool,
) -> Result<Option<String>, sqlx::Error> {
    let existing: Option<String> = sqlx::query_scalar(
        r#"
        SELECT id FROM pending_mls_adds
        WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL
        ORDER BY queued_at ASC, id ASC
        LIMIT 1
        "#,
    )
    .bind(room_id)
    .bind(bot_id)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(add_id) = existing {
        if repair {
            sqlx::query("UPDATE pending_mls_adds SET repair = 1 WHERE id = ?")
                .bind(&add_id)
                .execute(&mut *conn)
                .await?;
        }
        return Ok(Some(add_id));
    }

    let client_id = bot_client_id(bot_id);
    let kp: Option<(String,)> = sqlx::query_as(
        r#"
        SELECT id FROM key_packages
        WHERE bot_id = ? AND client_id = ? AND consumed = 0 AND is_last_resort = 0
        ORDER BY created_at ASC, id ASC
        LIMIT 1
        "#,
    )
    .bind(bot_id)
    .bind(&client_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((key_package_id,)) = kp else {
        return Ok(None);
    };

    sqlx::query("UPDATE key_packages SET consumed = 1, consumed_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(&key_package_id)
        .execute(&mut *conn)
        .await?;

    let add_id = Ulid::new().to_string();
    sqlx::query(
        r#"
        INSERT INTO pending_mls_adds
            (id, room_id, target_bot_id, target_client_id, key_package_id, repair)
        VALUES (?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&add_id)
    .bind(room_id)
    .bind(bot_id)
    .bind(&client_id)
    .bind(&key_package_id)
    .bind(if repair { 1 } else { 0 })
    .execute(&mut *conn)
    .await?;
    Ok(Some(add_id))
}

async fn consume_pending_add_triggers_conn(
    conn: &mut SqliteConnection,
    room_id: &str,
    bot_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE bot_mls_triggers SET status = 'consumed', consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP) WHERE room_id = ? AND bot_id = ? AND kind = 'add' AND status = 'pending'",
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn cancel_pending_add_triggers_conn(
    conn: &mut SqliteConnection,
    room_id: &str,
    bot_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE bot_mls_triggers SET status = 'cancelled', consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP) WHERE room_id = ? AND bot_id = ? AND kind = 'add' AND status = 'pending'",
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn finish_remove_triggers_conn(
    conn: &mut SqliteConnection,
    room_id: &str,
    bot_id: &str,
    processed: bool,
) -> Result<(), sqlx::Error> {
    let status = if processed { "consumed" } else { "cancelled" };
    let sql = format!(
        "UPDATE bot_mls_triggers SET status = '{status}', consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP) WHERE room_id = ? AND bot_id = ? AND kind = 'remove' AND status = 'pending'"
    );
    sqlx::query(&sql)
        .bind(room_id)
        .bind(bot_id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Reconciles bot MLS membership for one (room, bot) pair from current
/// active grants and pending trigger rows.
pub async fn reconcile_room_bot(
    pool: &SqlitePool,
    room_id: &str,
    bot_id: &str,
) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    ensure_membership_conn(&mut *tx, room_id, bot_id).await?;
    let desired = active_read_content_grant(&mut *tx, room_id, bot_id).await?;
    let row = sqlx::query(
        "SELECT state, repair_requested FROM bot_mls_memberships WHERE room_id = ? AND bot_id = ?",
    )
    .bind(room_id)
    .bind(bot_id)
    .fetch_one(&mut *tx)
    .await?;
    let state: String = row.get("state");
    let repair_requested = row.get::<i64, _>("repair_requested") != 0;

    if desired {
        // Any active remove is superseded by the active grant.
        let cancelled_removes = sqlx::query(
            "UPDATE pending_mls_removes SET cancelled_at = CURRENT_TIMESTAMP WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL AND cancelled_at IS NULL",
        )
        .bind(room_id)
        .bind(bot_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        let _ = cancelled_removes;
        finish_remove_triggers_conn(&mut *tx, room_id, bot_id, false).await?;

        let active_add: Option<String> = sqlx::query_scalar(
            "SELECT id FROM pending_mls_adds WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL ORDER BY queued_at ASC, id ASC LIMIT 1",
        )
        .bind(room_id)
        .bind(bot_id)
        .fetch_optional(&mut *tx)
        .await?;
        let active_welcome: Option<String> = sqlx::query_scalar(
            "SELECT id FROM welcomes WHERE room_id = ? AND recipient_bot_id = ? AND consumed = 0 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(room_id)
        .bind(bot_id)
        .fetch_optional(&mut *tx)
        .await?;

        let repair = repair_requested || state == STATE_PENDING_REMOVE;
        if state == STATE_JOINED && !repair {
            consume_pending_add_triggers_conn(&mut *tx, room_id, bot_id).await?;
            tx.commit().await?;
            return Ok(());
        }
        if !repair {
            if state == STATE_WELCOME_READY && active_welcome.is_some() {
                consume_pending_add_triggers_conn(&mut *tx, room_id, bot_id).await?;
                tx.commit().await?;
                return Ok(());
            }
            if state == STATE_PENDING_ADD && active_add.is_some() {
                consume_pending_add_triggers_conn(&mut *tx, room_id, bot_id).await?;
                tx.commit().await?;
                return Ok(());
            }
        }

        if repair && active_welcome.is_some() {
            sqlx::query("DELETE FROM welcomes WHERE room_id = ? AND recipient_bot_id = ? AND consumed = 0")
                .bind(room_id)
                .bind(bot_id)
                .execute(&mut *tx)
                .await?;
        }

        if let Some(add_id) = active_add {
            if repair {
                sqlx::query("UPDATE pending_mls_adds SET repair = 1 WHERE id = ?")
                    .bind(&add_id)
                    .execute(&mut *tx)
                    .await?;
            }
            set_state_conn(&mut *tx, room_id, bot_id, STATE_PENDING_ADD, None).await?;
            sqlx::query("UPDATE bot_mls_memberships SET repair_requested = 0 WHERE room_id = ? AND bot_id = ?")
                .bind(room_id)
                .bind(bot_id)
                .execute(&mut *tx)
                .await?;
            consume_pending_add_triggers_conn(&mut *tx, room_id, bot_id).await?;
            tx.commit().await?;
            return Ok(());
        }

        if !repair {
            if let Some(_welcome_id) = active_welcome {
                set_state_conn(&mut *tx, room_id, bot_id, STATE_WELCOME_READY, None).await?;
                consume_pending_add_triggers_conn(&mut *tx, room_id, bot_id).await?;
                tx.commit().await?;
                return Ok(());
            }
        }

        if let Some(_add_id) = queue_bot_add_conn(&mut *tx, room_id, bot_id, repair).await? {
            set_state_conn(&mut *tx, room_id, bot_id, STATE_PENDING_ADD, None).await?;
            sqlx::query("UPDATE bot_mls_memberships SET repair_requested = 0 WHERE room_id = ? AND bot_id = ?")
                .bind(room_id)
                .bind(bot_id)
                .execute(&mut *tx)
                .await?;
            consume_pending_add_triggers_conn(&mut *tx, room_id, bot_id).await?;
        } else {
            // No normal key package is available yet. Keep the previous state
            // when already joined, otherwise report waiting for a KeyPackage.
            if state == STATE_JOINED {
                set_state_conn(&mut *tx, room_id, bot_id, STATE_JOINED, Some("awaiting-key-package"))
                    .await?;
            } else {
                set_state_conn(&mut *tx, room_id, bot_id, STATE_NONE, Some("awaiting-key-package"))
                    .await?;
            }
            if repair {
                sqlx::query("UPDATE bot_mls_memberships SET repair_requested = 1 WHERE room_id = ? AND bot_id = ?")
                    .bind(room_id)
                    .bind(bot_id)
                    .execute(&mut *tx)
                    .await?;
            }
            // Leave add triggers pending until a KeyPackage arrives.
        }
    } else {
        cancel_pending_add_triggers_conn(&mut *tx, room_id, bot_id).await?;
        sqlx::query(
            "DELETE FROM pending_mls_adds WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL",
        )
        .bind(room_id)
        .bind(bot_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "DELETE FROM welcomes WHERE room_id = ? AND recipient_bot_id = ? AND consumed = 0",
        )
        .bind(room_id)
        .bind(bot_id)
        .execute(&mut *tx)
        .await?;

        if matches!(
            state.as_str(),
            STATE_JOINED | STATE_WELCOME_READY | STATE_PENDING_ADD | STATE_PENDING_REMOVE
        ) || repair_requested
        {
            let existing_remove: Option<String> = sqlx::query_scalar(
                "SELECT id FROM pending_mls_removes WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL AND cancelled_at IS NULL ORDER BY queued_at ASC LIMIT 1",
            )
            .bind(room_id)
            .bind(bot_id)
            .fetch_optional(&mut *tx)
            .await?;
            if existing_remove.is_none() {
                sqlx::query(
                    "INSERT INTO pending_mls_removes (id, room_id, target_bot_id, target_client_id) VALUES (?, ?, ?, ?)",
                )
                .bind(Ulid::new().to_string())
                .bind(room_id)
                .bind(bot_id)
                .bind(bot_client_id(bot_id))
                .execute(&mut *tx)
                .await?;
            }
            set_state_conn(&mut *tx, room_id, bot_id, STATE_PENDING_REMOVE, None).await?;
            sqlx::query("UPDATE bot_mls_memberships SET repair_requested = 0 WHERE room_id = ? AND bot_id = ?")
                .bind(room_id)
                .bind(bot_id)
                .execute(&mut *tx)
                .await?;
            finish_remove_triggers_conn(&mut *tx, room_id, bot_id, true).await?;
        } else {
            if state == STATE_KEY_PACKAGE_READY {
                set_state_conn(&mut *tx, room_id, bot_id, STATE_NONE, None).await?;
            }
            finish_remove_triggers_conn(&mut *tx, room_id, bot_id, true).await?;
        }
    }

    tx.commit().await?;
    Ok(())
}

pub async fn reconcile_bot_all_rooms(pool: &SqlitePool, bot_id: &str) -> Result<(), ApiError> {
    let mut rooms: Vec<String> = Vec::new();
    for sql in [
        "SELECT room_id FROM room_bot_grants WHERE bot_id = ?",
        "SELECT room_id FROM bot_mls_memberships WHERE bot_id = ?",
        "SELECT room_id FROM bot_mls_triggers WHERE bot_id = ?",
        "SELECT room_id FROM pending_mls_adds WHERE target_bot_id = ?",
        "SELECT room_id FROM welcomes WHERE recipient_bot_id = ?",
        "SELECT room_id FROM pending_mls_removes WHERE target_bot_id = ?",
    ] {
        let rows: Vec<String> = sqlx::query_scalar(sql)
            .bind(bot_id)
            .fetch_all(pool)
            .await?;
        for room_id in rows {
            if !rooms.contains(&room_id) {
                rooms.push(room_id);
            }
        }
    }
    for room_id in rooms {
        reconcile_room_bot(pool, &room_id, bot_id).await?;
    }
    Ok(())
}

pub async fn reconcile_all(pool: &SqlitePool) -> Result<u64, ApiError> {
    let mut pairs: Vec<(String, String)> = Vec::new();
    let rows = sqlx::query(
        r#"
        SELECT room_id, bot_id FROM room_bot_grants
        UNION
        SELECT room_id, bot_id FROM bot_mls_memberships
        UNION
        SELECT room_id, bot_id FROM bot_mls_triggers
        "#,
    )
    .fetch_all(pool)
    .await?;
    for row in rows {
        let pair = (row.get::<String, _>("room_id"), row.get::<String, _>("bot_id"));
        if !pairs.contains(&pair) {
            pairs.push(pair);
        }
    }
    let count = pairs.len() as u64;
    for (room_id, bot_id) in pairs {
        reconcile_room_bot(pool, &room_id, &bot_id).await?;
    }
    Ok(count)
}

pub async fn remove_bot_target_artifacts_for_room(
    pool: &SqlitePool,
    room_id: &str,
    bot_id: &str,
) -> Result<(), ApiError> {
    reconcile_room_bot(pool, room_id, bot_id).await
}

/// Called after a bot uploads or receives a new KeyPackage. Active grants
/// immediately queue pending adds (or repair adds when flagged).
pub async fn on_bot_key_package_uploaded(
    pool: &SqlitePool,
    bot_id: &str,
) -> Result<(), ApiError> {
    reconcile_bot_all_rooms(pool, bot_id).await
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BotKeyPackageCountResponse {
    pub total: u32,
    pub by_client: std::collections::HashMap<String, u32>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BotSelfRepairResponse {
    pub pending_add: crate::rooms::PendingAddView,
    pub created: bool,
    pub failure_count: u32,
}

pub async fn self_repair_bot(
    pool: &SqlitePool,
    room_id: &str,
    bot_id: &str,
    reason: Option<&str>,
) -> Result<BotSelfRepairResponse, ApiError> {
    crate::bot::grants::require_capability(pool, bot_id, room_id, "read_content").await?;
    let mut tx = pool.begin().await?;
    ensure_membership_conn(&mut *tx, room_id, bot_id).await?;
    let last_error = reason.unwrap_or("self_repair_requested");
    sqlx::query(
        r#"
        UPDATE bot_mls_memberships
        SET failure_count = failure_count + 1, last_error = ?,
            detail = ?, updated_at = CURRENT_TIMESTAMP
        WHERE room_id = ? AND bot_id = ?
        "#,
    )
    .bind(last_error)
    .bind(last_error)
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut *tx)
    .await?;

    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM pending_mls_adds WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL ORDER BY queued_at ASC, id ASC LIMIT 1",
    )
    .bind(room_id)
    .bind(bot_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(add_id) = existing {
        sqlx::query("UPDATE pending_mls_adds SET repair = 1 WHERE id = ?")
            .bind(&add_id)
            .execute(&mut *tx)
            .await?;
        set_state_conn(&mut *tx, room_id, bot_id, STATE_PENDING_ADD, Some(last_error)).await?;
        sqlx::query("UPDATE bot_mls_memberships SET repair_requested = 0 WHERE room_id = ? AND bot_id = ?")
            .bind(room_id)
            .bind(bot_id)
            .execute(&mut *tx)
            .await?;
        let pending_add = crate::rooms::fetch_pending_add_view(&mut tx, &add_id).await?;
        let failure_count: i64 = sqlx::query_scalar(
            "SELECT failure_count FROM bot_mls_memberships WHERE room_id = ? AND bot_id = ?",
        )
        .bind(room_id)
        .bind(bot_id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(BotSelfRepairResponse {
            pending_add,
            created: false,
            failure_count: failure_count.max(0) as u32,
        });
    }

    sqlx::query("DELETE FROM welcomes WHERE room_id = ? AND recipient_bot_id = ? AND consumed = 0")
        .bind(room_id)
        .bind(bot_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE pending_mls_removes SET cancelled_at = CURRENT_TIMESTAMP WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL AND cancelled_at IS NULL",
    )
    .bind(room_id)
    .bind(bot_id)
    .execute(&mut *tx)
    .await?;

    let Some(add_id) = queue_bot_add_conn(&mut *tx, room_id, bot_id, true).await? else {
        set_state_conn(
            &mut *tx,
            room_id,
            bot_id,
            STATE_KEY_PACKAGE_READY,
            Some("awaiting-key-package"),
        )
        .await?;
        sqlx::query("UPDATE bot_mls_memberships SET repair_requested = 1 WHERE room_id = ? AND bot_id = ?")
            .bind(room_id)
            .bind(bot_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Err(ApiError::Conflict("no_key_package".to_string()));
    };
    set_state_conn(&mut *tx, room_id, bot_id, STATE_PENDING_ADD, Some(last_error)).await?;
    sqlx::query("UPDATE bot_mls_memberships SET repair_requested = 0 WHERE room_id = ? AND bot_id = ?")
        .bind(room_id)
        .bind(bot_id)
        .execute(&mut *tx)
        .await?;
    consume_pending_add_triggers_conn(&mut *tx, room_id, bot_id).await?;
    let pending_add = crate::rooms::fetch_pending_add_view(&mut tx, &add_id).await?;
    let failure_count: i64 = sqlx::query_scalar(
        "SELECT failure_count FROM bot_mls_memberships WHERE room_id = ? AND bot_id = ?",
    )
    .bind(room_id)
    .bind(bot_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(BotSelfRepairResponse {
        pending_add,
        created: true,
        failure_count: failure_count.max(0) as u32,
    })
}

/// Queues repair pending-add triggers for active MLS rooms on bot key rotation
/// and discards old unconsumed bot key material.
pub async fn prepare_bot_key_rotation_in_tx(
    tx: &mut Transaction<'_, sqlx::Sqlite>,
    bot_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM pending_mls_adds WHERE target_bot_id = ? AND consumed_at IS NULL",
    )
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "DELETE FROM welcomes WHERE recipient_bot_id = ? AND consumed = 0",
    )
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "DELETE FROM key_packages WHERE bot_id = ? AND consumed = 0",
    )
    .bind(bot_id)
    .execute(&mut **tx)
    .await?;
    let rooms: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT g.room_id
        FROM room_bot_grants g
        WHERE g.bot_id = ? AND g.status = 'active'
          AND EXISTS (
              SELECT 1 FROM room_bot_scopes s
              WHERE s.grant_id = g.id AND s.scope = 'read_content'
          )
        "#,
    )
    .bind(bot_id)
    .fetch_all(&mut **tx)
    .await?;
    for room_id in rooms {
        ensure_membership_conn(&mut **tx, &room_id, bot_id).await?;
        sqlx::query(
            r#"
            UPDATE bot_mls_memberships
            SET state = 'key-package-ready', detail = 'key-rotation',
                repair_requested = 1, updated_at = CURRENT_TIMESTAMP
            WHERE room_id = ? AND bot_id = ?
            "#,
        )
        .bind(&room_id)
        .bind(bot_id)
        .execute(&mut **tx)
        .await?;
        sqlx::query(
            "INSERT INTO bot_mls_triggers (id, room_id, bot_id, kind) VALUES (?, ?, ?, 'add')",
        )
        .bind(new_id("mls"))
        .bind(&room_id)
        .bind(bot_id)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BotWelcomeUploadResponse {
    pub welcome_id: String,
    pub room_id: String,
    pub bot_id: String,
    pub recipient_client_id: String,
    pub pending_add_id: Option<String>,
    pub mls_state: String,
}

pub async fn submit_bot_welcome(
    pool: &SqlitePool,
    room_id: &str,
    requester_id: &str,
    bot_id: &str,
    welcome_data: &[u8],
    client_id: Option<&str>,
    pending_add_id: Option<&str>,
) -> Result<BotWelcomeUploadResponse, ApiError> {
    if welcome_data.is_empty() || welcome_data.len() > 1024 * 1024 {
        return Err(ApiError::BadRequest("invalid_welcome_data".to_string()));
    }
    let expected_client_id = bot_client_id(bot_id);
    if let Some(cid) = client_id {
        if cid.trim() != expected_client_id {
            return Err(ApiError::BadRequest("invalid_client_id".to_string()));
        }
    }

    let mut tx = pool.begin().await?;
    let role: Option<String> =
        sqlx::query_scalar("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
            .bind(room_id)
            .bind(requester_id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some(role) = role else {
        return Err(ApiError::NotFound("room_not_found".to_string()));
    };

    let bot_exists: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM bot_identities b JOIN bot_capsules c ON c.id = b.capsule_id WHERE b.id = ? AND b.status != 'deleted' AND c.status != 'deleted'",
    )
    .bind(bot_id)
    .fetch_optional(&mut *tx)
    .await?;
    if bot_exists.is_none() {
        return Err(ApiError::NotFound("bot_not_found".to_string()));
    }
    if !active_read_content_grant(&mut *tx, room_id, bot_id).await? {
        return Err(ApiError::Forbidden("bot_not_granted_in_room".to_string()));
    }

    let resolved_pending_add: Option<String>;
    if let Some(add_id) = pending_add_id {
        if add_id.trim().is_empty() {
            return Err(ApiError::BadRequest("invalid_pending_add_id".to_string()));
        }
        let row: Option<(Option<i64>,)> = sqlx::query_as(
            "SELECT consumed_at FROM pending_mls_adds WHERE id = ? AND room_id = ? AND target_bot_id = ?",
        )
        .bind(add_id)
        .bind(room_id)
        .bind(bot_id)
        .fetch_optional(&mut *tx)
        .await?;
        match row {
            None => return Err(ApiError::NotFound("pending_add_not_found".to_string())),
            Some((Some(_),)) => return Err(ApiError::Conflict("already_consumed".to_string())),
            Some((None,)) => resolved_pending_add = Some(add_id.to_string()),
        }
    } else {
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT id FROM pending_mls_adds WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL ORDER BY queued_at ASC, id ASC LIMIT 1",
        )
        .bind(room_id)
        .bind(bot_id)
        .fetch_optional(&mut *tx)
        .await?;
        resolved_pending_add = existing;
    }

    if resolved_pending_add.is_none() && role != "owner" {
        return Err(ApiError::Forbidden("forbidden".to_string()));
    }

    sqlx::query(
        "DELETE FROM welcomes WHERE room_id = ? AND recipient_bot_id = ? AND recipient_client_id = ? AND consumed = 0",
    )
    .bind(room_id)
    .bind(bot_id)
    .bind(&expected_client_id)
    .execute(&mut *tx)
    .await?;
    let welcome_id = crate::welcomes::create_bot_welcome(
        &mut *tx,
        room_id,
        bot_id,
        &expected_client_id,
        welcome_data,
    )
    .await
    .map_err(|e| match e {
        crate::welcomes::WelcomeError::Database(err) => ApiError::from(err),
        _ => ApiError::Internal(anyhow::anyhow!("welcome create failed")),
    })?;
    if let Some(add_id) = resolved_pending_add.as_deref() {
        sqlx::query(
            "UPDATE pending_mls_adds SET consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP) WHERE id = ? AND room_id = ?",
        )
        .bind(add_id)
        .bind(room_id)
        .execute(&mut *tx)
        .await?;
    }
    set_state_conn(&mut *tx, room_id, bot_id, STATE_WELCOME_READY, None).await?;
    sqlx::query("UPDATE bot_mls_memberships SET repair_requested = 0 WHERE room_id = ? AND bot_id = ?")
        .bind(room_id)
        .bind(bot_id)
        .execute(&mut *tx)
        .await?;
    consume_pending_add_triggers_conn(&mut *tx, room_id, bot_id).await?;
    tx.commit().await?;

    Ok(BotWelcomeUploadResponse {
        welcome_id,
        room_id: room_id.to_string(),
        bot_id: bot_id.to_string(),
        recipient_client_id: expected_client_id,
        pending_add_id: resolved_pending_add,
        mls_state: STATE_WELCOME_READY.to_string(),
    })
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BotContentMessage {
    pub id: String,
    pub room_id: String,
    pub sender_type: String,
    pub sender_id: String,
    pub sender_client_id: String,
    pub bot_id: Option<String>,
    pub epoch: i64,
    pub seq: i64,
    pub content_type: String,
    pub ciphertext: String,
    pub reply_to: Option<String>,
    pub attachment_ids: Option<Vec<String>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BotContentStreamResponse {
    pub messages: Vec<BotContentMessage>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
    pub mls_state: String,
    pub joined_epoch: i64,
    pub joined_seq: i64,
}

pub async fn content_stream(
    state: &crate::AppState,
    bot_id: &str,
    room_id: &str,
    after: Option<&str>,
    limit: i64,
) -> Result<BotContentStreamResponse, ApiError> {
    if !state.config.bot.mls_content_enabled {
        return Err(ApiError::Forbidden("mls_content_disabled".to_string()));
    }
    crate::bot::grants::require_capability(&state.pool, bot_id, room_id, "read_content")
        .await?;
    let membership = load_membership(&state.pool, room_id, bot_id).await?;
    if membership.state != STATE_JOINED {
        return Err(ApiError::Conflict("mls_not_joined".to_string()));
    }

    let (after_epoch, after_seq, after_commit) = if let Some(cursor) = after {
        let cursor = cursor.trim();
        if cursor.is_empty() || cursor.len() > 128 {
            return Err(ApiError::BadRequest("invalid_cursor".to_string()));
        }
        let row: Option<(i64, i64, String)> = sqlx::query_as(
            "SELECT epoch, seq, content_type FROM room_messages WHERE id = ? AND room_id = ?",
        )
        .bind(cursor)
        .bind(room_id)
        .fetch_optional(&state.pool)
        .await?;
        let Some((epoch, seq, content_type)) = row else {
            return Err(ApiError::BadRequest("invalid_cursor".to_string()));
        };
        (epoch, seq, i64::from(content_type == "commit"))
    } else {
        (membership.joined_epoch, membership.joined_seq, 0)
    };

    let max_limit = limit.clamp(1, 500);
    // Commits are stored at their pre-commit epoch with seq 0, but logically
    // follow all application/proposal rows of that epoch. Ordering commits
    // after the epoch's messages keeps opaque cursors monotonic across epochs.
    let rows = sqlx::query(
        r#"
        SELECT m.id, m.room_id, m.sender_type, m.sender_user_id, m.sender_client_id,
               m.bot_id, m.epoch, m.seq, m.content_type, m.ciphertext, m.reply_to,
               m.attachment_ids_json, m.created_at
        FROM room_messages m
        WHERE m.room_id = ?
          AND m.deleted_at IS NULL
          AND m.edit_of IS NULL
          AND m.content_type IN ('application', 'commit', 'proposal')
          AND NOT (m.sender_type = 'bot' AND m.bot_id = ?)
          AND (
              m.epoch > ?
              OR (
                  m.epoch = ?
                  AND (
                      (CASE WHEN m.content_type = 'commit' THEN 1 ELSE 0 END) > ?
                      OR (
                          (CASE WHEN m.content_type = 'commit' THEN 1 ELSE 0 END) = ?
                          AND m.seq > ?
                      )
                  )
              )
          )
        ORDER BY m.epoch ASC,
                 CASE WHEN m.content_type = 'commit' THEN 1 ELSE 0 END ASC,
                 m.seq ASC, m.id ASC
        LIMIT ?
        "#,
    )
    .bind(room_id)
    .bind(bot_id)
    .bind(after_epoch)
    .bind(after_epoch)
    .bind(after_commit)
    .bind(after_commit)
    .bind(after_seq)
    .bind(max_limit + 1)
    .fetch_all(&state.pool)
    .await?;

    let mut has_more = false;
    let mut rows = rows;
    if rows.len() as i64 > max_limit {
        has_more = true;
        rows.truncate(max_limit as usize);
    }
    let mut messages = Vec::with_capacity(rows.len());
    for row in rows {
        let sender_type: String = row.get("sender_type");
        let sender_user_id: String = row.get("sender_user_id");
        let bot_id_value: Option<String> = row.get("bot_id");
        let sender_id = if sender_type == "bot" {
            bot_id_value.clone().unwrap_or_default()
        } else {
            sender_user_id
        };
        let ciphertext: Vec<u8> = row.get("ciphertext");
        let attachment_json: Option<String> = row.get("attachment_ids_json");
        messages.push(BotContentMessage {
            id: row.get("id"),
            room_id: row.get("room_id"),
            sender_type,
            sender_id,
            sender_client_id: row.get("sender_client_id"),
            bot_id: bot_id_value,
            epoch: row.get("epoch"),
            seq: row.get("seq"),
            content_type: row.get("content_type"),
            ciphertext: crate::bot::commands::encode_ciphertext(&ciphertext),
            reply_to: row.get("reply_to"),
            attachment_ids: attachment_json.and_then(|s| serde_json::from_str(&s).ok()),
            created_at: row.get("created_at"),
        });
    }
    let next_cursor = messages.last().map(|m| m.id.clone());
    Ok(BotContentStreamResponse {
        messages,
        next_cursor,
        has_more,
        mls_state: membership.state,
        joined_epoch: membership.joined_epoch,
        joined_seq: membership.joined_seq,
    })
}

#[derive(Debug, Clone)]
pub struct RoomContentWakeup {
    pub room_id: String,
    pub message_id: String,
    pub epoch: i64,
    pub seq: i64,
    pub content_type: String,
    pub sender_type: String,
    pub sender_user_id: Option<String>,
    pub sender_bot_id: Option<String>,
    pub created_at: String,
}

pub fn spawn_content_wakeups(state: &crate::AppState, wakeup: RoomContentWakeup) {
    if !state.config.bot.mls_content_enabled {
        return;
    }
    let pool = state.pool.clone();
    let signing_key = state.bot_signing_key.clone();
    let max_events = state.config.bot.max_events_per_minute;
    tokio::spawn(async move {
        if let Err(e) = deliver_content_wakeups(&pool, signing_key, max_events, wakeup).await {
            tracing::warn!(error = ?e, "bot content wakeup failed");
        }
    });
}

async fn deliver_content_wakeups(
    pool: &SqlitePool,
    signing_key: Arc<ServerSigningKey>,
    max_events_per_minute: u32,
    wakeup: RoomContentWakeup,
) -> Result<(), ApiError> {
    let bots: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT DISTINCT g.bot_id
        FROM room_bot_grants g
        JOIN room_bot_scopes s ON s.grant_id = g.id
        JOIN bot_identities b ON b.id = g.bot_id
        JOIN bot_capsules c ON c.id = b.capsule_id
        WHERE g.room_id = ? AND g.status = 'active' AND s.scope = 'read_content'
          AND b.status = 'active' AND c.status = 'active'
        "#,
    )
    .bind(&wakeup.room_id)
    .fetch_all(pool)
    .await?;

    for bot_id in bots {
        if wakeup.sender_type == "bot"
            && wakeup.sender_bot_id.as_deref() == Some(bot_id.as_str())
        {
            continue;
        }
        let recent: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM bot_events WHERE bot_id = ? AND created_at > datetime('now', '-1 minute')",
        )
        .bind(&bot_id)
        .fetch_one(pool)
        .await?;
        if recent >= max_events_per_minute as i64 {
            continue;
        }
        let actor = if wakeup.sender_type == "user" {
            let sender = wakeup.sender_user_id.clone().unwrap_or_default();
            actor_user(&sender, Vec::new(), Vec::new())
        } else {
            let sender = wakeup.sender_bot_id.clone().unwrap_or_default();
            actor_kind("bot", &sender, Vec::new())
        };
        let ctx = event_context(
            actor,
            &wakeup.room_id,
            None,
            None,
            None,
            None,
            None,
        );
        let sender_id = if wakeup.sender_type == "bot" {
            wakeup.sender_bot_id.clone().unwrap_or_default()
        } else {
            wakeup.sender_user_id.clone().unwrap_or_default()
        };
        let payload = json!({
            "roomId": wakeup.room_id,
            "messageId": wakeup.message_id,
            "epoch": wakeup.epoch,
            "seq": wakeup.seq,
            "contentType": wakeup.content_type,
            "senderType": wakeup.sender_type,
            "senderId": sender_id,
            "createdAt": wakeup.created_at,
        });
        if let Err(e) = append_event(
            pool,
            &signing_key,
            &bot_id,
            "room.content_available",
            ctx,
            payload,
        )
        .await
        {
            tracing::warn!(error = ?e, bot_id = %bot_id, "room.content_available event skipped");
        }
    }
    Ok(())
}
