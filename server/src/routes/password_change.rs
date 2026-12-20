use crate::audit;
use crate::error::{ApiError, ErrorResponse};
use crate::identity::token_bytes;
use crate::key_transparency::log::append_user_rotation_leaf;
use crate::opaque::DefaultCipherSuite;
use crate::password_change::{PendingRotation, FRESH_SESSION_WINDOW};
use crate::rate_limit::{self, RateLimitKey};
use crate::sync::envelope::{publish_user_event, UserEventEnvelope};
use crate::AppState;
use axum::{extract::State, http::StatusCode, Json};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use opaque_ke::{RegistrationRequest, RegistrationUpload, ServerRegistration};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Instant;
use utoipa::ToSchema;

/// Domain separation tag for the rotation payload.
pub const ROTATION_PAYLOAD_TAG: &[u8] = b"atoll-identity-rotation-v1";

#[derive(Debug, Deserialize, ToSchema)]
pub struct ChangeStartRequest {
    pub registration_request: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ChangeStartResponse {
    pub rotation_id: String,
    pub registration_response: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ChangeFinishRequest {
    pub rotation_id: String,
    pub registration_upload: String,
    pub new_identity_pubkey: String,
    pub old_signature: String,
    pub new_signature: String,
}

fn decode_base64(value: &str) -> Result<Vec<u8>, ApiError> {
    let trimmed = value.trim();
    URL_SAFE_NO_PAD
        .decode(trimmed)
        .or_else(|_| STANDARD.decode(trimmed))
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(trimmed))
        .map_err(|_| ApiError::BadRequest("invalid_base64".to_string()))
}

/// Canonical signed bytes: length-prefixed, domain-separated fields.
pub fn rotation_payload(
    user_id: &str,
    new_identity_pubkey: &[u8; 32],
    upload_hash: &[u8; 32],
    rotation_id: &str,
) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(ROTATION_PAYLOAD_TAG);
    for part in [
        user_id.as_bytes(),
        &new_identity_pubkey[..],
        &upload_hash[..],
        rotation_id.as_bytes(),
    ] {
        out.extend_from_slice(&(part.len() as u32).to_be_bytes());
        out.extend_from_slice(part);
    }
    out
}

fn verify_signature(public_key: &str, signature: &str, payload: &[u8]) -> bool {
    let Ok(public_key) = decode_base64(public_key) else {
        return false;
    };
    let Ok(signature) = decode_base64(signature) else {
        return false;
    };
    let (Ok(public_key), Ok(signature)) = (
        <[u8; 32]>::try_from(public_key.as_slice()),
        <[u8; 64]>::try_from(signature.as_slice()),
    ) else {
        return false;
    };
    let Ok(verifying) = VerifyingKey::from_bytes(&public_key) else {
        return false;
    };
    verifying
        .verify_strict(payload, &Signature::from_bytes(&signature))
        .is_ok()
}

/// A password change requires a session created within the freshness window.
async fn require_fresh_session(state: &AppState, auth: &crate::auth::AuthUser) -> Result<(), ApiError> {
    let fresh: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sessions WHERE id = ? AND revoked_at IS NULL AND created_at > datetime('now', ?)",
    )
    .bind(&auth.session_id)
    .bind(format!("-{} seconds", FRESH_SESSION_WINDOW.as_secs()))
    .fetch_one(&state.pool)
    .await?;
    if fresh == 0 {
        return Err(ApiError::Unauthorized("reauth_required".to_string()));
    }
    Ok(())
}

