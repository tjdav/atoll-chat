use crate::bot::grants::{load_grant_view, RoomBotGrantView};
use crate::bot::runtime;
use crate::bot::util::{audit, new_id};
use crate::error::ApiError;
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};

pub async fn record_bot_audit(
    pool: &SqlitePool,
    bot_id: Option<&str>,
    capsule_id: Option<&str>,
    actor_id: Option<&str>,
    action: &str,
    metadata: Option<Value>,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO bot_audit_records (id, bot_id, capsule_id, actor_id, action, metadata_json) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(new_id("baudit"))
    .bind(bot_id)
    .bind(capsule_id)
    .bind(actor_id)
    .bind(action)
    .bind(metadata.map(|m| m.to_string()))
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn record_activity(
    pool: &SqlitePool,
    bot_id: &str,
    kind: &str,
    metadata: Value,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO bot_activity_metadata (id, bot_id, kind, metadata_json) VALUES (?, ?, ?, ?)",
    )
    .bind(new_id("act"))
    .bind(bot_id)
    .bind(kind)
    .bind(metadata.to_string())
    .execute(pool)
    .await?;
    Ok(())
}

async fn actor_can_view_bot(
    pool: &SqlitePool,
    bot_id: &str,
    user_id: &str,
    is_admin: bool,
) -> Result<bool, ApiError> {
    if is_admin {
        return Ok(true);
    }
    let owner: Option<String> =
        sqlx::query_scalar("SELECT owner_user_id FROM bot_identities WHERE id = ?")
            .bind(bot_id)
            .fetch_optional(pool)
            .await?;
    if owner.as_deref() == Some(user_id) {
        return Ok(true);
    }
    let operator: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM bot_operator_bindings WHERE bot_id = ? AND user_id = ?",
    )
    .bind(bot_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    Ok(operator.is_some())
}

pub async fn list_activity(
    pool: &SqlitePool,
    bot_id: &str,
    user_id: &str,
    is_admin: bool,
    limit: i64,
) -> Result<Vec<Value>, ApiError> {
    if !actor_can_view_bot(pool, bot_id, user_id, is_admin).await? {
        return Err(ApiError::Forbidden("not_bot_owner_or_operator".to_string()));
    }
    let rows = sqlx::query(
        "SELECT id, kind, metadata_json, created_at FROM bot_activity_metadata WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?",
    )
    .bind(bot_id)
    .bind(limit.clamp(1, 500))
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        let raw: String = row.try_get("metadata_json")?;
        out.push(json!({
            "id": row.try_get::<String, _>("id")?,
            "kind": row.try_get::<String, _>("kind")?,
            "metadata": serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null),
            "createdAt": row.try_get::<DateTime<Utc>, _>("created_at").ok(),
        }));
    }
    Ok(out)
}

