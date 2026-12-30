//! Bot data lifecycle cascades for room, session, and user-room deletion/removal.
//!
//! Implements bot-spec-v1 §6.1, §6.3, §6.7:
//! - Room deletion removes room-scoped state/timers/settings/surfaces/assets,
//!   session-scoped data for sessions in the room, and user-room state for
//!   every user in the room.
//! - Session deletion removes session-scoped state/timers/surfaces/assets.
//! - User leave/kick removes that user's user-room state and timers.
//!
//! All functions run inside the caller's SQLite transaction so lifecycle
//! changes and bot cleanup commit or roll back atomically.

use sqlx::{Sqlite, Transaction};

/// Matches `user-room` scope keys ending in `/{room_id}`.
/// Binds `room_id` three times: suffix length guard, substr start, comparison.
const USER_ROOM_SUFFIX: &str = "scope_kind = 'user-room' AND length(scope_key) > length(?) AND substr(scope_key, length(scope_key) - length(?)) = '/' || ?";

async fn delete_scoped_timers(
    tx: &mut Transaction<'_, Sqlite>,
    room_id: &str,
) -> Result<(), sqlx::Error> {
    let sql = format!(
        "DELETE FROM bot_timers WHERE (scope_kind = 'room' AND scope_key = ?) OR ({USER_ROOM_SUFFIX}) OR (scope_kind = 'session' AND scope_key IN (SELECT id FROM room_sessions WHERE room_id = ?))"
    );
    sqlx::query(&sql)
        .bind(room_id)
        .bind(room_id)
        .bind(room_id)
        .bind(room_id)
        .bind(room_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn delete_scoped_state(
    tx: &mut Transaction<'_, Sqlite>,
    room_id: &str,
) -> Result<(), sqlx::Error> {
    let sql = format!(
        "DELETE FROM bot_state WHERE (scope_kind = 'room' AND scope_key = ?) OR ({USER_ROOM_SUFFIX}) OR (scope_kind = 'session' AND scope_key IN (SELECT id FROM room_sessions WHERE room_id = ?))"
    );
    sqlx::query(&sql)
        .bind(room_id)
        .bind(room_id)
        .bind(room_id)
        .bind(room_id)
        .bind(room_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Remove all bot data owned by a room that is being deleted.
pub async fn cascade_room(
    tx: &mut Transaction<'_, Sqlite>,
    room_id: &str,
) -> Result<(), sqlx::Error> {
    delete_scoped_state(tx, room_id).await?;
    delete_scoped_timers(tx, room_id).await?;

    // Room-scoped settings; user/bot settings survive room deletion.
    sqlx::query("DELETE FROM bot_settings WHERE scope_kind = 'room' AND scope_id = ?")
        .bind(room_id)
        .execute(&mut **tx)
        .await?;

    // Surfaces are removed explicitly before the room/session rows disappear so
    // session surfaces without a room FK are still covered. Snapshots cascade.
    sqlx::query(
        r#"
        DELETE FROM bot_surfaces
        WHERE room_id = ?
           OR (scope_kind = 'session' AND session_id IN (SELECT id FROM room_sessions WHERE room_id = ?))
        "#,
    )
    .bind(room_id)
    .bind(room_id)
    .execute(&mut **tx)
    .await?;

    // Room/session-scoped assets and slot bindings (wraps cascade from assets).
    sqlx::query(
        r#"
        DELETE FROM bot_assets
        WHERE (scope_kind = 'room' AND scope_key = ?)
           OR (scope_kind = 'session' AND scope_key IN (SELECT id FROM room_sessions WHERE room_id = ?))
        "#,
    )
    .bind(room_id)
    .bind(room_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        r#"
        DELETE FROM bot_asset_bindings
        WHERE (scope_kind = 'room' AND scope_key = ?)
           OR (scope_kind = 'session' AND scope_key IN (SELECT id FROM room_sessions WHERE room_id = ?))
        "#,
    )
    .bind(room_id)
    .bind(room_id)
    .execute(&mut **tx)
    .await?;

    // Operator queue entries are retained per room; deleting the room deletes
    // its entries before the FK would null out room_id.
    sqlx::query("DELETE FROM bot_operator_queue WHERE room_id = ?")
        .bind(room_id)
        .execute(&mut **tx)
        .await?;

    Ok(())
}

/// Remove all session-scoped bot data for a session being deleted.
pub async fn cascade_session(
    tx: &mut Transaction<'_, Sqlite>,
    room_id: &str,
    session_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM bot_state WHERE scope_kind = 'session' AND scope_key = ?")
        .bind(session_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM bot_timers WHERE scope_kind = 'session' AND scope_key = ?")
        .bind(session_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "DELETE FROM bot_surfaces WHERE (scope_kind = 'session' AND session_id = ?) OR (room_id = ? AND session_id = ?)",
    )
    .bind(session_id)
    .bind(room_id)
    .bind(session_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query("DELETE FROM bot_assets WHERE scope_kind = 'session' AND scope_key = ?")
        .bind(session_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM bot_asset_bindings WHERE scope_kind = 'session' AND scope_key = ?")
        .bind(session_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Remove user-room-scoped bot data when a user leaves or is removed from a room.
pub async fn cascade_user_room(
    tx: &mut Transaction<'_, Sqlite>,
    user_id: &str,
    room_id: &str,
) -> Result<(), sqlx::Error> {
    let scope_key = format!("{user_id}/{room_id}");
    sqlx::query("DELETE FROM bot_state WHERE scope_kind = 'user-room' AND scope_key = ?")
        .bind(&scope_key)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM bot_timers WHERE scope_kind = 'user-room' AND scope_key = ?")
        .bind(&scope_key)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
