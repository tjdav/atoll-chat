use crate::bot::commands::{decode_ciphertext, encode_ciphertext};
use crate::bot::grants::require_capability;
use crate::bot::util::allocate_bot_sync_event;
use crate::error::ApiError;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct SurfaceOverlayInput {
    pub recipient_user_id: String,
    pub ciphertext: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PublishSurfaceStateRequest {
    pub scope_kind: String,
    pub room_id: Option<String>,
    pub session_id: Option<String>,
    pub user_id: Option<String>,
    pub sequence: i64,
    pub expires_at: Option<DateTime<Utc>>,
    pub shared_ciphertext: Option<String>,
    #[serde(default)]
    pub overlays: Vec<SurfaceOverlayInput>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SurfaceStateResponse {
    pub surface_id: String,
    pub bot_id: String,
    pub capsule_id: String,
    pub scope_kind: String,
    pub scope_user_id: Option<String>,
    pub sequence: i64,
    pub shared_ciphertext: Option<String>,
    pub overlay_ciphertext: Option<String>,
    pub expires_at: Option<DateTime<Utc>>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RoomSurfaceView {
    pub surface_id: String,
    pub bot_id: String,
    pub capsule_id: String,
    pub scope_kind: String,
    pub session_id: Option<String>,
    pub sequence: i64,
    pub expires_at: Option<DateTime<Utc>>,
    pub updated_at: DateTime<Utc>,
}

pub async fn publish_surface_state(
    state: &crate::AppState,
    bot_id: &str,
    capsule_id: &str,
    surface_id: &str,
    req: PublishSurfaceStateRequest,
) -> Result<SurfaceStateResponse, ApiError> {
    if surface_id.is_empty() || surface_id.len() > 64 {
        return Err(ApiError::BadRequest("invalid_surface_id".to_string()));
    }
    if req.sequence < 0 {
        return Err(ApiError::BadRequest("invalid_surface_sequence".to_string()));
    }
    if !matches!(req.scope_kind.as_str(), "room" | "session" | "user") {
        return Err(ApiError::BadRequest("invalid_surface_scope".to_string()));
    }
    let room_id = req.room_id.clone();
    if let Some(ref rid) = room_id {
        require_capability(&state.pool, bot_id, rid, "manage_surfaces").await?;
    } else if req.scope_kind == "user" {
        // User-scoped surfaces need manage_surfaces in any active grant.
        let grants: Vec<String> = sqlx::query_scalar(
            "SELECT room_id FROM room_bot_grants WHERE bot_id = ? AND status = 'active'",
        )
        .bind(bot_id)
        .fetch_all(&state.pool)
        .await?;
        let mut allowed = false;
        for rid in grants {
            if crate::bot::grants::has_capability(&state.pool, bot_id, &rid, "manage_surfaces").await? {
                allowed = true;
                break;
            }
        }
        if !allowed {
            return Err(ApiError::Forbidden("missing_capability:manage_surfaces".to_string()));
        }
    } else {
        return Err(ApiError::BadRequest("surface_scope_requires_context".to_string()));
    }
    if req.scope_kind == "session" && req.session_id.is_none() {
        return Err(ApiError::BadRequest("missing_session_id".to_string()));
    }
    if req.scope_kind == "user" && req.user_id.is_none() {
        return Err(ApiError::BadRequest("missing_user_id".to_string()));
    }
    let shared_bytes = match req.shared_ciphertext.as_deref() {
        Some(c) => Some(decode_ciphertext(c)?),
        None => None,
    };
    let mut overlays = Vec::new();
    for overlay in &req.overlays {
        if overlay.recipient_user_id.is_empty() {
            return Err(ApiError::BadRequest("invalid_overlay_recipient".to_string()));
        }
        overlays.push((
            overlay.recipient_user_id.clone(),
            decode_ciphertext(&overlay.ciphertext)?,
        ));
    }
    if shared_bytes.is_none() && overlays.is_empty() {
        return Err(ApiError::BadRequest("empty_surface_state".to_string()));
    }
    let existing_seq: Option<i64> = sqlx::query_scalar(
        "SELECT sequence FROM bot_surfaces WHERE bot_id = ? AND surface_id = ?",
    )
    .bind(bot_id)
    .bind(surface_id)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(current) = existing_seq {
        if req.sequence <= current {
            return Err(ApiError::ConflictWithDetails(
                "stale_surface_sequence".to_string(),
                json!({ "currentSequence": current }),
            ));
        }
    }
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        r#"
        INSERT INTO bot_surfaces
            (bot_id, surface_id, capsule_id, room_id, session_id, scope_kind, scope_user_id,
             sequence, expires_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(bot_id, surface_id) DO UPDATE SET
            capsule_id = excluded.capsule_id,
            room_id = excluded.room_id,
            session_id = excluded.session_id,
            scope_kind = excluded.scope_kind,
            scope_user_id = excluded.scope_user_id,
            sequence = excluded.sequence,
            expires_at = excluded.expires_at,
            updated_at = CURRENT_TIMESTAMP
        "#,
    )
    .bind(bot_id)
    .bind(surface_id)
    .bind(capsule_id)
    .bind(&req.room_id)
    .bind(&req.session_id)
    .bind(&req.scope_kind)
    .bind(&req.user_id)
    .bind(req.sequence)
    .bind(req.expires_at)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM bot_surface_snapshots WHERE bot_id = ? AND surface_id = ?",
    )
    .bind(bot_id)
    .bind(surface_id)
    .execute(&mut *tx)
    .await?;
    if let Some(bytes) = &shared_bytes {
        sqlx::query(
            "INSERT INTO bot_surface_snapshots (bot_id, surface_id, recipient_kind, recipient_user_id, sequence, ciphertext, expires_at) VALUES (?, ?, 'shared', '', ?, ?, ?)",
        )
        .bind(bot_id)
        .bind(surface_id)
        .bind(req.sequence)
        .bind(bytes)
        .bind(req.expires_at)
        .execute(&mut *tx)
        .await?;
    }
    for (recipient, bytes) in &overlays {
        sqlx::query(
            "INSERT INTO bot_surface_snapshots (bot_id, surface_id, recipient_kind, recipient_user_id, sequence, ciphertext, expires_at) VALUES (?, ?, 'user', ?, ?, ?, ?)",
        )
        .bind(bot_id)
        .bind(surface_id)
        .bind(recipient)
        .bind(req.sequence)
        .bind(bytes)
        .bind(req.expires_at)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    // Best-effort sync hints to relevant users (never include payload).
    let hint = json!({
        "surfaceId": surface_id,
        "botId": bot_id,
        "capsuleId": capsule_id,
        "sequence": req.sequence
    });
    let mut recipients: Vec<String> = overlays.iter().map(|(u, _)| u.clone()).collect();
    if let Some(ref rid) = req.room_id {
        let members: Vec<String> = sqlx::query_scalar(
            "SELECT user_id FROM room_members WHERE room_id = ?",
        )
        .bind(rid)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();
        recipients.extend(members);
    }
    if let Some(ref uid) = req.user_id {
        recipients.push(uid.clone());
    }
    recipients.sort();
    recipients.dedup();
    for uid in recipients {
        let _ = allocate_bot_sync_event(&state.pool, &uid, "bot.surface.updated", hint.clone()).await;
    }

    if req.scope_kind == "session" {
        if let (Some(rid), Some(sid)) = (req.room_id.as_deref(), req.session_id.as_deref()) {
            let _ = crate::bot::sessions::dispatch_session_event(
                state,
                rid,
                sid,
                "surface_event",
                "bot",
                bot_id,
                json!({
                    "surfaceId": surface_id,
                    "capsuleId": capsule_id,
                    "sequence": req.sequence
                }),
            )
            .await;
        }
    }
    let row = sqlx::query(
        "SELECT surface_id, bot_id, capsule_id, scope_kind, scope_user_id, sequence, expires_at, updated_at FROM bot_surfaces WHERE bot_id = ? AND surface_id = ?",
    )
    .bind(bot_id)
    .bind(surface_id)
    .fetch_one(&state.pool)
    .await?;
    Ok(SurfaceStateResponse {
        surface_id: row.try_get("surface_id")?,
        bot_id: row.try_get("bot_id")?,
        capsule_id: row.try_get("capsule_id")?,
        scope_kind: row.try_get("scope_kind")?,
        scope_user_id: row.try_get("scope_user_id").ok(),
        sequence: row.try_get("sequence")?,
        shared_ciphertext: shared_bytes.as_ref().map(|b| encode_ciphertext(b)),
        overlay_ciphertext: None,
        expires_at: row.try_get("expires_at").ok().flatten(),
        updated_at: row.try_get("updated_at")?,
    })
}

pub async fn get_surface_state_for_user(
    pool: &SqlitePool,
    occupancy: &crate::sessions::OccupancyStore,
    user_id: &str,
    surface_id: &str,
) -> Result<SurfaceStateResponse, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT s.*, v.version AS capsule_version
        FROM bot_surfaces s
        LEFT JOIN bot_capsules c ON c.id = s.capsule_id
        LEFT JOIN bot_capsule_versions v ON v.id = c.active_version_id
        WHERE s.surface_id = ?
          AND (s.expires_at IS NULL OR s.expires_at > CURRENT_TIMESTAMP)
        ORDER BY s.updated_at DESC LIMIT 1
        "#,
    )
    .bind(surface_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("surface_not_found".to_string()))?;
    let bot_id: String = row.try_get("bot_id")?;
    let capsule_id: String = row.try_get("capsule_id")?;
    let scope_kind: String = row.try_get("scope_kind")?;
    let scope_user_id: Option<String> = row.try_get("scope_user_id").ok();
    let room_id: Option<String> = row.try_get("room_id").ok();
    let session_id: Option<String> = row.try_get("session_id").ok();
    match scope_kind.as_str() {
        "user" => {
            if scope_user_id.as_deref() != Some(user_id) {
                return Err(ApiError::Forbidden("surface_not_for_user".to_string()));
            }
            let granted: Option<i64> = sqlx::query_scalar(
                r#"
                SELECT 1 FROM room_bot_grants WHERE bot_id = ? AND status = 'active'
                  AND EXISTS (SELECT 1 FROM room_bot_scopes rs WHERE rs.grant_id = room_bot_grants.id AND rs.scope = 'manage_surfaces')
                LIMIT 1
                "#,
            )
            .bind(&bot_id)
            .fetch_optional(pool)
            .await?;
            if granted.is_none() {
                return Err(ApiError::Forbidden("surface_not_accessible".to_string()));
            }
        }
        "room" | "session" => {
            let rid = room_id
                .as_deref()
                .ok_or_else(|| ApiError::Forbidden("surface_not_accessible".to_string()))?;
            let member: Option<i64> = sqlx::query_scalar(
                "SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?",
            )
            .bind(rid)
            .bind(user_id)
            .fetch_optional(pool)
            .await?;
            if member.is_none() {
                return Err(ApiError::Forbidden("not_a_room_member".to_string()));
            }
            crate::bot::grants::require_capability(pool, &bot_id, rid, "manage_surfaces").await?;
            if scope_kind == "session" {
                let sid = session_id
                    .as_deref()
                    .ok_or_else(|| ApiError::Forbidden("surface_not_accessible".to_string()))?;
                if !occupancy.is_participant(sid, user_id).await {
                    return Err(ApiError::Forbidden("not_a_session_participant".to_string()));
                }
            }
        }
        _ => return Err(ApiError::Forbidden("surface_not_accessible".to_string())),
    }
    let shared: Option<(Vec<u8>, )> = sqlx::query_as(
        "SELECT ciphertext FROM bot_surface_snapshots WHERE bot_id = ? AND surface_id = ? AND recipient_kind = 'shared'",
    )
    .bind(&bot_id)
    .bind(surface_id)
    .fetch_optional(pool)
    .await?;
    let overlay: Option<(Vec<u8>, )> = sqlx::query_as(
        "SELECT ciphertext FROM bot_surface_snapshots WHERE bot_id = ? AND surface_id = ? AND recipient_kind = 'user' AND recipient_user_id = ?",
    )
    .bind(&bot_id)
    .bind(surface_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    Ok(SurfaceStateResponse {
        surface_id: row.try_get("surface_id")?,
        bot_id,
        capsule_id,
        scope_kind,
        scope_user_id,
        sequence: row.try_get("sequence")?,
        shared_ciphertext: shared.map(|(b, )| encode_ciphertext(&b)),
        overlay_ciphertext: overlay.map(|(b, )| encode_ciphertext(&b)),
        expires_at: row.try_get("expires_at").ok().flatten(),
        updated_at: row.try_get("updated_at")?,
    })
}

pub async fn list_room_surfaces(
    pool: &SqlitePool,
    room_id: &str,
) -> Result<Vec<RoomSurfaceView>, ApiError> {
    let rows = sqlx::query(
        r#"
        SELECT s.surface_id, s.bot_id, s.capsule_id, s.scope_kind, s.session_id,
               s.sequence, s.expires_at, s.updated_at
        FROM bot_surfaces s
        JOIN room_bot_grants g ON g.bot_id = s.bot_id AND g.room_id = s.room_id
        WHERE s.room_id = ? AND g.status = 'active'
          AND (s.expires_at IS NULL OR s.expires_at > CURRENT_TIMESTAMP)
        ORDER BY s.surface_id ASC
        "#,
    )
    .bind(room_id)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(RoomSurfaceView {
            surface_id: row.try_get("surface_id")?,
            bot_id: row.try_get("bot_id")?,
            capsule_id: row.try_get("capsule_id")?,
            scope_kind: row.try_get("scope_kind")?,
            session_id: row.try_get("session_id").ok(),
            sequence: row.try_get("sequence")?,
            expires_at: row.try_get("expires_at").ok().flatten(),
            updated_at: row.try_get("updated_at")?,
        });
    }
    Ok(out)
}
