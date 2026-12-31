use crate::bot::commands::{decode_ciphertext, encode_ciphertext};
use crate::bot::grants::active_grant_scopes;
use crate::bot::util::new_id;
use crate::error::ApiError;
use axum::http::StatusCode;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ParsedScope {
    pub kind: String,
    pub key: String,
}

/// Parse a scope path (`bot`, `room/{id}`, `user/{id}`, `session/{id}`, `user-room/{uid}/{rid}`).
pub fn parse_scope_segments(segments: &[String]) -> Result<(ParsedScope, usize), ApiError> {
    let kind = segments
        .first()
        .ok_or_else(|| ApiError::BadRequest("invalid_state_scope".to_string()))?;
    match kind.as_str() {
        "bot" => Ok((ParsedScope { kind: "bot".into(), key: String::new() }, 1)),
        "room" | "user" | "session" => {
            let id = segments
                .get(1)
                .ok_or_else(|| ApiError::BadRequest("invalid_state_scope".to_string()))?;
            Ok((
                ParsedScope {
                    kind: kind.clone(),
                    key: id.clone(),
                },
                2,
            ))
        }
        "user-room" => {
            let uid = segments
                .get(1)
                .ok_or_else(|| ApiError::BadRequest("invalid_state_scope".to_string()))?;
            let rid = segments
                .get(2)
                .ok_or_else(|| ApiError::BadRequest("invalid_state_scope".to_string()))?;
            Ok((
                ParsedScope {
                    kind: "user-room".into(),
                    key: format!("{uid}/{rid}"),
                },
                3,
            ))
        }
        "device" | "thread" => Err(ApiError::BadRequest("reserved_scope_kind".to_string())),
        _ => Err(ApiError::BadRequest("invalid_state_scope".to_string())),
    }
}

pub fn parse_scope_string(scope: &str) -> Result<ParsedScope, ApiError> {
    let segments: Vec<String> = scope
        .split('/')
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    let (parsed, consumed) = parse_scope_segments(&segments)?;
    if consumed != segments.len() {
        return Err(ApiError::BadRequest("invalid_state_scope".to_string()));
    }
    Ok(parsed)
}

