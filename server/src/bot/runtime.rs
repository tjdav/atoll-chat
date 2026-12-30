use crate::bot::util::{hash_token, new_id, random_token};
use crate::error::ApiError;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

pub const RUNTIME_PROTOCOL_VERSION: &str = "1.0";

#[derive(Debug, Deserialize, ToSchema)]
pub struct RuntimeEnrollRequest {
    pub runtime_id: Option<String>,
    pub enrollment_token: Option<String>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RuntimeEnrollResponse {
    pub runtime_id: String,
    pub runtime_token: String,
    pub protocol_version: String,
    pub server_signing_key: String,
    pub server_signing_key_id: String,
}

pub async fn enroll_runtime(
    state: &crate::AppState,
    req: RuntimeEnrollRequest,
) -> Result<RuntimeEnrollResponse, ApiError> {
    let expected = state
        .config
        .bot
        .runtime_enrollment_token
        .as_deref()
        .ok_or_else(|| ApiError::Forbidden("runtime_enrollment_disabled".to_string()))?;
    let provided = req
        .enrollment_token
        .as_deref()
        .ok_or_else(|| ApiError::Unauthorized("missing_enrollment_token".to_string()))?;
    if !constant_time_eq(expected.as_bytes(), provided.as_bytes()) {
        return Err(ApiError::Unauthorized("invalid_enrollment_token".to_string()));
    }
    let runtime_id = req.runtime_id.unwrap_or_else(|| new_id("rt"));
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT status FROM runtime_enrollments WHERE runtime_id = ?",
    )
    .bind(&runtime_id)
    .fetch_optional(&state.pool)
    .await?;
    if existing.as_deref() == Some("active") {
        return Err(ApiError::Conflict("runtime_already_enrolled".to_string()));
    }
    let token = random_token("rtcred", 32);
    let hash = hash_token(&token);
    sqlx::query(
        r#"
        INSERT INTO runtime_enrollments (id, runtime_id, credential_hash, status, last_seen_at, metadata_json)
        VALUES (?, ?, ?, 'active', CURRENT_TIMESTAMP, ?)
        ON CONFLICT(runtime_id) DO UPDATE SET
            credential_hash = excluded.credential_hash,
            status = 'active',
            revoked_at = NULL,
            last_seen_at = CURRENT_TIMESTAMP,
            metadata_json = excluded.metadata_json
        "#,
    )
    .bind(new_id("rtenr"))
    .bind(&runtime_id)
    .bind(&hash)
    .bind(req.metadata.map(|m| m.to_string()))
    .execute(&state.pool)
    .await?;
    Ok(RuntimeEnrollResponse {
        runtime_id,
        runtime_token: token,
        protocol_version: RUNTIME_PROTOCOL_VERSION.to_string(),
        server_signing_key: state.bot_signing_key.public_key_b64(),
        server_signing_key_id: state.bot_signing_key.key_id().to_string(),
    })
}

pub async fn heartbeat(
    state: &crate::AppState,
    runtime_id: &str,
    metadata: Option<Value>,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE runtime_enrollments SET last_seen_at = CURRENT_TIMESTAMP, metadata_json = COALESCE(?, metadata_json) WHERE runtime_id = ?",
    )
    .bind(metadata.map(|m| m.to_string()))
    .bind(runtime_id)
    .execute(&state.pool)
    .await?;
    Ok(())
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RuntimeAssignmentView {
    pub bot_id: String,
    pub capsule_id: String,
    pub capsule_name: String,
    pub capsule_handle: String,
    pub capsule_version_id: Option<String>,
    pub capsule_version: Option<String>,
    pub status: String,
    pub assigned_at: DateTime<Utc>,
}