pub async fn bot_health(
    pool: &SqlitePool,
    bot_id: &str,
    user_id: &str,
    is_admin: bool,
) -> Result<Value, ApiError> {
    if !actor_can_view_bot(pool, bot_id, user_id, is_admin).await? {
        return Err(ApiError::Forbidden("not_bot_owner_or_operator".to_string()));
    }
    let row = sqlx::query(
        "SELECT b.id, b.status, b.suspended_at, b.disabled_at, b.key_bundle_version, c.active_version_id, c.status AS capsule_status FROM bot_identities b JOIN bot_capsules c ON c.id = b.capsule_id WHERE b.id = ?",
    )
    .bind(bot_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    let event_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_events WHERE bot_id = ?")
        .bind(bot_id)
        .fetch_one(pool)
        .await?;
    let last_event_at: Option<DateTime<Utc>> =
        sqlx::query_scalar("SELECT MAX(created_at) FROM bot_events WHERE bot_id = ?")
            .bind(bot_id)
            .fetch_one(pool)
            .await?;
    let last_error_at: Option<DateTime<Utc>> = sqlx::query_scalar(
        "SELECT MAX(created_at) FROM bot_activity_metadata WHERE bot_id = ? AND kind IN ('error', 'dead_letter')",
    )
    .bind(bot_id)
    .fetch_one(pool)
    .await?;
    let health_row = sqlx::query(
        "SELECT consecutive_failures, last_failure_at, last_success_at FROM bot_runtime_health WHERE bot_id = ?",
    )
    .bind(bot_id)
    .fetch_optional(pool)
    .await?;
    let dead_letter_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_failures WHERE bot_id = ? AND status = 'dead_letter'",
    )
    .bind(bot_id)
    .fetch_one(pool)
    .await?;
    let command_counts = sqlx::query(
        "SELECT state, COUNT(*) AS cnt FROM bot_commands WHERE bot_id = ? GROUP BY state",
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    let mut commands = serde_json::Map::new();
    for crow in command_counts {
        let state: String = crow.try_get("state")?;
        let cnt: i64 = crow.try_get("cnt")?;
        commands.insert(state, json!(cnt));
    }
    let mls_memberships = crate::bot::mls::list_memberships_for_bot(pool, bot_id).await?;
    let mls_failure_count: u64 = mls_memberships
        .iter()
        .map(|m| m.failure_count as u64)
        .sum();
    Ok(json!({
        "botId": bot_id,
        "status": row.try_get::<String, _>("status")?,
        "capsuleStatus": row.try_get::<String, _>("capsule_status")?,
        "activeVersionId": row.try_get::<Option<String>, _>("active_version_id").ok().flatten(),
        "keyBundleVersion": row.try_get::<i64, _>("key_bundle_version").ok(),
        "suspendedAt": row.try_get::<Option<DateTime<Utc>>, _>("suspended_at").ok().flatten(),
        "disabledAt": row.try_get::<Option<DateTime<Utc>>, _>("disabled_at").ok().flatten(),
        "eventCount": event_count,
        "lastEventAt": last_event_at,
        "lastErrorAt": last_error_at,
        "consecutiveFailures": health_row
            .as_ref()
            .and_then(|r| r.try_get::<i64, _>("consecutive_failures").ok())
            .unwrap_or(0),
        "deadLetterCount": dead_letter_count,
        "lastFailureAt": health_row
            .as_ref()
            .and_then(|r| r.try_get::<Option<DateTime<Utc>>, _>("last_failure_at").ok().flatten()),
        "lastSuccessAt": health_row
            .as_ref()
            .and_then(|r| r.try_get::<Option<DateTime<Utc>>, _>("last_success_at").ok().flatten()),
        "commandStates": Value::Object(commands),
        "mlsClientId": crate::bot::mls::bot_client_id(bot_id),
        "mlsMemberships": mls_memberships,
        "mlsFailureCount": mls_failure_count
    }))
}

pub async fn auto_suspend_bot(
    pool: &SqlitePool,
    bot_id: &str,
    reason: &str,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE bot_identities SET status = 'suspended', suspended_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'active'",
    )
    .bind(bot_id)
    .execute(pool)
    .await?;
    record_bot_audit(
        pool,
        Some(bot_id),
        None,
        None,
        "bot.auto_suspend",
        Some(json!({ "reason": reason })),
    )
    .await?;
    record_activity(pool, bot_id, "auto_suspend", json!({ "reason": reason })).await?;
    Ok(())
}

pub async fn owner_resume_bot(
    state: &crate::AppState,
    actor_id: &str,
    bot_id: &str,
) -> Result<Value, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT b.owner_user_id, b.status, b.capsule_id, c.status AS capsule_status, c.active_version_id
        FROM bot_identities b
        JOIN bot_capsules c ON c.id = b.capsule_id
        WHERE b.id = ?
        "#,
    )
    .bind(bot_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    let owner_user_id: String = row.try_get("owner_user_id")?;
    if owner_user_id != actor_id {
        return Err(ApiError::Forbidden("not_bot_owner".to_string()));
    }
    let status: String = row.try_get("status")?;
    let capsule_id: String = row.try_get("capsule_id")?;
    let capsule_status: String = row.try_get("capsule_status")?;
    if matches!(status.as_str(), "disabled" | "deleted")
        || matches!(capsule_status.as_str(), "disabled" | "deleted")
    {
        return Err(ApiError::Conflict("bot_disabled".to_string()));
    }
    if status != "suspended" {
        return Ok(json!({ "botId": bot_id, "status": status }));
    }
    let active_version: Option<String> = row.try_get("active_version_id").ok().flatten();
    let next_status = if active_version.is_some() { "active" } else { "pending" };
    sqlx::query(
        "UPDATE bot_identities SET status = ?, suspended_at = NULL WHERE id = ?",
    )
    .bind(next_status)
    .bind(bot_id)
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "UPDATE bot_capsules SET status = 'active', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'suspended'",
    )
    .bind(&capsule_id)
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "UPDATE bot_runtime_health SET consecutive_failures = 0, updated_at = CURRENT_TIMESTAMP WHERE bot_id = ?",
    )
    .bind(bot_id)
    .execute(&state.pool)
    .await?;
    audit(
        &state.pool,
        Some(actor_id),
        "bot.resume",
        "bot",
        Some(bot_id),
        None,
    )
    .await?;
    record_bot_audit(
        &state.pool,
        Some(bot_id),
        Some(&capsule_id),
        Some(actor_id),
        "owner.resume",
        None,
    )
    .await?;
    record_activity(&state.pool, bot_id, "resumed", json!({ "actorId": actor_id })).await?;
    Ok(json!({ "botId": bot_id, "status": next_status }))
}