pub async fn authorize_state_access(
    pool: &SqlitePool,
    bot_id: &str,
    scope: &ParsedScope,
    capability: &str,
) -> Result<(), ApiError> {
    let grants = sqlx::query(
        "SELECT room_id FROM room_bot_grants WHERE bot_id = ? AND status = 'active'",
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    if grants.is_empty() {
        return Err(ApiError::Forbidden("bot_has_no_active_grants".to_string()));
    }
    let mut allowed = false;
    for row in grants {
        let room_id: String = row.try_get("room_id")?;
        if scope.kind == "room" && scope.key != room_id {
            continue;
        }
        if let Some(scopes) = active_grant_scopes(pool, bot_id, &room_id).await? {
            if scopes.iter().any(|s| s == capability) {
                allowed = true;
                break;
            }
        }
    }
    if allowed {
        Ok(())
    } else {
        Err(ApiError::Forbidden(format!("missing_capability:{capability}")))
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct StateRecordView {
    pub key: String,
    pub scope: String,
    pub namespace: String,
    pub value_ciphertext: String,
    pub version: i64,
    pub schema_version: i64,
    pub expires_at: Option<DateTime<Utc>>,
    pub updated_at: DateTime<Utc>,
}

fn row_to_view(row: &sqlx::sqlite::SqliteRow, scope_str: &str) -> Result<StateRecordView, ApiError> {
    let value: Vec<u8> = row.try_get("value_ciphertext")?;
    Ok(StateRecordView {
        key: row.try_get("key")?,
        scope: scope_str.to_string(),
        namespace: row.try_get("namespace")?,
        value_ciphertext: encode_ciphertext(&value),
        version: row.try_get("record_version")?,
        schema_version: row.try_get("schema_version")?,
        expires_at: row.try_get("expires_at").ok().flatten(),
        updated_at: row.try_get("updated_at")?,
    })
}

pub async fn purge_expired(pool: &SqlitePool, bot_id: &str) -> Result<(), ApiError> {
    let _ = sqlx::query(
        "DELETE FROM bot_state WHERE bot_id = ? AND expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP",
    )
    .bind(bot_id)
    .execute(pool)
    .await;
    Ok(())
}

pub async fn get_state(
    pool: &SqlitePool,
    bot_id: &str,
    scope: &ParsedScope,
    namespace: &str,
    key: &str,
) -> Result<StateRecordView, ApiError> {
    purge_expired(pool, bot_id).await?;
    let row = sqlx::query(
        r#"
        SELECT key, scope_kind, scope_key, namespace, value_ciphertext, record_version,
               schema_version, expires_at, updated_at
        FROM bot_state
        WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ? AND key = ?
        "#,
    )
    .bind(bot_id)
    .bind(&scope.kind)
    .bind(&scope.key)
    .bind(namespace)
    .bind(key)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("state_not_found".to_string()))?;
    row_to_view(&row, &format_scope(scope))
}

pub fn format_scope(scope: &ParsedScope) -> String {
    if scope.kind == "bot" {
        "bot".to_string()
    } else {
        format!("{}/{}", scope.kind, scope.key)
    }
}

pub async fn list_state(
    pool: &SqlitePool,
    bot_id: &str,
    scope: &ParsedScope,
    namespace: &str,
    prefix: Option<&str>,
    limit: i64,
) -> Result<Vec<StateRecordView>, ApiError> {
    purge_expired(pool, bot_id).await?;
    let prefix_pattern = format!("{}%", prefix.unwrap_or(""));
    let rows = sqlx::query(
        r#"
        SELECT key, scope_kind, scope_key, namespace, value_ciphertext, record_version,
               schema_version, expires_at, updated_at
        FROM bot_state
        WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ? AND key LIKE ?
        ORDER BY key ASC LIMIT ?
        "#,
    )
    .bind(bot_id)
    .bind(&scope.kind)
    .bind(&scope.key)
    .bind(namespace)
    .bind(prefix_pattern)
    .bind(limit.clamp(1, 500))
    .fetch_all(pool)
    .await?;
    let scope_str = format_scope(scope);
    rows.iter().map(|r| row_to_view(r, &scope_str)).collect()
}

async fn check_quota(
    conn: &mut sqlx::SqliteConnection,
    bot_id: &str,
    limits: &crate::bot_config::BotConfig,
    new_bytes: i64,
    new_keys: i64,
) -> Result<(), ApiError> {
    let current_keys: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_state WHERE bot_id = ?")
        .bind(bot_id)
        .fetch_one(&mut *conn)
        .await?;
    let current_bytes: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(LENGTH(value_ciphertext)), 0) FROM bot_state WHERE bot_id = ?",
    )
    .bind(bot_id)
    .fetch_one(&mut *conn)
    .await?;
    if current_keys + new_keys > limits.max_state_keys_per_bot as i64
        || current_bytes + new_bytes > limits.max_state_bytes_per_bot as i64
    {
        return Err(ApiError::InternalCustom(
            StatusCode::PAYLOAD_TOO_LARGE,
            "state_quota_exceeded".to_string(),
        ));
    }
    Ok(())
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PutStateRequest {
    pub value_ciphertext: String,
    pub if_version: Option<i64>,
    pub if_match: Option<String>,
    pub ttl_seconds: Option<i64>,
}

pub async fn put_state(
    state: &crate::AppState,
    bot_id: &str,
    scope: &ParsedScope,
    namespace: &str,
    key: &str,
    req: PutStateRequest,
) -> Result<StateRecordView, ApiError> {
    let bytes = decode_ciphertext(&req.value_ciphertext)?;
    if bytes.is_empty() {
        return Err(ApiError::BadRequest("empty_state_value".to_string()));
    }
    if namespace.is_empty() || namespace.len() > 128 || key.is_empty() || key.len() > 512 {
        return Err(ApiError::BadRequest("invalid_state_key".to_string()));
    }
    let mut conn = state.pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;
    let result: Result<(), ApiError> = async {
        let existing = sqlx::query(
            "SELECT record_version, schema_version, LENGTH(value_ciphertext) AS len FROM bot_state WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ? AND key = ?",
        )
        .bind(bot_id)
        .bind(&scope.kind)
        .bind(&scope.key)
        .bind(namespace)
        .bind(key)
        .fetch_optional(&mut *conn)
        .await?;
        let current_version: i64 = existing
            .as_ref()
            .map(|r| r.try_get::<i64, _>("record_version").unwrap_or(0))
            .unwrap_or(0);
        let current_schema: i64 = existing
            .as_ref()
            .map(|r| r.try_get::<i64, _>("schema_version").unwrap_or(1))
            .unwrap_or(1);
        let current_len: i64 = existing
            .as_ref()
            .map(|r| r.try_get::<i64, _>("len").unwrap_or(0))
            .unwrap_or(0);
        if let Some(expected) = req.if_version {
            if expected != current_version {
                return Err(ApiError::ConflictWithDetails(
                    "state_version_conflict".to_string(),
                    json!({ "currentVersion": current_version }),
                ));
            }
        }
        if let Some(ref expected) = req.if_match {
            let expected_num = expected.trim_matches('"').parse::<i64>().ok();
            if expected_num != Some(current_version) {
                return Err(ApiError::ConflictWithDetails(
                    "state_etag_conflict".to_string(),
                    json!({ "currentVersion": current_version }),
                ));
            }
        }
        if existing.is_none() {
            check_quota(
                &mut conn,
                bot_id,
                &state.config.bot,
                bytes.len() as i64,
                1,
            )
            .await?;
        } else if bytes.len() as i64 > current_len {
            check_quota(
                &mut conn,
                bot_id,
                &state.config.bot,
                bytes.len() as i64 - current_len,
                0,
            )
            .await?;
        }
        let expires_at = req
            .ttl_seconds
            .map(|ttl| Utc::now() + Duration::seconds(ttl.max(1)));
        let new_version = current_version + 1;
        sqlx::query(
            r#"
            INSERT INTO bot_state
                (bot_id, scope_kind, scope_key, namespace, key, value_ciphertext,
                 record_version, schema_version, expires_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(bot_id, scope_kind, scope_key, namespace, key) DO UPDATE SET
                value_ciphertext = excluded.value_ciphertext,
                record_version = excluded.record_version,
                expires_at = excluded.expires_at,
                updated_at = CURRENT_TIMESTAMP
            "#,
        )
        .bind(bot_id)
        .bind(&scope.kind)
        .bind(&scope.key)
        .bind(namespace)
        .bind(key)
        .bind(&bytes)
        .bind(new_version)
        .bind(current_schema)
        .bind(expires_at)
        .execute(&mut *conn)
        .await?;
        Ok(())
    }
    .await;
    match result {
        Ok(()) => {
            sqlx::query("COMMIT").execute(&mut *conn).await?;
        }
        Err(err) => {
            let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
            return Err(err);
        }
    }
    drop(conn);
    get_state(&state.pool, bot_id, scope, namespace, key).await
}

pub async fn delete_state(
    state: &crate::AppState,
    bot_id: &str,
    scope: &ParsedScope,
    namespace: &str,
    key: &str,
    if_version: Option<i64>,
) -> Result<(), ApiError> {
    let current: Option<i64> = sqlx::query_scalar(
        "SELECT record_version FROM bot_state WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ? AND key = ?",
    )
    .bind(bot_id)
    .bind(&scope.kind)
    .bind(&scope.key)
    .bind(namespace)
    .bind(key)
    .fetch_optional(&state.pool)
    .await?;
    let current = current.ok_or_else(|| ApiError::NotFound("state_not_found".to_string()))?;
    if let Some(expected) = if_version {
        if expected != current {
            return Err(ApiError::ConflictWithDetails(
                "state_version_conflict".to_string(),
                json!({ "currentVersion": current }),
            ));
        }
    }
    sqlx::query(
        "DELETE FROM bot_state WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ? AND key = ?",
    )
    .bind(bot_id)
    .bind(&scope.kind)
    .bind(&scope.key)
    .bind(namespace)
    .bind(key)
    .execute(&state.pool)
    .await?;
    Ok(())
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct StateTxnOp {
    pub op: String,
    pub scope: String,
    pub namespace: String,
    pub key: String,
    pub value_ciphertext: Option<String>,
    pub if_version: Option<i64>,
    pub ttl_seconds: Option<i64>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct StateTransactionRequest {
    pub operations: Vec<StateTxnOp>,
}

pub async fn state_transaction(
    state: &crate::AppState,
    bot_id: &str,
    req: StateTransactionRequest,
) -> Result<Value, ApiError> {
    if req.operations.is_empty() || req.operations.len() > 100 {
        return Err(ApiError::BadRequest("invalid_transaction".to_string()));
    }
    let mut validated = Vec::new();
    for op in &req.operations {
        if !matches!(op.op.as_str(), "put" | "delete") {
            return Err(ApiError::BadRequest("invalid_transaction_op".to_string()));
        }
        let scope = parse_scope_string(&op.scope)?;
        authorize_state_access(&state.pool, bot_id, &scope, "manage_state").await?;
        let bytes = if op.op == "put" {
            let ct = op
                .value_ciphertext
                .as_deref()
                .ok_or_else(|| ApiError::BadRequest("missing_value_ciphertext".to_string()))?;
            let b = decode_ciphertext(ct)?;
            if b.is_empty() {
                return Err(ApiError::BadRequest("empty_state_value".to_string()));
            }
            Some(b)
        } else {
            None
        };
        validated.push((op, scope, bytes));
    }
    let mut conn = state.pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;
    let result: Result<Value, ApiError> = async {
        let mut versions = Vec::new();
        for (op, scope, bytes) in validated {
            let current: Option<(i64, i64, i64)> = sqlx::query_as(
                "SELECT record_version, schema_version, LENGTH(value_ciphertext) FROM bot_state WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ? AND key = ?",
            )
            .bind(bot_id)
            .bind(&scope.kind)
            .bind(&scope.key)
            .bind(&op.namespace)
            .bind(&op.key)
            .fetch_optional(&mut *conn)
            .await?;
            let current_version = current.map(|c| c.0).unwrap_or(0);
            let current_len = current.map(|c| c.2).unwrap_or(0);
            if let Some(expected) = op.if_version {
                if expected != current_version {
                    return Err(ApiError::ConflictWithDetails(
                        "state_version_conflict".to_string(),
                        json!({
                            "key": op.key,
                            "namespace": op.namespace,
                            "currentVersion": current_version
                        }),
                    ));
                }
            }
            if op.op == "put" {
                let bytes = bytes.unwrap();
                if current.is_none() {
                    check_quota(
                        &mut conn,
                        bot_id,
                        &state.config.bot,
                        bytes.len() as i64,
                        1,
                    )
                    .await?;
                } else if bytes.len() as i64 > current_len {
                    check_quota(
                        &mut conn,
                        bot_id,
                        &state.config.bot,
                        bytes.len() as i64 - current_len,
                        0,
                    )
                    .await?;
                }
                let schema_version = current.map(|c| c.1).unwrap_or(1);
                let expires_at =
                    op.ttl_seconds.map(|ttl| Utc::now() + Duration::seconds(ttl.max(1)));
                sqlx::query(
                    r#"
                    INSERT INTO bot_state
                        (bot_id, scope_kind, scope_key, namespace, key, value_ciphertext,
                         record_version, schema_version, expires_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                    ON CONFLICT(bot_id, scope_kind, scope_key, namespace, key) DO UPDATE SET
                        value_ciphertext = excluded.value_ciphertext,
                        record_version = excluded.record_version,
                        expires_at = excluded.expires_at,
                        updated_at = CURRENT_TIMESTAMP
                    "#,
                )
                .bind(bot_id)
                .bind(&scope.kind)
                .bind(&scope.key)
                .bind(&op.namespace)
                .bind(&op.key)
                .bind(&bytes)
                .bind(current_version + 1)
                .bind(schema_version)
                .bind(expires_at)
                .execute(&mut *conn)
                .await?;
                versions.push(json!({ "key": op.key, "namespace": op.namespace, "version": current_version + 1 }));
            } else {
                if current.is_some() {
                    sqlx::query(
                        "DELETE FROM bot_state WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ? AND key = ?",
                    )
                    .bind(bot_id)
                    .bind(&scope.kind)
                    .bind(&scope.key)
                    .bind(&op.namespace)
                    .bind(&op.key)
                    .execute(&mut *conn)
                    .await?;
                }
                versions.push(json!({ "key": op.key, "namespace": op.namespace, "deleted": true }));
            }
        }
        Ok(json!({ "results": versions }))
    }
    .await;
    match result {
        Ok(response) => {
            sqlx::query("COMMIT").execute(&mut *conn).await?;
            Ok(response)
        }
        Err(err) => {
            let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
            Err(err)
        }
    }
}

pub async fn list_state_partitions(
    pool: &SqlitePool,
    bot_id: &str,
    namespace: &str,
) -> Result<Vec<String>, ApiError> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT DISTINCT scope_kind, scope_key FROM bot_state WHERE bot_id = ? AND namespace = ? ORDER BY scope_kind ASC, scope_key ASC",
    )
    .bind(bot_id)
    .bind(namespace)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for (kind, key) in rows {
        if kind == "bot" {
            out.push("bot".to_string());
        } else {
            out.push(format!("{kind}/{key}"));
        }
    }
    Ok(out)
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct StateMigrationRequest {
    pub scope: String,
    pub namespace: String,
    pub from_version: i64,
    pub to_version: i64,
    /// Full replacement map of key -> ciphertext for the migrated partition.
    pub values: Option<std::collections::HashMap<String, String>>,
}

pub async fn state_migrate(
    state: &crate::AppState,
    bot_id: &str,
    req: StateMigrationRequest,
) -> Result<Value, ApiError> {
    let scope = parse_scope_string(&req.scope)?;
    authorize_state_access(&state.pool, bot_id, &scope, "manage_state").await?;
    if req.to_version != req.from_version + 1 || req.from_version < 1 {
        return Err(ApiError::BadRequest("invalid_migration_version".to_string()));
    }
    let mut conn = state.pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;
    let result: Result<Value, ApiError> = async {
        let rows = sqlx::query(
            "SELECT key, record_version, schema_version, LENGTH(value_ciphertext) AS len FROM bot_state WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ?",
        )
        .bind(bot_id)
        .bind(&scope.kind)
        .bind(&scope.key)
        .bind(&req.namespace)
        .fetch_all(&mut *conn)
        .await?;
        let mut current_lengths = std::collections::HashMap::new();
        for row in rows {
            let schema_version: i64 = row.try_get("schema_version")?;
            if schema_version != req.from_version {
                return Err(ApiError::Conflict("state_schema_version_mismatch".to_string()));
            }
            let key: String = row.try_get("key")?;
            let len: i64 = row.try_get("len")?;
            current_lengths.insert(key, len);
        }
        if let Some(values) = req.values {
            for (key, ct) in &values {
                let bytes = decode_ciphertext(ct)?;
                if let Some(old_len) = current_lengths.get(key) {
                    let delta = bytes.len() as i64 - *old_len;
                    if delta > 0 {
                        check_quota(&mut conn, bot_id, &state.config.bot, delta, 0).await?;
                    }
                    sqlx::query(
                        "UPDATE bot_state SET value_ciphertext = ?, schema_version = ?, record_version = record_version + 1, updated_at = CURRENT_TIMESTAMP WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ? AND key = ?",
                    )
                    .bind(&bytes)
                    .bind(req.to_version)
                    .bind(bot_id)
                    .bind(&scope.kind)
                    .bind(&scope.key)
                    .bind(&req.namespace)
                    .bind(key)
                    .execute(&mut *conn)
                    .await?;
                } else {
                    check_quota(
                        &mut conn,
                        bot_id,
                        &state.config.bot,
                        bytes.len() as i64,
                        1,
                    )
                    .await?;
                    sqlx::query(
                        "INSERT INTO bot_state (bot_id, scope_kind, scope_key, namespace, key, value_ciphertext, record_version, schema_version) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
                    )
                    .bind(bot_id)
                    .bind(&scope.kind)
                    .bind(&scope.key)
                    .bind(&req.namespace)
                    .bind(key)
                    .bind(&bytes)
                    .bind(req.to_version)
                    .execute(&mut *conn)
                    .await?;
                }
            }
        }
        sqlx::query(
            "UPDATE bot_state SET schema_version = ? WHERE bot_id = ? AND scope_kind = ? AND scope_key = ? AND namespace = ?",
        )
        .bind(req.to_version)
        .bind(bot_id)
        .bind(&scope.kind)
        .bind(&scope.key)
        .bind(&req.namespace)
        .execute(&mut *conn)
        .await?;
        sqlx::query(
            "INSERT INTO bot_state_migrations (id, bot_id, namespace, capsule_version_id, from_version, to_version, status, completed_at) VALUES (?, ?, ?, NULL, ?, ?, 'completed', CURRENT_TIMESTAMP)",
        )
        .bind(new_id("mig"))
        .bind(bot_id)
        .bind(&req.namespace)
        .bind(req.from_version)
        .bind(req.to_version)
        .execute(&mut *conn)
        .await?;
        Ok(json!({ "status": "completed", "fromVersion": req.from_version, "toVersion": req.to_version }))
    }
    .await;
    match result {
        Ok(response) => {
            sqlx::query("COMMIT").execute(&mut *conn).await?;
            Ok(response)
        }
        Err(err) => {
            let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
            Err(err)
        }
    }
}