pub async fn list_assignments(
    pool: &SqlitePool,
    runtime_id: &str,
) -> Result<Vec<RuntimeAssignmentView>, ApiError> {
    let rows = sqlx::query(
        r#"
        SELECT a.bot_id, b.capsule_id, c.name AS capsule_name, c.handle AS capsule_handle,
               c.active_version_id AS capsule_version_id, v.version AS capsule_version,
               b.status, a.assigned_at
        FROM runtime_assignments a
        JOIN bot_identities b ON b.id = a.bot_id
        JOIN bot_capsules c ON c.id = b.capsule_id
        LEFT JOIN bot_capsule_versions v ON v.id = c.active_version_id
        WHERE a.runtime_id = ?
        ORDER BY a.assigned_at ASC
        "#,
    )
    .bind(runtime_id)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        out.push(RuntimeAssignmentView {
            bot_id: row.try_get("bot_id")?,
            capsule_id: row.try_get("capsule_id")?,
            capsule_name: row.try_get("capsule_name")?,
            capsule_handle: row.try_get("capsule_handle")?,
            capsule_version_id: row.try_get("capsule_version_id").ok(),
            capsule_version: row.try_get("capsule_version").ok(),
            status: row.try_get("status")?,
            assigned_at: row.try_get("assigned_at")?,
        });
    }
    Ok(out)
}

pub async fn active_runtime_id(pool: &SqlitePool) -> Result<Option<String>, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT runtime_id FROM runtime_enrollments WHERE status = 'active' ORDER BY created_at ASC LIMIT 1",
    )
    .fetch_optional(pool)
    .await?)
}

