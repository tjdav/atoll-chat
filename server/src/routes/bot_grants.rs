use crate::auth::AuthUser;
use crate::bot::events::{actor_user, append_event, event_context};
use crate::bot::grants::{
    active_grant_scopes, closure, derive_mode, load_grant_view, queue_mls_trigger,
    replace_declined_capabilities, replace_grant_scopes, version_capabilities,
    RoomBotGrantView,
};
use crate::bot::util::{audit, ensure_bots_enabled, new_id, require_room_role};
use crate::error::{ApiError, ErrorResponse};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use sqlx::Row;
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct GrantBotRequest {
    pub capsule_id: String,
    pub version: Option<String>,
    pub scopes: Vec<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PatchGrantRequest {
    pub scopes: Vec<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ReapproveRequest {
    pub scopes: Option<Vec<String>>,
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{room_id}/bots",
    tag = "Bot Grants",
    params(("room_id" = String, Path, description = "Room ID")),
    responses(
        (status = 200, description = "Installed bots", body = Vec<RoomBotGrantView>),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_room_bots(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
) -> Result<Json<Vec<RoomBotGrantView>>, ApiError> {
    require_room_role(
        &state.pool,
        &room_id,
        &auth.user_id,
        &["owner", "admin", "moderator", "member"],
    )
    .await?;
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM room_bot_grants WHERE room_id = ? AND status != 'revoked' ORDER BY created_at ASC",
    )
    .bind(&room_id)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::new();
    for id in ids {
        out.push(load_grant_view(&state.pool, &id).await?);
    }
    Ok(Json(out))
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{room_id}/bots",
    tag = "Bot Grants",
    params(("room_id" = String, Path, description = "Room ID")),
    request_body = GrantBotRequest,
    responses(
        (status = 201, description = "Grant created", body = RoomBotGrantView),
        (status = 400, description = "Invalid scopes/capabilities", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Capsule not found", body = ErrorResponse),
        (status = 409, description = "Capsule not active or already granted", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn grant_bot(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
    Json(req): Json<GrantBotRequest>,
) -> Result<(StatusCode, Json<RoomBotGrantView>), ApiError> {
    ensure_bots_enabled(&state).await?;
    let actor_role = require_room_role(&state.pool, &room_id, &auth.user_id, &["owner", "admin"]).await?;
    let max_bots = state.config.bot.max_bots_per_room;
    let current_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM room_bot_grants WHERE room_id = ? AND status = 'active'",
    )
    .bind(&room_id)
    .fetch_one(&state.pool)
    .await?;
    if current_count >= max_bots as i64 {
        return Err(ApiError::Conflict("room_bot_limit_reached".to_string()));
    }
    let cap_row = sqlx::query(
        r#"
        SELECT c.id, c.status, c.active_version_id, b.id AS bot_id, b.status AS bot_status
        FROM bot_capsules c
        JOIN bot_identities b ON b.capsule_id = c.id
        WHERE c.id = ?
        "#,
    )
    .bind(&req.capsule_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("capsule_not_found".to_string()))?;
    let capsule_status: String = cap_row.try_get("status")?;
    let active_version_id: Option<String> = cap_row.try_get("active_version_id")?;
    let bot_id: String = cap_row.try_get("bot_id")?;
    let bot_status: String = cap_row.try_get("bot_status")?;
    if capsule_status != "active" || active_version_id.is_none() || bot_status != "active" {
        return Err(ApiError::Conflict("capsule_not_active".to_string()));
    }
    let version_id = if let Some(ref v) = req.version {
        let id: Option<String> = sqlx::query_scalar(
            "SELECT id FROM bot_capsule_versions WHERE capsule_id = ? AND version = ?",
        )
        .bind(&req.capsule_id)
        .bind(v)
        .fetch_optional(&state.pool)
        .await?;
        id.ok_or_else(|| ApiError::NotFound("capsule_version_not_found".to_string()))?
    } else {
        active_version_id.unwrap()
    };
    let ceiling = version_capabilities(&state.pool, &version_id).await?;
    let scopes = closure(&req.scopes)?;
    if scopes.iter().any(|c| !ceiling.contains(c)) {
        return Err(ApiError::BadRequest("capability_exceeds_capsule_ceiling".to_string()));
    }
    let existing_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM room_bot_grants WHERE room_id = ? AND bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_optional(&state.pool)
    .await?;
    let grant_id = if let Some(ref id) = existing_id {
        let status: String =
            sqlx::query_scalar("SELECT status FROM room_bot_grants WHERE id = ?")
                .bind(id)
                .fetch_one(&state.pool)
                .await?;
        if status == "active" {
            return Err(ApiError::Conflict("bot_already_granted".to_string()));
        }
        sqlx::query(
            "UPDATE room_bot_grants SET version_id = ?, requested_by = ?, granted_by = ?, status = 'active', granted_at = CURRENT_TIMESTAMP, revoked_at = NULL, revoke_grace_until = NULL WHERE id = ?",
        )
        .bind(&version_id)
        .bind(&auth.user_id)
        .bind(&auth.user_id)
        .bind(id)
        .execute(&state.pool)
        .await?;
        id.clone()
    } else {
        let id = new_id("grant");
        sqlx::query(
            r#"
            INSERT INTO room_bot_grants
                (id, room_id, bot_id, capsule_id, version_id, requested_by, granted_by, status, granted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'active', CURRENT_TIMESTAMP)
            "#,
        )
        .bind(&id)
        .bind(&room_id)
        .bind(&bot_id)
        .bind(&req.capsule_id)
        .bind(&version_id)
        .bind(&auth.user_id)
        .bind(&auth.user_id)
        .execute(&state.pool)
        .await?;
        id
    };
    replace_grant_scopes(&state.pool, &grant_id, &scopes).await?;
    replace_declined_capabilities(&state.pool, &grant_id, &ceiling, &scopes).await?;
    if scopes.iter().any(|c| c == "read_content") {
        queue_mls_trigger(&state.pool, &room_id, &bot_id, "add").await?;
    }
    if state.config.bot.mls_content_enabled {
        crate::bot::mls::reconcile_room_bot(&state.pool, &room_id, &bot_id).await?;
    }
    let ctx = event_context(
        actor_user(&auth.user_id, vec![actor_role], vec![]),
        &room_id,
        None,
        None,
        None,
        None,
        None,
    );
    append_event(
        &state.pool,
        &state.bot_signing_key,
        &bot_id,
        "bot.grant_added",
        ctx,
        json!({ "roomId": room_id, "scopes": scopes, "versionId": version_id }),
    )
    .await?;
    audit(
        &state.pool,
        Some(&auth.user_id),
        "bot.grant.add",
        "bot_grant",
        Some(&grant_id),
        Some(json!({ "roomId": room_id, "botId": bot_id, "scopes": scopes })),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(load_grant_view(&state.pool, &grant_id).await?)))
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{room_id}/bots/{bot_id}",
    tag = "Bot Grants",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("bot_id" = String, Path, description = "Bot ID")
    ),
    responses(
        (status = 200, description = "Grant detail", body = RoomBotGrantView),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_grant(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, bot_id)): Path<(String, String)>,
) -> Result<Json<RoomBotGrantView>, ApiError> {
    require_room_role(
        &state.pool,
        &room_id,
        &auth.user_id,
        &["owner", "admin", "moderator", "member"],
    )
    .await?;
    let id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM room_bot_grants WHERE room_id = ? AND bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_optional(&state.pool)
    .await?;
    let id = id.ok_or_else(|| ApiError::NotFound("grant_not_found".to_string()))?;
    Ok(Json(load_grant_view(&state.pool, &id).await?))
}

#[utoipa::path(
    patch,
    path = "/api/v1/rooms/{room_id}/bots/{bot_id}",
    tag = "Bot Grants",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("bot_id" = String, Path, description = "Bot ID")
    ),
    request_body = PatchGrantRequest,
    responses(
        (status = 200, description = "Updated grant", body = RoomBotGrantView),
        (status = 400, description = "Invalid scopes", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn patch_grant(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, bot_id)): Path<(String, String)>,
    Json(req): Json<PatchGrantRequest>,
) -> Result<Json<RoomBotGrantView>, ApiError> {
    let actor_role = require_room_role(&state.pool, &room_id, &auth.user_id, &["owner", "admin"]).await?;
    let row = sqlx::query(
        "SELECT g.id, g.capsule_id, g.version_id, c.active_version_id FROM room_bot_grants g JOIN bot_capsules c ON c.id = g.capsule_id WHERE g.room_id = ? AND g.bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("grant_not_found".to_string()))?;
    let grant_id: String = row.try_get("id")?;
    let version_id: Option<String> = row.try_get("version_id")?;
    let active_version_id: Option<String> = row.try_get("active_version_id")?;
    let ceiling = version_capabilities(
        &state.pool,
        &active_version_id
            .clone()
            .or(version_id.clone())
            .ok_or_else(|| ApiError::Conflict("no_active_version".to_string()))?,
    )
    .await?;
    let old_scopes = active_grant_scopes(&state.pool, &bot_id, &room_id)
        .await?
        .unwrap_or_default();
    let scopes = closure(&req.scopes)?;
    if scopes.iter().any(|c| !ceiling.contains(c)) {
        return Err(ApiError::BadRequest("capability_exceeds_capsule_ceiling".to_string()));
    }
    replace_grant_scopes(&state.pool, &grant_id, &scopes).await?;
    replace_declined_capabilities(&state.pool, &grant_id, &ceiling, &scopes).await?;
    let had_content = old_scopes.iter().any(|c| c == "read_content");
    let has_content = scopes.iter().any(|c| c == "read_content");
    if has_content && !had_content {
        queue_mls_trigger(&state.pool, &room_id, &bot_id, "add").await?;
    } else if had_content && !has_content {
        queue_mls_trigger(&state.pool, &room_id, &bot_id, "remove").await?;
    }
    if state.config.bot.mls_content_enabled {
        crate::bot::mls::reconcile_room_bot(&state.pool, &room_id, &bot_id).await?;
    }
    let new_caps = version_capabilities(
        &state.pool,
        &row.try_get::<Option<String>, _>("active_version_id")?.unwrap_or_default(),
    )
    .await
    .unwrap_or_default();
    let covers_all = new_caps.iter().all(|c| scopes.contains(c));
    let status: String = sqlx::query_scalar("SELECT status FROM room_bot_grants WHERE id = ?")
        .bind(&grant_id)
        .fetch_one(&state.pool)
        .await?;
    if status == "upgrade_pending" && covers_all {
        sqlx::query("UPDATE room_bot_grants SET status = 'active', version_id = ? WHERE id = ?")
            .bind(&active_version_id)
            .bind(&grant_id)
            .execute(&state.pool)
            .await?;
    }
    let ctx = event_context(
        actor_user(&auth.user_id, vec![actor_role], vec![]),
        &room_id,
        None,
        None,
        None,
        None,
        None,
    );
    append_event(
        &state.pool,
        &state.bot_signing_key,
        &bot_id,
        "bot.grant_updated",
        ctx,
        json!({ "roomId": room_id, "scopes": scopes }),
    )
    .await?;
    Ok(Json(load_grant_view(&state.pool, &grant_id).await?))
}

#[utoipa::path(
    delete,
    path = "/api/v1/rooms/{room_id}/bots/{bot_id}",
    tag = "Bot Grants",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("bot_id" = String, Path, description = "Bot ID")
    ),
    responses(
        (status = 204, description = "Grant revoked"),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn revoke_grant(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, bot_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let actor_role = require_room_role(&state.pool, &room_id, &auth.user_id, &["owner", "admin"]).await?;
    let grant_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM room_bot_grants WHERE room_id = ? AND bot_id = ? AND status != 'revoked'",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_optional(&state.pool)
    .await?;
    let grant_id = grant_id.ok_or_else(|| ApiError::NotFound("grant_not_found".to_string()))?;
    let grace_days = state.config.bot.state_revoke_grace_days as i64;
    let grace_until = Utc::now() + chrono::Duration::days(grace_days);
    sqlx::query(
        "UPDATE room_bot_grants SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP, revoke_grace_until = ? WHERE id = ?",
    )
    .bind(grace_until)
    .bind(&grant_id)
    .execute(&state.pool)
    .await?;
    // Schedule cleanup metadata when grace expires (cleanup job may purge later).
    let _ = sqlx::query(
        "UPDATE bot_state SET expires_at = COALESCE(expires_at, ?) WHERE bot_id = ? AND scope_kind = 'room' AND scope_key = ?",
    )
    .bind(grace_until)
    .bind(&bot_id)
    .bind(&room_id)
    .execute(&state.pool)
    .await;
    queue_mls_trigger(&state.pool, &room_id, &bot_id, "remove").await?;
    if state.config.bot.mls_content_enabled {
        crate::bot::mls::reconcile_room_bot(&state.pool, &room_id, &bot_id).await?;
    }
    let ctx = event_context(
        actor_user(&auth.user_id, vec![actor_role], vec![]),
        &room_id,
        None,
        None,
        None,
        None,
        None,
    );
    append_event(
        &state.pool,
        &state.bot_signing_key,
        &bot_id,
        "bot.grant_revoked",
        ctx,
        json!({ "roomId": room_id, "revokeGraceUntil": grace_until }),
    )
    .await?;
    audit(
        &state.pool,
        Some(&auth.user_id),
        "bot.grant.revoke",
        "bot_grant",
        Some(&grant_id),
        Some(json!({ "roomId": room_id, "botId": bot_id })),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/rooms/{room_id}/bots/{bot_id}/reapprove",
    tag = "Bot Grants",
    params(
        ("room_id" = String, Path, description = "Room ID"),
        ("bot_id" = String, Path, description = "Bot ID")
    ),
    request_body = ReapproveRequest,
    responses(
        (status = 200, description = "Reapproved grant", body = RoomBotGrantView),
        (status = 400, description = "Invalid scopes", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn reapprove_grant(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((room_id, bot_id)): Path<(String, String)>,
    Json(req): Json<ReapproveRequest>,
) -> Result<Json<RoomBotGrantView>, ApiError> {
    let actor_role = require_room_role(&state.pool, &room_id, &auth.user_id, &["owner", "admin"]).await?;
    let row = sqlx::query(
        "SELECT g.id, g.capsule_id, c.active_version_id FROM room_bot_grants g JOIN bot_capsules c ON c.id = g.capsule_id WHERE g.room_id = ? AND g.bot_id = ? AND g.status != 'revoked'",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("grant_not_found".to_string()))?;
    let grant_id: String = row.try_get("id")?;
    let version_id: Option<String> = row.try_get("active_version_id")?;
    let version_id = version_id.ok_or_else(|| ApiError::Conflict("capsule_no_active_version".to_string()))?;
    let ceiling = version_capabilities(&state.pool, &version_id).await?;
    let current = active_grant_scopes(&state.pool, &bot_id, &room_id)
        .await?
        .unwrap_or_default();
    let requested = req.scopes.unwrap_or_else(|| {
        let mut merged = current.clone();
        for c in &ceiling {
            if !merged.contains(c) {
                merged.push(c.clone());
            }
        }
        merged
    });
    let scopes = closure(&requested)?;
    if scopes.iter().any(|c| !ceiling.contains(c)) {
        return Err(ApiError::BadRequest("capability_exceeds_capsule_ceiling".to_string()));
    }
    replace_grant_scopes(&state.pool, &grant_id, &scopes).await?;
    replace_declined_capabilities(&state.pool, &grant_id, &ceiling, &scopes).await?;
    sqlx::query("UPDATE room_bot_grants SET status = 'active', version_id = ?, granted_by = ?, granted_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(&version_id)
        .bind(&auth.user_id)
        .bind(&grant_id)
        .execute(&state.pool)
        .await?;
    if scopes.iter().any(|c| c == "read_content") {
        queue_mls_trigger(&state.pool, &room_id, &bot_id, "add").await?;
    }
    if state.config.bot.mls_content_enabled {
        crate::bot::mls::reconcile_room_bot(&state.pool, &room_id, &bot_id).await?;
    }
    let ctx = event_context(
        actor_user(&auth.user_id, vec![actor_role], vec![]),
        &room_id,
        None,
        None,
        None,
        None,
        None,
    );
    append_event(
        &state.pool,
        &state.bot_signing_key,
        &bot_id,
        "bot.grant_updated",
        ctx,
        json!({ "roomId": room_id, "scopes": scopes, "versionId": version_id, "reapproved": true }),
    )
    .await?;
    Ok(Json(load_grant_view(&state.pool, &grant_id).await?))
}

/// Public metadata view of installed bots includes derived mode.
pub fn grant_mode(grant: &RoomBotGrantView) -> &'static str {
    derive_mode(&grant.scopes)
}
