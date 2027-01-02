use crate::bot::util::{new_id, parse_json};
use crate::error::ApiError;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

pub const ALL_CAPABILITIES: &[&str] = &[
    "read_commands",
    "read_metadata",
    "read_content",
    "read_history",
    "post_message",
    "post_attachment",
    "post_reaction",
    "edit_message",
    "delete_message",
    "manage_state",
    "manage_schedules",
    "network_http",
    "receive_webhooks",
    "manage_surfaces",
    "manage_sessions",
    "send_direct_messages",
    "use_llm",
    "use_operator_queue",
];

pub fn is_valid_capability(cap: &str) -> bool {
    ALL_CAPABILITIES.contains(&cap)
}

pub fn dependency_of(cap: &str) -> Option<&'static str> {
    match cap {
        "read_history" => Some("read_content"),
        "post_attachment" => Some("post_message"),
        "post_reaction" | "edit_message" | "delete_message" => Some("read_content"),
        "send_direct_messages" => Some("read_commands"),
        "use_operator_queue" => Some("read_commands"),
        _ => None,
    }
}

/// Expand requested capabilities with their transitive dependencies.
pub fn closure(capabilities: &[String]) -> Result<Vec<String>, ApiError> {
    let mut out = std::collections::BTreeSet::new();
    for cap in capabilities {
        if !is_valid_capability(cap) {
            return Err(ApiError::BadRequest(format!("unknown_capability:{cap}")));
        }
        let mut current = Some(cap.as_str());
        while let Some(c) = current {
            if out.insert(c.to_string()) {
                current = dependency_of(c);
            } else {
                break;
            }
        }
    }
    Ok(out.into_iter().collect())
}

pub fn derive_mode(scopes: &[String]) -> &'static str {
    if scopes.iter().any(|c| {
        matches!(
            c.as_str(),
            "read_content"
                | "read_history"
                | "post_reaction"
                | "edit_message"
                | "delete_message"
                | "manage_sessions"
        )
    }) {
        "member"
    } else if scopes.iter().any(|c| c == "read_metadata") {
        "observer"
    } else {
        "write_only"
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RoomBotGrantView {
    pub id: String,
    pub room_id: String,
    pub bot_id: String,
    pub capsule_id: String,
    pub capsule_name: String,
    pub capsule_handle: String,
    pub version_id: Option<String>,
    pub version: Option<String>,
    pub status: String,
    pub scopes: Vec<String>,
    pub mode: String,
    pub requested_by: String,
    pub granted_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub granted_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub revoke_grace_until: Option<DateTime<Utc>>,
    pub mls_state: String,
    pub mls_detail: Option<String>,
    pub mls_failure_count: u32,
    pub mls_last_error: Option<String>,
    pub mls_repair_requested: bool,
    pub mls_joined_at: Option<DateTime<Utc>>,
}

pub async fn active_grant_scopes(
    pool: &SqlitePool,
    bot_id: &str,
    room_id: &str,
) -> Result<Option<Vec<String>>, ApiError> {
    let grant_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM room_bot_grants WHERE room_id = ? AND bot_id = ? AND status = 'active'",
    )
    .bind(room_id)
    .bind(bot_id)
    .fetch_optional(pool)
    .await?;
    let Some(grant_id) = grant_id else {
        return Ok(None);
    };
    let scopes: Vec<String> =
        sqlx::query_scalar("SELECT scope FROM room_bot_scopes WHERE grant_id = ? ORDER BY scope")
            .bind(&grant_id)
            .fetch_all(pool)
            .await?;
    Ok(Some(scopes))
}

pub async fn has_capability(
    pool: &SqlitePool,
    bot_id: &str,
    room_id: &str,
    capability: &str,
) -> Result<bool, ApiError> {
    let Some(scopes) = active_grant_scopes(pool, bot_id, room_id).await? else {
        return Ok(false);
    };
    Ok(scopes.iter().any(|s| s == capability))
}

pub async fn require_capability(
    pool: &SqlitePool,
    bot_id: &str,
    room_id: &str,
    capability: &str,
) -> Result<(), ApiError> {
    if has_capability(pool, bot_id, room_id, capability).await? {
        Ok(())
    } else {
        Err(ApiError::Forbidden(format!("missing_capability:{capability}")))
    }
}

pub async fn require_any_capability(
    pool: &SqlitePool,
    bot_id: &str,
    room_id: &str,
    capabilities: &[&str],
) -> Result<(), ApiError> {
    let Some(scopes) = active_grant_scopes(pool, bot_id, room_id).await? else {
        return Err(ApiError::Forbidden(format!(
            "missing_capability:{}",
            capabilities.join("|")
        )));
    };
    if capabilities
        .iter()
        .any(|capability| scopes.iter().any(|scope| scope == capability))
    {
        Ok(())
    } else {
        Err(ApiError::Forbidden(format!(
            "missing_capability:{}",
            capabilities.join("|")
        )))
    }
}