pub async fn create_job(
    pool: &SqlitePool,
    runtime_id: &str,
    bot_id: Option<&str>,
    capsule_version_id: Option<&str>,
    kind: &str,
    payload: Value,
) -> Result<String, ApiError> {
    let job_id = new_id("job");
    sqlx::query(
        "INSERT INTO runtime_jobs (id, runtime_id, bot_id, capsule_version_id, kind, payload_json) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&job_id)
    .bind(runtime_id)
    .bind(bot_id)
    .bind(capsule_version_id)
    .bind(kind)
    .bind(payload.to_string())
    .execute(pool)
    .await?;
    Ok(job_id)
}

pub async fn provision_bot_assignment(
    pool: &SqlitePool,
    bot_id: &str,
    capsule_id: &str,
) -> Result<String, ApiError> {
    let runtime_id = active_runtime_id(pool)
        .await?
        .ok_or_else(|| ApiError::Conflict("no_runtime_enrolled".to_string()))?;
    sqlx::query(
        "INSERT OR IGNORE INTO runtime_assignments (runtime_id, bot_id) VALUES (?, ?)",
    )
    .bind(&runtime_id)
    .bind(bot_id)
    .execute(pool)
    .await?;
    let nonce = random_token("nonce", 18);
    create_job(
        pool,
        &runtime_id,
        Some(bot_id),
        None,
        "runtime.provision_bot",
        json!({
            "botId": bot_id,
            "capsuleId": capsule_id,
            "nonce": nonce,
            "protocolVersion": RUNTIME_PROTOCOL_VERSION
        }),
    )
    .await?;
    Ok(nonce)
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct SubmitBotKeysRequest {
    pub bot_identity_pubkey: String,
    pub bot_command_pubkey: String,
    pub bot_mls_identity_pubkey: String,
    /// Base64url Ed25519 signature over the provisioning job nonce bytes.
    pub proof: String,
    pub version: Option<u64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SubmitBotKeysResponse {
    pub bot_id: String,
    pub version: u64,
    pub status: String,
    pub bot_token: String,
}

fn verify_proof(public_key_b64: &str, message: &[u8], signature_b64: &str) -> Result<(), ApiError> {
    let pub_bytes = URL_SAFE_NO_PAD
        .decode(public_key_b64)
        .map_err(|_| ApiError::BadRequest("invalid_identity_pubkey".to_string()))?;
    let pub_array: [u8; 32] = pub_bytes
        .try_into()
        .map_err(|_| ApiError::BadRequest("invalid_identity_pubkey".to_string()))?;
    let verifying = VerifyingKey::from_bytes(&pub_array)
        .map_err(|_| ApiError::BadRequest("invalid_identity_pubkey".to_string()))?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(signature_b64)
        .map_err(|_| ApiError::BadRequest("invalid_proof".to_string()))?;
    let sig_array: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| ApiError::BadRequest("invalid_proof".to_string()))?;
    verifying
        .verify(message, &Signature::from_bytes(&sig_array))
        .map_err(|_| ApiError::Forbidden("invalid_proof_of_possession".to_string()))
}

pub async fn submit_bot_keys(
    state: &crate::AppState,
    runtime_id: &str,
    bot_id: &str,
    req: SubmitBotKeysRequest,
) -> Result<SubmitBotKeysResponse, ApiError> {
    let assigned: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM runtime_assignments WHERE runtime_id = ? AND bot_id = ?",
    )
    .bind(runtime_id)
    .bind(bot_id)
    .fetch_optional(&state.pool)
    .await?;
    if assigned.is_none() {
        return Err(ApiError::Forbidden("bot_not_assigned_to_runtime".to_string()));
    }
    let job_row = sqlx::query(
        "SELECT id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' AND status IN ('pending','delivered') ORDER BY created_at DESC LIMIT 1",
    )
    .bind(bot_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::Conflict("no_pending_provision_job".to_string()))?;
    let job_id: String = job_row.try_get("id")?;
    let payload_raw: String = job_row.try_get("payload_json")?;
    let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
    let nonce = payload
        .get("nonce")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::Conflict("provision_job_missing_nonce".to_string()))?;
    verify_proof(&req.bot_identity_pubkey, nonce.as_bytes(), &req.proof)?;
    // Validate key encodings/lengths.
    for key in [
        &req.bot_identity_pubkey,
        &req.bot_command_pubkey,
        &req.bot_mls_identity_pubkey,
    ] {
        let bytes = URL_SAFE_NO_PAD
            .decode(key)
            .map_err(|_| ApiError::BadRequest("invalid_key_encoding".to_string()))?;
        if bytes.len() != 32 {
            return Err(ApiError::BadRequest("invalid_key_length".to_string()));
        }
    }
    let version = req.version.unwrap_or(1);
    let mut tx = state.pool.begin().await?;
    sqlx::query("UPDATE bot_key_bundles SET active = 0, rotated_at = CURRENT_TIMESTAMP WHERE bot_id = ? AND active = 1")
        .bind(bot_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        r#"
        INSERT INTO bot_key_bundles
            (id, bot_id, version, bot_identity_pubkey, bot_command_pubkey, bot_mls_identity_pubkey, active)
        VALUES (?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(bot_id, version) DO UPDATE SET
            bot_identity_pubkey = excluded.bot_identity_pubkey,
            bot_command_pubkey = excluded.bot_command_pubkey,
            bot_mls_identity_pubkey = excluded.bot_mls_identity_pubkey,
            active = 1,
            rotated_at = CURRENT_TIMESTAMP
        "#,
    )
    .bind(new_id("bkey"))
    .bind(bot_id)
    .bind(version as i64)
    .bind(&req.bot_identity_pubkey)
    .bind(&req.bot_command_pubkey)
    .bind(&req.bot_mls_identity_pubkey)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE bot_identities SET status = 'active', activated_at = CURRENT_TIMESTAMP, key_bundle_version = ? WHERE id = ?",
    )
    .bind(version as i64)
    .bind(bot_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE runtime_jobs SET status = 'acked', acked_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(&job_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let bot_token = crate::bot::auth::create_bot_credential(&state.pool, bot_id, "runtime-provision").await?;
    Ok(SubmitBotKeysResponse {
        bot_id: bot_id.to_string(),
        version,
        status: "active".to_string(),
        bot_token,
    })
}


pub async fn rotate_bot_keys(
    state: &crate::AppState,
    runtime_id: &str,
    bot_id: &str,
    req: SubmitBotKeysRequest,
) -> Result<SubmitBotKeysResponse, ApiError> {
    let assigned: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM runtime_assignments WHERE runtime_id = ? AND bot_id = ?",
    )
    .bind(runtime_id)
    .bind(bot_id)
    .fetch_optional(&state.pool)
    .await?;
    if assigned.is_none() {
        return Err(ApiError::Forbidden("bot_not_assigned_to_runtime".to_string()));
    }
    let current_version: Option<i64> = sqlx::query_scalar(
        "SELECT MAX(version) FROM bot_key_bundles WHERE bot_id = ?",
    )
    .bind(bot_id)
    .fetch_optional(&state.pool)
    .await?
    .flatten();
    let expected_version = current_version.unwrap_or(0) + 1;
    let version = req.version.unwrap_or(expected_version as u64) as i64;
    if version != expected_version {
        return Err(ApiError::ConflictWithDetails(
            "key_bundle_version_conflict".to_string(),
            json!({ "expectedVersion": expected_version, "currentVersion": current_version }),
        ));
    }
    let challenge = format!("atoll-bot-key-rotate-v1\0{bot_id}\0{version}");
    verify_proof(&req.bot_identity_pubkey, challenge.as_bytes(), &req.proof)?;
    for key in [
        &req.bot_identity_pubkey,
        &req.bot_command_pubkey,
        &req.bot_mls_identity_pubkey,
    ] {
        let bytes = URL_SAFE_NO_PAD
            .decode(key)
            .map_err(|_| ApiError::BadRequest("invalid_key_encoding".to_string()))?;
        if bytes.len() != 32 {
            return Err(ApiError::BadRequest("invalid_key_length".to_string()));
        }
    }
    let mut tx = state.pool.begin().await?;
    sqlx::query("UPDATE bot_key_bundles SET active = 0, rotated_at = CURRENT_TIMESTAMP WHERE bot_id = ? AND active = 1")
        .bind(bot_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        r#"
        INSERT INTO bot_key_bundles
            (id, bot_id, version, bot_identity_pubkey, bot_command_pubkey, bot_mls_identity_pubkey, active)
        VALUES (?, ?, ?, ?, ?, ?, 1)
        "#,
    )
    .bind(new_id("bkey"))
    .bind(bot_id)
    .bind(version)
    .bind(&req.bot_identity_pubkey)
    .bind(&req.bot_command_pubkey)
    .bind(&req.bot_mls_identity_pubkey)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE bot_identities SET status = 'active', key_bundle_version = ? WHERE id = ?",
    )
    .bind(version)
    .bind(bot_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE bot_credentials SET revoked_at = CURRENT_TIMESTAMP WHERE bot_id = ? AND revoked_at IS NULL",
    )
    .bind(bot_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let bot_token = crate::bot::auth::create_bot_credential(&state.pool, bot_id, "key-rotation").await?;
    let _ = crate::bot::util::audit(
        &state.pool,
        Some(runtime_id),
        "bot.keys.rotate",
        "bot",
        Some(bot_id),
        Some(json!({ "version": version })),
    )
    .await;
    Ok(SubmitBotKeysResponse {
        bot_id: bot_id.to_string(),
        version: version as u64,
        status: "active".to_string(),
        bot_token,
    })
}

pub async fn decrypt_active_bot_bundle_public_keys(
    pool: &SqlitePool,
    bot_id: &str,
) -> Result<Option<(String, String, String, i64)>, ApiError> {
    let row = sqlx::query(
        "SELECT version, bot_identity_pubkey, bot_command_pubkey, bot_mls_identity_pubkey FROM bot_key_bundles WHERE bot_id = ? AND active = 1 ORDER BY version DESC LIMIT 1",
    )
    .bind(bot_id)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(|r| {
        (
            r.get::<String, _>("bot_identity_pubkey"),
            r.get::<String, _>("bot_command_pubkey"),
            r.get::<String, _>("bot_mls_identity_pubkey"),
            r.get::<i64, _>("version"),
        )
    }))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}