pub async fn admin_list_bots(pool: &SqlitePool) -> Result<Vec<Value>, ApiError> {
    let rows = sqlx::query(
        r#"
        SELECT b.id, b.capsule_id, b.owner_user_id, b.display_name, b.handle, b.status,
               b.key_bundle_version, b.created_at, b.activated_at, b.disabled_at, b.suspended_at,
               c.status AS capsule_status, c.active_version_id
        FROM bot_identities b
        JOIN bot_capsules c ON c.id = b.capsule_id
        ORDER BY b.created_at DESC
        "#,
    )
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(json!({
            "botId": row.try_get::<String, _>("id")?,
            "capsuleId": row.try_get::<String, _>("capsule_id")?,
            "ownerUserId": row.try_get::<String, _>("owner_user_id")?,
            "displayName": row.try_get::<String, _>("display_name")?,
            "handle": row.try_get::<String, _>("handle")?,
            "status": row.try_get::<String, _>("status")?,
            "capsuleStatus": row.try_get::<String, _>("capsule_status")?,
            "activeVersionId": row.try_get::<Option<String>, _>("active_version_id").ok().flatten(),
            "keyBundleVersion": row.try_get::<i64, _>("key_bundle_version").ok(),
            "createdAt": row.try_get::<DateTime<Utc>, _>("created_at").ok(),
            "activatedAt": row.try_get::<Option<DateTime<Utc>>, _>("activated_at").ok().flatten(),
            "disabledAt": row.try_get::<Option<DateTime<Utc>>, _>("disabled_at").ok().flatten(),
            "suspendedAt": row.try_get::<Option<DateTime<Utc>>, _>("suspended_at").ok().flatten(),
        }));
    }
    Ok(out)
}