async fn enforce_rate_limit(state: &AppState, user_id: &str) -> Result<(), ApiError> {
    let decision = rate_limit::check(
        &state.pool,
        &state.config.rate_limits,
        RateLimitKey::PasswordChange {
            user_id: user_id.to_string(),
        },
    )
    .await?;
    if !decision.allowed {
        return Err(ApiError::TooManyRequests {
            message: "rate_limited".to_string(),
            reset_at: decision.reset_at,
        });
    }
    Ok(())
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/password/change/start",
    tag = "Auth",
    summary = "Start a password change",
    description = "Starts OPAQUE re-registration for a new password on a fresh session (docs/identity-rotation.md).",
    request_body = ChangeStartRequest,
    responses(
        (status = 200, description = "Registration challenge", body = ChangeStartResponse),
        (status = 400, description = "Invalid registration request", body = ErrorResponse),
        (status = 401, description = "Unauthorized or re-authentication required", body = ErrorResponse),
        (status = 429, description = "Rate limited", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn change_start(
    State(state): State<AppState>,
    auth: crate::auth::AuthUser,
    Json(body): Json<ChangeStartRequest>,
) -> Result<Json<ChangeStartResponse>, ApiError> {
    require_fresh_session(&state, &auth).await?;
    crate::passkeys::require_stepup(&state.pool, &auth).await?;
    enforce_rate_limit(&state, &auth.user_id).await?;

    let request_bytes = decode_base64(&body.registration_request)?;
    let opaque_request = RegistrationRequest::<DefaultCipherSuite>::deserialize(&request_bytes)
        .map_err(|e| ApiError::BadRequest(format!("invalid registration request: {e}")))?;

    let credential_id = token_bytes(&auth.username_token)
        .map_err(|_| ApiError::BadRequest("invalid_username_token".to_string()))?;

    let result = ServerRegistration::<DefaultCipherSuite>::start(
        &state.opaque_server.setup,
        opaque_request,
        &credential_id[..],
    )
    .map_err(|e| ApiError::BadRequest(format!("OPAQUE registration start failed: {e}")))?;

    let mut rand_bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut rand_bytes);
    let rotation_id = format!("rot_{}", URL_SAFE_NO_PAD.encode(rand_bytes));

    state.password_change_store.insert(
        rotation_id.clone(),
        PendingRotation {
            user_id: auth.user_id.clone(),
            created_at: Instant::now(),
        },
    );

    Ok(Json(ChangeStartResponse {
        rotation_id,
        registration_response: STANDARD.encode(result.message.serialize()),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/password/change/finish",
    tag = "Auth",
    summary = "Finish a password change",
    description = "Completes OPAQUE re-registration, updates the identity key, appends a KT leaf and revokes sessions (docs/identity-rotation.md).",
    request_body = ChangeFinishRequest,
    responses(
        (status = 204, description = "Password and identity rotated"),
        (status = 400, description = "Invalid upload or signature", body = ErrorResponse),
        (status = 401, description = "Unauthorized or re-authentication required", body = ErrorResponse),
        (status = 404, description = "Unknown or expired rotation", body = ErrorResponse),
        (status = 409, description = "The stored identity changed", body = ErrorResponse),
        (status = 429, description = "Rate limited", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn change_finish(
    State(state): State<AppState>,
    auth: crate::auth::AuthUser,
    Json(body): Json<ChangeFinishRequest>,
) -> Result<StatusCode, ApiError> {
    require_fresh_session(&state, &auth).await?;
    crate::passkeys::require_stepup(&state.pool, &auth).await?;
    enforce_rate_limit(&state, &auth.user_id).await?;

    let pending = state
        .password_change_store
        .take(&body.rotation_id)
        .ok_or_else(|| ApiError::NotFound("unknown_rotation_id".to_string()))?;
    if pending.user_id != auth.user_id {
        return Err(ApiError::NotFound("unknown_rotation_id".to_string()));
    }

    let upload_bytes = decode_base64(&body.registration_upload)?;
    if upload_bytes.is_empty() {
        return Err(ApiError::BadRequest("invalid_registration_upload".to_string()));
    }
    let upload = RegistrationUpload::<DefaultCipherSuite>::deserialize(&upload_bytes)
        .map_err(|_| ApiError::BadRequest("invalid_registration_upload".to_string()))?;

    let new_pubkey_bytes = decode_base64(&body.new_identity_pubkey)?;
    let new_pubkey: [u8; 32] = new_pubkey_bytes
        .as_slice()
        .try_into()
        .map_err(|_| ApiError::BadRequest("invalid_identity_pubkey".to_string()))?;

    let stored_identity: String = sqlx::query_scalar("SELECT identity_pubkey FROM users WHERE id = ?")
        .bind(&auth.user_id)
        .fetch_one(&state.pool)
        .await?;
    if stored_identity.trim().is_empty() {
        return Err(ApiError::Conflict("identity_not_set".to_string()));
    }

    let upload_hash: [u8; 32] = Sha256::digest(&upload_bytes).into();
    let payload = rotation_payload(&auth.user_id, &new_pubkey, &upload_hash, &body.rotation_id);
    if !verify_signature(&stored_identity, &body.old_signature, &payload)
        || !verify_signature(&body.new_identity_pubkey, &body.new_signature, &payload)
    {
        return Err(ApiError::BadRequest("invalid_rotation_signature".to_string()));
    }

    let server_registration = ServerRegistration::<DefaultCipherSuite>::finish(upload);
    let opaque_registration_bytes = server_registration.serialize().to_vec();

    let mut tx = state.pool.begin().await?;

    sqlx::query("UPDATE users SET opaque_registration = ?, identity_pubkey = ? WHERE id = ?")
        .bind(&opaque_registration_bytes)
        .bind(&body.new_identity_pubkey)
        .bind(&auth.user_id)
        .execute(&mut *tx)
        .await?;

    let username_token: String = sqlx::query_scalar("SELECT username_token FROM users WHERE id = ?")
        .bind(&auth.user_id)
        .fetch_one(&mut *tx)
        .await?;

    let leaf_index = if state.config.key_transparency_enabled {
        Some(
            append_user_rotation_leaf(
                &mut tx,
                &auth.user_id,
                &username_token,
                &body.new_identity_pubkey,
                "password-rotation",
            )
            .await?,
        )
    } else {
        None
    };

    let session_rows: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM sessions WHERE user_id = ? AND revoked_at IS NULL")
            .bind(&auth.user_id)
            .fetch_all(&mut *tx)
            .await?;

    sqlx::query(
        "UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revoked_at IS NULL",
    )
    .bind(&auth.user_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    for (session_id,) in session_rows {
        let envelope = UserEventEnvelope::new(
            "session.revoked",
            0,
            serde_json::json!({ "session_id": session_id, "reason": "password-rotation" }),
        );
        let _ = publish_user_event(&state.publisher, &auth.user_id, &envelope).await;
    }

    let _ = audit::log(
        &state.pool,
        Some(&auth.user_id),
        audit::action::IDENTITY_ROTATE,
        Some("user"),
        Some(&auth.user_id),
        Some(serde_json::json!({ "leaf_index": leaf_index })),
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}