pub async fn require_any_room_capability(
    pool: &SqlitePool,
    bot_id: &str,
    capability: &str,
) -> Result<(), ApiError> {
    let room_ids: Vec<String> = sqlx::query_scalar(
        "SELECT room_id FROM room_bot_grants WHERE bot_id = ? AND status = 'active'",
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    for room_id in room_ids {
        if has_capability(pool, bot_id, &room_id, capability).await? {
            return Ok(());
        }
    }
    Err(ApiError::Forbidden(format!("missing_capability:{capability}")))
}

pub async fn queue_mls_trigger(
    pool: &SqlitePool,
    room_id: &str,
    bot_id: &str,
    kind: &str,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO bot_mls_triggers (id, room_id, bot_id, kind) VALUES (?, ?, ?, ?)",
    )
    .bind(new_id("mls"))
    .bind(room_id)
    .bind(bot_id)
    .bind(kind)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn replace_grant_scopes(
    pool: &SqlitePool,
    grant_id: &str,
    scopes: &[String],
) -> Result<(), ApiError> {
    let closure = closure(scopes)?;
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM room_bot_scopes WHERE grant_id = ?")
        .bind(grant_id)
        .execute(&mut *tx)
        .await?;
    for scope in closure {
        sqlx::query("INSERT INTO room_bot_scopes (grant_id, scope) VALUES (?, ?)")
            .bind(grant_id)
            .bind(scope)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Persists which ceiling capabilities the room deliberately left ungranted so
/// future version activations do not re-prompt for the same declined scopes.
pub async fn replace_declined_capabilities(
    pool: &SqlitePool,
    grant_id: &str,
    ceiling: &[String],
    scopes: &[String],
) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM room_bot_declined_capabilities WHERE grant_id = ?")
        .bind(grant_id)
        .execute(&mut *tx)
        .await?;
    for capability in ceiling {
        if scopes.contains(capability) {
            continue;
        }
        sqlx::query(
            "INSERT OR IGNORE INTO room_bot_declined_capabilities (grant_id, capability) VALUES (?, ?)",
        )
        .bind(grant_id)
        .bind(capability)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn load_grant_view(
    pool: &SqlitePool,
    grant_id: &str,
) -> Result<RoomBotGrantView, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT g.id, g.room_id, g.bot_id, g.capsule_id, c.name AS capsule_name,
               c.handle AS capsule_handle, g.version_id, v.version AS version,
               g.status, g.requested_by, g.granted_by, g.created_at, g.granted_at,
               g.revoked_at, g.revoke_grace_until
        FROM room_bot_grants g
        JOIN bot_capsules c ON c.id = g.capsule_id
        LEFT JOIN bot_capsule_versions v ON v.id = g.version_id
        WHERE g.id = ?
        "#,
    )
    .bind(grant_id)
    .fetch_one(pool)
    .await?;
    let scopes: Vec<String> =
        sqlx::query_scalar("SELECT scope FROM room_bot_scopes WHERE grant_id = ? ORDER BY scope")
            .bind(grant_id)
            .fetch_all(pool)
            .await?;
    let mode = derive_mode(&scopes).to_string();
    let room_id: String = row.try_get("room_id")?;
    let bot_id: String = row.try_get("bot_id")?;
    let mls = crate::bot::mls::load_membership(pool, &room_id, &bot_id).await?;
    Ok(RoomBotGrantView {
        id: row.try_get("id")?,
        room_id,
        bot_id,
        capsule_id: row.try_get("capsule_id")?,
        capsule_name: row.try_get("capsule_name")?,
        capsule_handle: row.try_get("capsule_handle")?,
        version_id: row.try_get("version_id").ok(),
        version: row.try_get("version").ok(),
        status: row.try_get("status")?,
        scopes,
        mode,
        requested_by: row.try_get("requested_by")?,
        granted_by: row.try_get("granted_by").ok(),
        created_at: row.try_get("created_at")?,
        granted_at: row.try_get("granted_at").ok(),
        revoked_at: row.try_get("revoked_at").ok(),
        revoke_grace_until: row.try_get("revoke_grace_until").ok(),
        mls_state: mls.state,
        mls_detail: mls.detail,
        mls_failure_count: mls.failure_count,
        mls_last_error: mls.last_error,
        mls_repair_requested: mls.repair_requested,
        mls_joined_at: mls.joined_at,
    })
}

pub async fn version_capabilities(
    pool: &SqlitePool,
    version_id: &str,
) -> Result<Vec<String>, ApiError> {
    let raw: Option<String> = sqlx::query_scalar(
        "SELECT capabilities_json FROM bot_capsule_versions WHERE id = ?",
    )
    .bind(version_id)
    .fetch_optional(pool)
    .await?;
    Ok(parse_json(raw, Vec::<String>::new()))
}