pub async fn admin_bot_metadata(pool: &SqlitePool, bot_id: &str) -> Result<Value, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT b.id, b.capsule_id, b.owner_user_id, b.display_name, b.handle, b.status,
               b.key_bundle_version, b.created_at, b.activated_at, b.disabled_at, b.suspended_at,
               b.deleted_at, c.name AS capsule_name, c.handle AS capsule_handle,
               c.status AS capsule_status, c.active_version_id, c.visibility
        FROM bot_identities b
        JOIN bot_capsules c ON c.id = b.capsule_id
        WHERE b.id = ?
        "#,
    )
    .bind(bot_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    let keys = sqlx::query(
        "SELECT version, bot_identity_pubkey, bot_command_pubkey, active, created_at, rotated_at FROM bot_key_bundles WHERE bot_id = ? ORDER BY version ASC",
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    let mut key_meta = Vec::new();
    for k in keys {
        key_meta.push(json!({
            "version": k.try_get::<i64, _>("version")?,
            "botIdentityPubkey": k.try_get::<String, _>("bot_identity_pubkey")?,
            "botCommandPubkey": k.try_get::<String, _>("bot_command_pubkey")?,
            "active": k.try_get::<i64, _>("active").unwrap_or(0) == 1,
            "createdAt": k.try_get::<DateTime<Utc>, _>("created_at").ok(),
            "rotatedAt": k.try_get::<Option<DateTime<Utc>>, _>("rotated_at").ok().flatten(),
        }));
    }
    let grants: Vec<RoomBotGrantView> = {
        let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM room_bot_grants WHERE bot_id = ?")
            .bind(bot_id)
            .fetch_all(pool)
            .await?;
        let mut out = Vec::new();
        for id in ids {
            out.push(load_grant_view(pool, &id).await?);
        }
        out
    };
    let audit_rows = sqlx::query(
        "SELECT id, actor_id, action, metadata_json, created_at FROM bot_audit_records WHERE bot_id = ? ORDER BY created_at DESC LIMIT 50",
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    let mut audit_meta = Vec::new();
    for a in audit_rows {
        let metadata: Option<String> = a.try_get("metadata_json").ok().flatten();
        audit_meta.push(json!({
            "id": a.try_get::<String, _>("id")?,
            "actorId": a.try_get::<Option<String>, _>("actor_id").ok().flatten(),
            "action": a.try_get::<String, _>("action")?,
            "metadata": metadata.and_then(|m| serde_json::from_str::<Value>(&m).ok()),
            "createdAt": a.try_get::<DateTime<Utc>, _>("created_at").ok(),
        }));
    }
    Ok(json!({
        "botId": row.try_get::<String, _>("id")?,
        "capsuleId": row.try_get::<String, _>("capsule_id")?,
        "ownerUserId": row.try_get::<String, _>("owner_user_id")?,
        "displayName": row.try_get::<String, _>("display_name")?,
        "handle": row.try_get::<String, _>("handle")?,
        "status": row.try_get::<String, _>("status")?,
        "capsuleName": row.try_get::<String, _>("capsule_name")?,
        "capsuleHandle": row.try_get::<String, _>("capsule_handle")?,
        "capsuleStatus": row.try_get::<String, _>("capsule_status")?,
        "activeVersionId": row.try_get::<Option<String>, _>("active_version_id").ok().flatten(),
        "visibility": row.try_get::<String, _>("visibility")?,
        "keyBundles": key_meta,
        "grants": grants,
        "auditRecords": audit_meta,
    }))
}

pub async fn admin_disable_bot(
    state: &crate::AppState,
    actor_id: &str,
    bot_id: &str,
    reason: Option<String>,
) -> Result<(), ApiError> {
    let capsule_id: Option<String> =
        sqlx::query_scalar("SELECT capsule_id FROM bot_identities WHERE id = ?")
            .bind(bot_id)
            .fetch_optional(&state.pool)
            .await?;
    let capsule_id = capsule_id.ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    sqlx::query(
        "UPDATE bot_identities SET status = 'disabled', disabled_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(bot_id)
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "UPDATE bot_capsules SET status = 'disabled', disabled_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(&capsule_id)
    .execute(&state.pool)
    .await?;
    audit(
        &state.pool,
        Some(actor_id),
        "bot.admin.disable",
        "bot",
        Some(bot_id),
        Some(json!({ "reason": reason })),
    )
    .await?;
    record_bot_audit(
        &state.pool,
        Some(bot_id),
        Some(&capsule_id),
        Some(actor_id),
        "admin.disable",
        Some(json!({ "reason": reason })),
    )
    .await?;
    Ok(())
}

pub async fn admin_enable_bot(
    state: &crate::AppState,
    actor_id: &str,
    bot_id: &str,
) -> Result<(), ApiError> {
    let row = sqlx::query(
        "SELECT b.capsule_id, c.active_version_id FROM bot_identities b JOIN bot_capsules c ON c.id = b.capsule_id WHERE b.id = ?",
    )
    .bind(bot_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    let capsule_id: String = row.try_get("capsule_id")?;
    let active_version: Option<String> = row.try_get("active_version_id").ok().flatten();
    let bot_status = if active_version.is_some() { "active" } else { "pending" };
    let capsule_status = if active_version.is_some() { "active" } else { "provisioning" };
    sqlx::query(
        "UPDATE bot_identities SET status = ?, disabled_at = NULL, suspended_at = NULL WHERE id = ?",
    )
    .bind(bot_status)
    .bind(bot_id)
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "UPDATE bot_capsules SET status = ?, disabled_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(capsule_status)
    .bind(&capsule_id)
    .execute(&state.pool)
    .await?;
    let _ = sqlx::query(
        "UPDATE bot_runtime_health SET consecutive_failures = 0, updated_at = CURRENT_TIMESTAMP WHERE bot_id = ?",
    )
    .bind(bot_id)
    .execute(&state.pool)
    .await;
    audit(
        &state.pool,
        Some(actor_id),
        "bot.admin.enable",
        "bot",
        Some(bot_id),
        None,
    )
    .await?;
    record_bot_audit(
        &state.pool,
        Some(bot_id),
        Some(&capsule_id),
        Some(actor_id),
        "admin.enable",
        None,
    )
    .await?;
    Ok(())
}

pub async fn admin_suspend_bot(
    state: &crate::AppState,
    actor_id: &str,
    bot_id: &str,
    reason: Option<String>,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE bot_identities SET status = 'suspended', suspended_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(bot_id)
    .execute(&state.pool)
    .await?;
    audit(
        &state.pool,
        Some(actor_id),
        "bot.admin.suspend",
        "bot",
        Some(bot_id),
        Some(json!({ "reason": reason })),
    )
    .await?;
    record_bot_audit(
        &state.pool,
        Some(bot_id),
        None,
        Some(actor_id),
        "admin.suspend",
        Some(json!({ "reason": reason })),
    )
    .await?;
    Ok(())
}

pub async fn admin_revoke_bot(
    state: &crate::AppState,
    actor_id: &str,
    bot_id: &str,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE bot_credentials SET revoked_at = CURRENT_TIMESTAMP WHERE bot_id = ? AND revoked_at IS NULL",
    )
    .bind(bot_id)
    .execute(&state.pool)
    .await?;
    let runtime_id: Option<String> =
        sqlx::query_scalar("SELECT runtime_id FROM runtime_assignments WHERE bot_id = ? LIMIT 1")
            .bind(bot_id)
            .fetch_optional(&state.pool)
            .await?;
    sqlx::query("DELETE FROM runtime_assignments WHERE bot_id = ?")
        .bind(bot_id)
        .execute(&state.pool)
        .await?;
    if let Some(rt) = runtime_id {
        let _ = runtime::create_job(
            &state.pool,
            &rt,
            Some(bot_id),
            None,
            "runtime.revoke_bot",
            json!({ "botId": bot_id, "reason": "admin_revoke" }),
        )
        .await;
    }
    sqlx::query(
        "UPDATE bot_identities SET status = 'disabled', disabled_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(bot_id)
    .execute(&state.pool)
    .await?;
    audit(
        &state.pool,
        Some(actor_id),
        "bot.admin.revoke",
        "bot",
        Some(bot_id),
        None,
    )
    .await?;
    record_bot_audit(
        &state.pool,
        Some(bot_id),
        None,
        Some(actor_id),
        "admin.revoke",
        None,
    )
    .await?;
    Ok(())
}

pub async fn admin_remove_bot(
    state: &crate::AppState,
    actor_id: &str,
    bot_id: &str,
) -> Result<(), ApiError> {
    let capsule_id: Option<String> =
        sqlx::query_scalar("SELECT capsule_id FROM bot_identities WHERE id = ?")
            .bind(bot_id)
            .fetch_optional(&state.pool)
            .await?;
    let capsule_id = capsule_id.ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    let runtime_id: Option<String> =
        sqlx::query_scalar("SELECT runtime_id FROM runtime_assignments WHERE bot_id = ? LIMIT 1")
            .bind(bot_id)
            .fetch_optional(&state.pool)
            .await?;
    record_bot_audit(
        &state.pool,
        None,
        None,
        Some(actor_id),
        "admin.remove",
        Some(json!({ "botId": bot_id, "capsuleId": capsule_id })),
    )
    .await?;
    sqlx::query("DELETE FROM bot_capsules WHERE id = ?")
        .bind(&capsule_id)
        .execute(&state.pool)
        .await?;
    if let Some(rt) = runtime_id {
        // The bot identity (and any bot-bound job) is gone; enqueue an
        // unbound revoke job so the runtime wipes the bot's encrypted DB/key.
        let _ = runtime::create_job(
            &state.pool,
            &rt,
            None,
            None,
            "runtime.revoke_bot",
            json!({ "botId": bot_id, "reason": "admin_remove" }),
        )
        .await;
    }
    audit(
        &state.pool,
        Some(actor_id),
        "bot.admin.remove",
        "bot",
        Some(bot_id),
        Some(json!({ "capsuleId": capsule_id })),
    )
    .await?;
    Ok(())
}

pub async fn set_kill_switch(
    state: &crate::AppState,
    actor_id: &str,
    disabled: bool,
) -> Result<Value, ApiError> {
    sqlx::query(
        "UPDATE bot_kill_switch SET disabled = ?, updated_at = CURRENT_TIMESTAMP, updated_by = ? WHERE id = 1",
    )
    .bind(if disabled { 1 } else { 0 })
    .bind(actor_id)
    .execute(&state.pool)
    .await?;
    audit(
        &state.pool,
        Some(actor_id),
        "bot.admin.kill_switch",
        "instance",
        None,
        Some(json!({ "disabled": disabled })),
    )
    .await?;
    Ok(json!({ "disabled": disabled }))
}

pub async fn kill_switch_status(pool: &SqlitePool) -> Result<bool, ApiError> {
    let disabled: Option<i64> = sqlx::query_scalar("SELECT disabled FROM bot_kill_switch WHERE id = 1")
        .fetch_optional(pool)
        .await?;
    Ok(disabled.unwrap_or(0) == 1)
}
