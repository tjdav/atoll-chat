use crate::bot::events::{append_event, event_context, actor_user, origin_capsule};
use crate::bot::grants::require_capability;
use crate::bot::util::{
    allocate_bot_sync_event, ensure_bots_enabled, new_id, parse_json, require_room_member,
};
use crate::error::ApiError;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct InvokeCommandRequest {
    pub bot_id: String,
    /// Encrypted command-payload envelope (base64url or standard base64).
    pub ciphertext: String,
    pub request_id: Option<String>,
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub origin: Option<InvokeOrigin>,
    #[serde(default)]
    pub locale: Option<String>,
    #[serde(default)]
    pub timezone: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct InvokeOrigin {
    pub kind: Option<String>,
    pub capsule_id: Option<String>,
    pub capsule_version: Option<String>,
    pub surface_id: Option<String>,
    pub action: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CommandView {
    pub command_id: String,
    pub bot_id: String,
    pub room_id: String,
    pub sender_user_id: String,
    pub sender_client_id: String,
    pub action: String,
    pub request_id: Option<String>,
    pub state: String,
    pub created_at: DateTime<Utc>,
    pub delivered_at: Option<DateTime<Utc>>,
    pub acked_at: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
    pub result_type: Option<String>,
    pub result_at: Option<DateTime<Utc>>,
    pub result_expires_at: Option<DateTime<Utc>>,
    pub result_acked_at: Option<DateTime<Utc>>,
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ciphertext: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_ciphertext: Option<String>,
}

pub fn decode_ciphertext(input: &str) -> Result<Vec<u8>, ApiError> {
    use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
    STANDARD
        .decode(input)
        .or_else(|_| STANDARD_NO_PAD.decode(input))
        .or_else(|_| URL_SAFE.decode(input))
        .or_else(|_| URL_SAFE_NO_PAD.decode(input))
        .map_err(|_| ApiError::BadRequest("invalid_ciphertext_base64".to_string()))
}

pub fn encode_ciphertext(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

async fn command_row_to_view(
    row: &sqlx::sqlite::SqliteRow,
    include_ciphertext: bool,
    include_result: bool,
) -> Result<CommandView, ApiError> {
    let ciphertext: Vec<u8> = row.try_get("ciphertext")?;
    let result_ct: Option<Vec<u8>> = row.try_get("result_ciphertext").ok();
    Ok(CommandView {
        command_id: row.try_get("id")?,
        bot_id: row.try_get("bot_id")?,
        room_id: row.try_get("room_id")?,
        sender_user_id: row.try_get("sender_user_id")?,
        sender_client_id: row.try_get("sender_client_id")?,
        action: row.try_get("action")?,
        request_id: row.try_get("request_id").ok(),
        state: row.try_get("state")?,
        created_at: row.try_get("created_at")?,
        delivered_at: row.try_get("delivered_at").ok().flatten(),
        acked_at: row.try_get("acked_at").ok().flatten(),
        completed_at: row.try_get("completed_at").ok().flatten(),
        expires_at: row.try_get("expires_at").ok().flatten(),
        result_type: row.try_get("result_type").ok().flatten(),
        result_at: row.try_get("result_at").ok().flatten(),
        result_expires_at: row.try_get("result_expires_at").ok().flatten(),
        result_acked_at: row.try_get("result_acked_at").ok().flatten(),
        error_code: row.try_get("error_code").ok().flatten(),
        ciphertext: include_ciphertext.then(|| encode_ciphertext(&ciphertext)),
        result_ciphertext: if include_result {
            result_ct.as_ref().map(|b| encode_ciphertext(b))
        } else {
            None
        },
    })
}

async fn load_command_row(
    pool: &SqlitePool,
    command_id: &str,
) -> Result<sqlx::sqlite::SqliteRow, ApiError> {
    sqlx::query("SELECT * FROM bot_commands WHERE id = ?")
        .bind(command_id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| ApiError::NotFound("command_not_found".to_string()))
}

pub async fn invoke_command(
    state: &crate::AppState,
    user_id: &str,
    room_id: &str,
    req: InvokeCommandRequest,
) -> Result<CommandView, ApiError> {
    ensure_bots_enabled(state).await?;
    require_room_member(&state.pool, room_id, user_id).await?;
    require_capability(&state.pool, &req.bot_id, room_id, "read_commands").await?;
    let bot_exists: Option<String> = sqlx::query_scalar(
        "SELECT status FROM bot_identities WHERE id = ? AND capsule_id IN (SELECT id FROM bot_capsules WHERE status = 'active')",
    )
    .bind(&req.bot_id)
    .fetch_optional(&state.pool)
    .await?;
    let bot_status = bot_exists.ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    if bot_status != "active" {
        return Err(ApiError::Conflict("bot_not_active".to_string()));
    }
    let ciphertext = decode_ciphertext(&req.ciphertext)?;
    if ciphertext.is_empty()
        || ciphertext.len() as u64 > state.config.bot.max_command_payload_bytes
    {
        return Err(ApiError::BadRequest("invalid_command_payload_size".to_string()));
    }
    if let Some(ref rid) = req.request_id {
        if rid.len() > 128 {
            return Err(ApiError::BadRequest("request_id_too_long".to_string()));
        }
    }
    // Find sender device by sender_client_id passed via header/body? We accept the
    // caller's primary device id or use user id if none exists.
    let sender_client_id: Option<String> = sqlx::query_scalar(
        "SELECT client_id FROM devices WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    let sender_client_id = sender_client_id.unwrap_or_else(|| format!("user:{user_id}"));

    if let Some(rid) = req.request_id.as_deref() {
        let existing: Option<sqlx::sqlite::SqliteRow> = sqlx::query(
            "SELECT * FROM bot_commands WHERE bot_id = ? AND sender_user_id = ? AND request_id = ?",
        )
        .bind(&req.bot_id)
        .bind(user_id)
        .bind(rid)
        .fetch_optional(&state.pool)
        .await?;
        if let Some(row) = existing {
            return command_row_to_view(&row, true, true).await;
        }
    }

    let role: String = sqlx::query_scalar(
        "SELECT role FROM room_members WHERE room_id = ? AND user_id = ?",
    )
    .bind(room_id)
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    let command_id = new_id("cmd");
    let action = req
        .action
        .clone()
        .unwrap_or_else(|| "command".to_string());
    if action.is_empty() || action.len() > 64 {
        return Err(ApiError::BadRequest("invalid_action".to_string()));
    }

    // Validate the action against the active capsule version's public declarations.
    let declarations: Option<(String, String)> = sqlx::query_as(
        r#"
        SELECT v.commands_json, v.actions_json
        FROM bot_identities b
        JOIN bot_capsules c ON c.id = b.capsule_id
        JOIN bot_capsule_versions v ON v.id = c.active_version_id
        WHERE b.id = ?
        "#,
    )
    .bind(&req.bot_id)
    .fetch_optional(&state.pool)
    .await?;
    let (commands_json, actions_json) = declarations
        .ok_or_else(|| ApiError::Conflict("bot_no_active_version".to_string()))?;
    let commands: Vec<Value> = serde_json::from_str(&commands_json).unwrap_or_default();
    let actions: Vec<Value> = serde_json::from_str(&actions_json).unwrap_or_default();
    let declaration = commands
        .iter()
        .chain(actions.iter())
        .find(|d| d.get("name").and_then(Value::as_str) == Some(action.as_str()))
        .ok_or_else(|| ApiError::BadRequest("undeclared_command_action".to_string()))?;
    if let Some(required) = declaration.get("requiredRole").and_then(Value::as_str) {
        let role_ok = match required {
            "owner" => role == "owner",
            "admin" => matches!(role.as_str(), "owner" | "admin"),
            "member" => matches!(role.as_str(), "owner" | "admin" | "moderator" | "member"),
            _ => false,
        };
        if !role_ok {
            return Err(ApiError::Forbidden("insufficient_role".to_string()));
        }
    }
    if let Some(invocable) = declaration.get("invocableBy").and_then(Value::as_array) {
        let allowed = invocable.iter().any(|v| {
            matches!(v.as_str(), Some("user") | Some("capsule"))
        });
        if !allowed {
            return Err(ApiError::Forbidden("command_not_invocable_by_user".to_string()));
        }
    }
    let recent_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_events WHERE bot_id = ? AND created_at > datetime('now', '-1 minute')",
    )
    .bind(&req.bot_id)
    .fetch_one(&state.pool)
    .await?;
    if recent_events >= state.config.bot.max_events_per_minute as i64 {
        return Err(ApiError::TooManyRequests {
            message: "bot_event_rate_limit_exceeded".to_string(),
            reset_at: Utc::now() + Duration::minutes(1),
        });
    }
    let ttl_hours = state.config.bot.command_ttl_hours.max(1) as i64;
    let expires_at = Utc::now() + Duration::hours(ttl_hours);
    let origin_json = req.origin.as_ref().map(|o| {
        json!({
            "kind": o.kind.clone().unwrap_or_else(|| "capsule".to_string()),
            "capsuleId": o.capsule_id,
            "capsuleVersion": o.capsule_version,
            "surfaceId": o.surface_id,
            "action": o.action,
        })
        .to_string()
    });
    let context_json = json!({
        "actor": { "kind": "user", "id": user_id, "roles": [role], "chain": [] },
        "roomId": room_id,
        "locale": req.locale,
        "timezone": req.timezone,
        "requestId": req.request_id,
    })
    .to_string();

    let inserted = sqlx::query(
        r#"
        INSERT INTO bot_commands
            (id, bot_id, room_id, sender_user_id, sender_client_id, action, request_id,
             ciphertext, origin_json, context_json, state, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)
        ON CONFLICT DO NOTHING
        "#,
    )
    .bind(&command_id)
    .bind(&req.bot_id)
    .bind(room_id)
    .bind(user_id)
    .bind(&sender_client_id)
    .bind(&action)
    .bind(&req.request_id)
    .bind(&ciphertext)
    .bind(&origin_json)
    .bind(&context_json)
    .bind(expires_at)
    .execute(&state.pool)
    .await?;
    if inserted.rows_affected() == 0 {
        if let Some(rid) = req.request_id.as_deref() {
            let existing = sqlx::query(
                "SELECT * FROM bot_commands WHERE bot_id = ? AND sender_user_id = ? AND request_id = ?",
            )
            .bind(&req.bot_id)
            .bind(user_id)
            .bind(rid)
            .fetch_optional(&state.pool)
            .await?;
            if let Some(row) = existing {
                return command_row_to_view(&row, true, true).await;
            }
        }
        return Err(ApiError::Conflict("command_id_conflict".to_string()));
    }

    let actor = actor_user(user_id, vec![role], vec![]);
    let origin = req.origin.as_ref().map(|o| origin_capsule(
        o.capsule_id.as_deref().unwrap_or(""),
        o.capsule_version.as_deref().unwrap_or(""),
        o.surface_id.clone(),
        o.action.clone(),
    ));
    let ctx = event_context(
        actor,
        room_id,
        None,
        origin,
        req.locale.clone(),
        req.timezone.clone(),
        req.request_id.clone(),
    );
    let payload = json!({
        "commandId": command_id,
        "action": action,
        "ciphertext": encode_ciphertext(&ciphertext),
        "requestId": req.request_id,
        "senderClientId": sender_client_id,
        "expiresAt": expires_at,
    });
    let _ = append_event(
        &state.pool,
        &state.bot_signing_key,
        &req.bot_id,
        "bot.command_invoked",
        ctx,
        payload.clone(),
    )
    .await?;
    let _ = allocate_bot_sync_event(
        &state.pool,
        user_id,
        "bot.command_created",
        json!({ "commandId": command_id, "botId": req.bot_id, "roomId": room_id, "state": "queued" }),
    )
    .await;
    let row = load_command_row(&state.pool, &command_id).await?;
    command_row_to_view(&row, false, false).await
}

pub async fn bot_ack_command(
    state: &crate::AppState,
    bot_id: &str,
    command_id: &str,
) -> Result<CommandView, ApiError> {
    let row = load_command_row(&state.pool, command_id).await?;
    let row_bot: String = row.try_get("bot_id")?;
    if row_bot != bot_id {
        return Err(ApiError::Forbidden("command_belongs_to_other_bot".to_string()));
    }
    let state_str: String = row.try_get("state")?;
    if state_str == "cancelled" || state_str == "expired" {
        return Err(ApiError::Conflict("command_not_active".to_string()));
    }
    sqlx::query(
        "UPDATE bot_commands SET state = 'acked', delivered_at = COALESCE(delivered_at, CURRENT_TIMESTAMP), acked_at = COALESCE(acked_at, CURRENT_TIMESTAMP) WHERE id = ?",
    )
    .bind(command_id)
    .execute(&state.pool)
    .await?;
    let row = load_command_row(&state.pool, command_id).await?;
    command_row_to_view(&row, true, false).await
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct SubmitCommandResultRequest {
    pub result_ciphertext: String,
    pub result_type: Option<String>,
    pub request_id: Option<String>,
    pub error_code: Option<String>,
}

pub async fn bot_submit_command_result(
    state: &crate::AppState,
    bot_id: &str,
    command_id: &str,
    req: SubmitCommandResultRequest,
) -> Result<CommandView, ApiError> {
    let result_type = req.result_type.clone().unwrap_or_else(|| "text".to_string());
    let row = load_command_row(&state.pool, command_id).await?;
    let row_bot: String = row.try_get("bot_id")?;
    if row_bot != bot_id {
        return Err(ApiError::Forbidden("command_belongs_to_other_bot".to_string()));
    }
    let current_state: String = row.try_get("state")?;
    if matches!(current_state.as_str(), "completed" | "failed") {
        let existing_type: Option<String> = row.try_get("result_type").ok().flatten();
        if existing_type.as_deref() == Some(result_type.as_str()) {
            return command_row_to_view(&row, false, false).await;
        }
        return Err(ApiError::Conflict("result_already_submitted".to_string()));
    }
    if matches!(current_state.as_str(), "cancelled" | "expired") {
        return Err(ApiError::Conflict("command_not_active".to_string()));
    }
    let result_bytes = decode_ciphertext(&req.result_ciphertext)?;
    if result_bytes.len() as u64 > state.config.bot.max_command_payload_bytes {
        return Err(ApiError::BadRequest("result_too_large".to_string()));
    }
    let ttl_hours = state.config.bot.command_ttl_hours.max(1) as i64;
    let expires = Utc::now() + Duration::hours(ttl_hours);
    let next_state = if req.error_code.is_some() { "failed" } else { "completed" };
    let updated = sqlx::query(
        r#"
        UPDATE bot_commands
        SET state = ?, result_ciphertext = ?, result_type = ?, result_at = CURRENT_TIMESTAMP,
            completed_at = CURRENT_TIMESTAMP, result_expires_at = ?, error_code = ?
        WHERE id = ? AND state NOT IN ('completed', 'failed', 'cancelled', 'expired')
        "#,
    )
    .bind(next_state)
    .bind(&result_bytes)
    .bind(&result_type)
    .bind(expires)
    .bind(&req.error_code)
    .bind(command_id)
    .execute(&state.pool)
    .await?;
    if updated.rows_affected() == 0 {
        let row = load_command_row(&state.pool, command_id).await?;
        let current_state: String = row.try_get("state")?;
        if matches!(current_state.as_str(), "completed" | "failed") {
            let existing_type: Option<String> = row.try_get("result_type").ok().flatten();
            if existing_type.as_deref() == Some(result_type.as_str()) {
                return command_row_to_view(&row, false, false).await;
            }
            return Err(ApiError::Conflict("result_already_submitted".to_string()));
        }
        return Err(ApiError::Conflict("command_not_active".to_string()));
    }
    let sender_user_id: String = row.try_get("sender_user_id")?;
    let room_id: String = row.try_get("room_id")?;
    let _ = allocate_bot_sync_event(
        &state.pool,
        &sender_user_id,
        "bot.command_result",
        json!({
            "commandId": command_id,
            "botId": bot_id,
            "roomId": room_id,
            "state": next_state,
            "resultType": result_type
        }),
    )
    .await;
    let row = load_command_row(&state.pool, command_id).await?;
    command_row_to_view(&row, false, false).await
}

pub async fn get_user_command(
    state: &crate::AppState,
    user_id: &str,
    command_id: &str,
) -> Result<CommandView, ApiError> {
    let row = load_command_row(&state.pool, command_id).await?;
    let sender: String = row.try_get("sender_user_id")?;
    if sender != user_id {
        return Err(ApiError::Forbidden("not_command_invoker".to_string()));
    }
    let mut view = command_row_to_view(&row, false, true).await?;
    let expires: Option<DateTime<Utc>> = row.try_get("expires_at").ok().flatten();
    if view.state == "queued" || view.state == "delivered" || view.state == "acked" {
        if expires.map(|e| e < Utc::now()).unwrap_or(false) {
            sqlx::query("UPDATE bot_commands SET state = 'expired' WHERE id = ?")
                .bind(command_id)
                .execute(&state.pool)
                .await?;
            view.state = "expired".to_string();
        }
    }
    Ok(view)
}

pub async fn list_user_commands(
    state: &crate::AppState,
    user_id: &str,
    room_id: Option<&str>,
    status: Option<&str>,
) -> Result<Vec<CommandView>, ApiError> {
    let rows = sqlx::query(
        r#"
        SELECT * FROM bot_commands
        WHERE sender_user_id = ?
          AND (? IS NULL OR room_id = ?)
          AND (? IS NULL OR state = ?)
        ORDER BY created_at DESC
        LIMIT 100
        "#,
    )
    .bind(user_id)
    .bind(room_id)
    .bind(room_id)
    .bind(status)
    .bind(status)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(command_row_to_view(&row, false, true).await?);
    }
    Ok(out)
}

pub async fn ack_user_command_result(
    state: &crate::AppState,
    user_id: &str,
    command_id: &str,
) -> Result<CommandView, ApiError> {
    let row = load_command_row(&state.pool, command_id).await?;
    let sender: String = row.try_get("sender_user_id")?;
    if sender != user_id {
        return Err(ApiError::Forbidden("not_command_invoker".to_string()));
    }
    sqlx::query(
        "UPDATE bot_commands SET result_acked_at = COALESCE(result_acked_at, CURRENT_TIMESTAMP) WHERE id = ?",
    )
    .bind(command_id)
    .execute(&state.pool)
    .await?;
    let row = load_command_row(&state.pool, command_id).await?;
    command_row_to_view(&row, false, true).await
}

pub async fn cancel_user_command(
    state: &crate::AppState,
    user_id: &str,
    room_id: &str,
    command_id: &str,
) -> Result<CommandView, ApiError> {
    let row = load_command_row(&state.pool, command_id).await?;
    let sender: String = row.try_get("sender_user_id")?;
    let row_room: String = row.try_get("room_id")?;
    if sender != user_id || row_room != room_id {
        return Err(ApiError::NotFound("command_not_found".to_string()));
    }
    let state_str: String = row.try_get("state")?;
    if state_str != "queued" {
        return Err(ApiError::Conflict("command_not_cancellable".to_string()));
    }
    sqlx::query("UPDATE bot_commands SET state = 'cancelled' WHERE id = ?")
        .bind(command_id)
        .execute(&state.pool)
        .await?;
    let row = load_command_row(&state.pool, command_id).await?;
    command_row_to_view(&row, false, false).await
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BotMeView {
    pub bot_id: String,
    pub capsule_id: String,
    pub owner_user_id: String,
    pub display_name: String,
    pub handle: String,
    pub status: String,
    pub capsule_status: String,
    pub active_version: Option<String>,
    pub capabilities: Vec<String>,
    pub commands: Value,
    pub settings: Value,
    pub surfaces: Value,
    pub actions: Value,
    pub asset_slots: Value,
    pub grants: Vec<Value>,
    pub mls_client_id: String,
    pub mls_content_enabled: bool,
    pub mls_domain: Option<String>,
}

pub async fn bot_me(state: &crate::AppState, bot_id: &str) -> Result<BotMeView, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT b.id, b.capsule_id, b.owner_user_id, b.display_name, b.handle, b.status,
               c.status AS capsule_status, c.active_version_id,
               v.version AS active_version, v.capabilities_json, v.commands_json,
               v.settings_json, v.surfaces_json, v.actions_json, v.asset_slots_json
        FROM bot_identities b
        JOIN bot_capsules c ON c.id = b.capsule_id
        LEFT JOIN bot_capsule_versions v ON v.id = c.active_version_id
        WHERE b.id = ?
        "#,
    )
    .bind(bot_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    let grants_rows = sqlx::query(
        "SELECT room_id, status FROM room_bot_grants WHERE bot_id = ? ORDER BY created_at ASC",
    )
    .bind(bot_id)
    .fetch_all(&state.pool)
    .await?;
    let mut grants = Vec::new();
    for g in grants_rows {
        let room_id: String = g.try_get("room_id")?;
        let due_status: String = g.try_get("status")?;
        let scopes: Option<Vec<String>> = if due_status == "active" {
            crate::bot::grants::active_grant_scopes(&state.pool, bot_id, &room_id)
                .await?
                .map(Some)
                .unwrap_or(None)
        } else {
            None
        };
        let mls = crate::bot::mls::load_membership(&state.pool, &room_id, bot_id).await?;
        grants.push(json!({
            "roomId": room_id,
            "status": due_status,
            "scopes": scopes,
            "mlsState": mls.state,
            "mlsDetail": mls.detail,
            "mlsFailureCount": mls.failure_count,
            "mlsLastError": mls.last_error,
            "mlsRepairRequested": mls.repair_requested,
            "mlsJoinedEpoch": mls.joined_epoch,
            "mlsJoinedSeq": mls.joined_seq,
            "mlsJoinedAt": mls.joined_at,
        }));
    }
    Ok(BotMeView {
        bot_id: row.try_get("id")?,
        capsule_id: row.try_get("capsule_id")?,
        owner_user_id: row.try_get("owner_user_id")?,
        display_name: row.try_get("display_name")?,
        handle: row.try_get("handle")?,
        status: row.try_get("status")?,
        capsule_status: row.try_get("capsule_status")?,
        active_version: row.try_get("active_version").ok(),
        capabilities: parse_json(row.try_get("capabilities_json").ok(), Vec::<String>::new()),
        commands: parse_json(row.try_get("commands_json").ok(), json!([])),
        settings: parse_json(row.try_get("settings_json").ok(), json!([])),
        surfaces: parse_json(row.try_get("surfaces_json").ok(), json!([])),
        actions: parse_json(row.try_get("actions_json").ok(), json!([])),
        asset_slots: parse_json(row.try_get("asset_slots_json").ok(), json!([])),
        grants,
        mls_client_id: crate::bot::mls::bot_client_id(bot_id),
        mls_content_enabled: state.config.bot.mls_content_enabled,
        mls_domain: state.config.bot.mls_domain.clone(),
    })
}

#[derive(Debug, Serialize, ToSchema)]
pub struct EventsResponse {
    pub events: Vec<Value>,
    pub cursor: i64,
    pub acked_seq: i64,
}

pub async fn read_bot_events(
    state: &crate::AppState,
    bot_id: &str,
    since_seq: i64,
    limit: i64,
) -> Result<EventsResponse, ApiError> {
    if since_seq < 0 {
        return Err(ApiError::BadRequest("invalid_since_seq".to_string()));
    }
    let events = crate::bot::events::read_events(&state.pool, bot_id, since_seq, limit).await?;
    let cursor = events.last().map(|e| e.seq as i64).unwrap_or(since_seq);
    let acked_seq = crate::bot::events::event_cursor(&state.pool, bot_id).await?;
    let events = events
        .into_iter()
        .map(|e| serde_json::to_value(e).unwrap_or(Value::Null))
        .collect();
    Ok(EventsResponse {
        events,
        cursor,
        acked_seq,
    })
}

pub async fn ack_bot_events(
    state: &crate::AppState,
    bot_id: &str,
    seq: i64,
) -> Result<i64, ApiError> {
    crate::bot::events::ack_events(&state.pool, bot_id, seq).await
}
