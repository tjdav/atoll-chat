use crate::altcha::{verify_altcha_payload, AltchaConfig};
use crate::error::{ApiError, ErrorResponse};
use crate::identity::{token_bytes, validate_encrypted_display, validate_token};
use crate::invites::{self, InviteError};
use crate::opaque::DefaultCipherSuite;
use crate::recovery_code;
use crate::registration::PendingRegistration;
use crate::session;
use crate::AppState;
use axum::{extract::State, Json};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use opaque_ke::{RegistrationRequest, RegistrationUpload, ServerRegistration};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::time::Instant;
use subtle::ConstantTimeEq;
use tracing::info;
use utoipa::ToSchema;

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AltchaParameters {
    pub algorithm: String,
    pub cost: u32,
    #[serde(rename = "keyLength")]
    pub key_length: Option<u32>,
    #[serde(rename = "keyPrefix")]
    pub key_prefix: Option<String>,
    pub nonce: String,
    pub salt: String,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AltchaChallengeResponse {
    pub parameters: AltchaParameters,
    pub signature: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RegisterStartRequest {
    pub lookup_token: Option<String>,
    pub username_token: Option<String>,
    /// Base64url encoded OPAQUE registration request (Server Spec v3.0.4 §6.2)
    #[schema(value_type = String, format = Byte)]
    pub registration_request: String,
    pub altcha: Option<String>,
    /// Device identity for the session issued at registration.
    pub client_id: Option<String>,
    pub platform: Option<String>,
    /// Short-lived proof from POST /invites/validate after ALTCHA + invite validation.
    pub invite_ticket: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RegisterStartResponse {
    pub registration_id: String,
    /// Base64url encoded OPAQUE registration response (Server Spec v3.0.4 §6.2)
    #[schema(value_type = String, format = Byte)]
    pub registration_response: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RegisterFinishRequest {
    pub registration_id: String,
    /// Base64url encoded OPAQUE registration upload (Server Spec v3.0.4 §6.2)
    #[schema(value_type = String, format = Byte)]
    pub registration_upload: String,
    /// Base64url encoded Ed25519 identity public key (§7.11)
    pub identity_pubkey: Option<String>,
    /// Optional base64url X25519 user encryption public key (bot-spec-v1 §2.3).
    pub encryption_pubkey: Option<String>,
    pub invite_code: Option<String>,
    /// Required for the first (owner) registration when the operator set
    /// OWNER_CLAIM_TOKEN.
    pub owner_claim_token: Option<String>,
    pub encrypted_display: Option<String>,
    pub altcha: Option<String>,
    /// Short-lived proof from POST /invites/validate after ALTCHA + invite validation.
    pub invite_ticket: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RegisterFinishResponse {
    pub user_id: String,
    pub username_token: String,
    pub is_owner: bool,
    pub session_token: String,
    pub recovery_codes: Vec<String>,
}

pub(crate) fn validate_altcha(
    altcha_config: &AltchaConfig,
    altcha_payload: Option<&str>,
) -> Result<(), ApiError> {
    if !altcha_config.enabled {
        return Ok(());
    }

    let payload = match altcha_payload {
        Some(p) if !p.trim().is_empty() => p,
        _ => return Err(ApiError::BadRequest("altcha_required".to_string())),
    };

    match verify_altcha_payload(altcha_config, payload) {
        Ok(true) => Ok(()),
        _ => Err(ApiError::BadRequest("invalid_altcha".to_string())),
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/auth/register/challenge",
    tag = "Public",
    summary = "ALTCHA challenge",
    description = "Obtain ALTCHA proof-of-work challenge for account registration (Server Spec v3.0.4 §6.3, §8.1).",
    responses(
        (status = 200, description = "Challenge created successfully", body = AltchaChallengeResponse),
        (status = 404, description = "ALTCHA disabled", body = ErrorResponse)
    )
)]
pub async fn register_challenge(
    State(state): State<AppState>,
) -> Result<Json<altcha::Challenge>, ApiError> {
    if !state.altcha_config.enabled {
        return Err(ApiError::NotFound("altcha_disabled".to_string()));
    }

    let options = altcha::CreateChallengeOptions {
        algorithm: state.altcha_config.algorithm.clone(),
        cost: state.altcha_config.cost,
        hmac_signature_secret: Some(state.altcha_config.hmac_secret.clone()),
        hmac_key_signature_secret: Some(state.altcha_config.hmac_secret.clone()),
        ..Default::default()
    };

    let challenge = altcha::create_challenge(options)
        .map_err(|e| ApiError::Internal(anyhow::anyhow!("failed to create challenge: {e}")))?;

    Ok(Json(challenge))
}

fn decode_base64(s: &str) -> Result<Vec<u8>, ApiError> {
    STANDARD
        .decode(s)
        .or_else(|_| URL_SAFE_NO_PAD.decode(s))
        .map_err(|_| ApiError::BadRequest("invalid base64 payload".to_string()))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/register/start",
    tag = "Public",
    summary = "Registration start",
    description = "Initiate OPAQUE registration flow with user lookup token and registration request (Server Spec v3.0.4 §6.2).",
    request_body = RegisterStartRequest,
    responses(
        (status = 200, description = "Registration initiated successfully", body = RegisterStartResponse),
        (status = 400, description = "Invalid request or ALTCHA verification failed", body = ErrorResponse),
        (status = 409, description = "Username token already taken", body = ErrorResponse)
    )
)]
pub async fn register_start(
    State(state): State<AppState>,
    body_val: Json<serde_json::Value>,
) -> Result<Json<RegisterStartResponse>, ApiError> {
    let obj = body_val
        .as_object()
        .ok_or_else(|| ApiError::BadRequest("invalid request body".to_string()))?;

    // Token split: raw token field must not be sent to server
    if obj.contains_key("token") {
        return Err(ApiError::BadRequest("token_not_accepted".to_string()));
    }

    let body: RegisterStartRequest = serde_json::from_value(body_val.0)
        .map_err(|e| ApiError::BadRequest(format!("invalid json body: {e}")))?;

    // 1. Validate lookup_token format
    let lookup_token = match body.lookup_token.or(body.username_token) {
        Some(ref tok) if !tok.trim().is_empty() => tok.trim().to_string(),
        _ => return Err(ApiError::BadRequest("missing_field".to_string())),
    };

    if validate_token(&lookup_token).is_err() {
        return Err(ApiError::BadRequest("invalid_username_token".to_string()));
    }

    // 2. Validate ALTCHA or the short-lived invite-validation ticket.
    let invite_ticket = body
        .invite_ticket
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref ticket) = invite_ticket {
        if state.registration_store.invite_ticket_code(ticket).is_none() {
            return Err(ApiError::BadRequest("invalid_invite_ticket".to_string()));
        }
    } else {
        validate_altcha(&state.altcha_config, body.altcha.as_deref())?;
    }

    // 3. Extract credential_id bytes from lookup_token
    let credential_id = token_bytes(&lookup_token)
        .map_err(|_| ApiError::BadRequest("invalid_username_token".to_string()))?;

    // 4. Validate registration_request
    let req_bytes = decode_base64(&body.registration_request)?;
    if req_bytes.is_empty() {
        return Err(ApiError::BadRequest(
            "registration_request cannot be empty".to_string(),
        ));
    }

    // 5. Check if user with username_token (lookup_token) already exists and deleted_at IS NULL
    let existing_user: Option<(String,)> =
        sqlx::query_as("SELECT id FROM users WHERE username_token = ? AND deleted_at IS NULL")
            .bind(&lookup_token)
            .fetch_optional(&state.pool)
            .await?;

    if existing_user.is_some() {
        return Err(ApiError::Conflict("username_taken".to_string()));
    }

    // 6. OPAQUE start using credential_id bytes
    let opaque_req = RegistrationRequest::<DefaultCipherSuite>::deserialize(&req_bytes)
        .map_err(|e| ApiError::BadRequest(format!("invalid registration request: {e}")))?;

    let result = ServerRegistration::<DefaultCipherSuite>::start(
        &state.opaque_server.setup,
        opaque_req,
        &credential_id[..],
    )
    .map_err(|e| ApiError::BadRequest(format!("OPAQUE registration start failed: {e}")))?;

    // 7. Store correlation state
    let mut rand_bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut rand_bytes);
    let registration_id = URL_SAFE_NO_PAD.encode(rand_bytes);

    let pending = PendingRegistration {
        username_token: lookup_token.clone(),
        credential_id,
        client_id: body.client_id.clone(),
        platform: body.platform.clone(),
        created_at: Instant::now(),
        invite_ticket,
    };

    state
        .registration_store
        .insert(registration_id.clone(), pending);

    // 8. Base64 encode registration_response
    let registration_response_bytes = result.message.serialize();
    let registration_response = STANDARD.encode(registration_response_bytes);

    Ok(Json(RegisterStartResponse {
        registration_id,
        registration_response,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/register/finish",
    tag = "Public",
    summary = "Registration finish",
    description = "Complete OPAQUE registration flow with registration upload and optional invite code (Server Spec v3.0.4 §6.2).",
    request_body = RegisterFinishRequest,
    responses(
        (status = 200, description = "Registration completed successfully", body = RegisterFinishResponse),
        (status = 400, description = "Invalid registration upload or parameters", body = ErrorResponse),
        (status = 403, description = "Invalid or expired invite code required for non-owner registration", body = ErrorResponse)
    )
)]
pub async fn register_finish(
    State(state): State<AppState>,
    body_val: Json<serde_json::Value>,
) -> Result<Json<RegisterFinishResponse>, ApiError> {
    let obj = body_val
        .as_object()
        .ok_or_else(|| ApiError::BadRequest("invalid request body".to_string()))?;

    // Token split: raw token field must not be sent to server
    if obj.contains_key("token") {
        return Err(ApiError::BadRequest("token_not_accepted".to_string()));
    }

    let body: RegisterFinishRequest = serde_json::from_value(body_val.0)
        .map_err(|e| ApiError::BadRequest(format!("invalid json body: {e}")))?;
    // 1. Take pending registration from store
    let pending = state
        .registration_store
        .take(&body.registration_id)
        .ok_or_else(|| ApiError::BadRequest("unknown_registration_id".to_string()))?;

    // 2. Validate ALTCHA or the invite-validation ticket bound to this registration.
    let ticket_code = if let Some(ref pending_ticket) = pending.invite_ticket {
        let body_ticket = body
            .invite_ticket
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ApiError::BadRequest("invalid_invite_ticket".to_string()))?;
        if body_ticket != pending_ticket {
            return Err(ApiError::BadRequest("invalid_invite_ticket".to_string()));
        }
        let entry = state
            .registration_store
            .take_invite_ticket(pending_ticket)
            .ok_or_else(|| ApiError::BadRequest("invalid_invite_ticket".to_string()))?;
        Some(entry.invite_code)
    } else {
        validate_altcha(&state.altcha_config, body.altcha.as_deref())?;
        None
    };

    // 3. Validate encrypted_display if present
    let encrypted_display = if let Some(ref disp) = body.encrypted_display {
        let trimmed = disp.trim();
        if trimmed.is_empty() {
            None
        } else {
            if validate_encrypted_display(trimmed).is_err() {
                return Err(ApiError::BadRequest(
                    "invalid_encrypted_display".to_string(),
                ));
            }
            Some(trimmed.to_string())
        }
    } else {
        None
    };

    // 4. Decode registration upload bytes
    let upload_bytes = decode_base64(&body.registration_upload)?;

    // 5. Deserialize RegistrationUpload
    let upload = RegistrationUpload::<DefaultCipherSuite>::deserialize(&upload_bytes)
        .map_err(|e| ApiError::BadRequest(format!("invalid registration upload: {e}")))?;

    // 6. OPAQUE finish
    let server_registration = ServerRegistration::<DefaultCipherSuite>::finish(upload);
    let opaque_registration_bytes = server_registration.serialize().to_vec();

    // Check user count to determine bootstrap/owner state
    let user_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&state.pool)
        .await?;

    let is_owner = user_count == 0;

    if is_owner {
        // Controlled bootstrap: when the operator configured a claim token,
        // the first registration must present it (used by the PaaS claim
        // link). Unset keeps the classic open bootstrap.
        if let Some(expected) = state.config.owner_claim_token.as_deref() {
            let provided = body.owner_claim_token.as_deref().unwrap_or("").trim();
            let matches: bool = provided
                .as_bytes()
                .ct_eq(expected.as_bytes())
                .into();
            if !matches {
                return Err(ApiError::Forbidden(
                    "invalid owner claim token".to_string(),
                ));
            }
        }
    } else {
        // Invite required
        let invite_code = body
            .invite_code
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ApiError::Forbidden("invalid or expired invite".to_string()))?;
        if let Some(ref validated_code) = ticket_code {
            if validated_code != invite_code {
                return Err(ApiError::Forbidden("invalid or expired invite".to_string()));
            }
        }

        // Validate and consume invite using the invite module
        invites::validate_and_consume_invite(&state.pool, invite_code)
            .await
            .map_err(|e| match e {
                InviteError::NotFound
                | InviteError::Revoked
                | InviteError::Expired
                | InviteError::Exhausted => {
                    ApiError::Forbidden("invalid or expired invite".to_string())
                }
                InviteError::Database(err) => ApiError::Internal(err.into()),
                InviteError::CodeGenerationFailed => {
                    ApiError::Internal(anyhow::anyhow!("code generation failed"))
                }
            })?;
    }

    // 7. Begin DB Transaction for user creation
    let mut tx = state.pool.begin().await?;

    // Generate user_id (16 random bytes -> 22 char base64url string)
    let mut id_bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut id_bytes);
    let user_id = URL_SAFE_NO_PAD.encode(id_bytes);

    let initial_identity_pubkey = body.identity_pubkey.as_deref().unwrap_or("");

    // Insert user into DB
    sqlx::query(
        r#"
        INSERT INTO users (id, username_token, encrypted_display, opaque_registration, identity_pubkey, profile_version)
        VALUES (?, ?, ?, ?, ?, 1)
        "#,
    )
    .bind(&user_id)
    .bind(&pending.username_token)
    .bind(&encrypted_display)
    .bind(&opaque_registration_bytes)
    .bind(initial_identity_pubkey)
    .execute(&mut *tx)
    .await?;

    // Append leaf to Key Transparency log if enabled
    if state.config.key_transparency_enabled {
        let hash = crate::key_transparency::merkle::leaf_hash(
            &pending.username_token,
            initial_identity_pubkey,
        );
        sqlx::query(
            r#"
            INSERT INTO key_transparency_log (user_id, username_token, identity_pubkey, leaf_hash, encryption_pubkey, encryption_key_version)
            VALUES (?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&user_id)
        .bind(&pending.username_token)
        .bind(initial_identity_pubkey)
        .bind(&hash[..])
        .bind(body.encryption_pubkey.as_deref())
        .bind(if body.encryption_pubkey.is_some() { Some(1i64) } else { None })
        .execute(&mut *tx)
        .await?;
    }
    if let Some(ref enc_pub) = body.encryption_pubkey {
        if !enc_pub.is_empty() {
            sqlx::query(
                "INSERT INTO user_encryption_keys (user_id, version, pubkey, kt_leaf_index) VALUES (?, 1, ?, NULL)",
            )
            .bind(&user_id)
            .bind(enc_pub)
            .execute(&mut *tx)
            .await?;
        }
    }

    if is_owner {
        let owner_role: Option<(String,)> =
            sqlx::query_as("SELECT id FROM roles WHERE name = 'owner'")
                .fetch_optional(&mut *tx)
                .await?;

        if let Some((role_id,)) = owner_role {
            sqlx::query("INSERT OR IGNORE INTO user_roles (user_id, role_id, granted_by) VALUES (?, ?, NULL)")
                .bind(&user_id)
                .bind(&role_id)
                .execute(&mut *tx)
                .await?;
            info!("bootstrap: user {} assigned owner role", user_id);
        }
    }

    // Generate and persist 8 initial recovery codes inside the transaction
    let mut recovery_codes = Vec::with_capacity(8);
    for _ in 0..8 {
        let code = recovery_code::persist_for_user(&mut *tx, &user_id).await?;
        recovery_codes.push(code);
    }

    // Register this client as a device so the session issued below can post
    // messages immediately (the message routes validate sender_client_id).
    // A brand-new user has no other devices, so no device.added event is needed.
    let device_id = if let Some(client_id) = pending.client_id.as_deref() {
        let mut id_bytes = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut id_bytes);
        let dev_id = URL_SAFE_NO_PAD.encode(id_bytes);
        sqlx::query(
            "INSERT INTO devices (id, user_id, client_id, platform) VALUES (?, ?, ?, ?)",
        )
        .bind(&dev_id)
        .bind(&user_id)
        .bind(client_id)
        .bind(pending.platform.as_deref().unwrap_or("web"))
        .execute(&mut *tx)
        .await?;
        Some(dev_id)
    } else {
        None
    };

    // Create initial session inside the transaction
    let session_token_info =
        session::create_session(&mut *tx, &user_id, device_id.as_deref(), state.config.session_expiry_days).await?;

    // Log safety compliance: raw session_token and recovery_codes are never printed to tracing/logs.
    let session_token = session_token_info.raw;

    tx.commit().await?;

    if is_owner {
        let _ = crate::audit::log(
            &state.pool,
            None,
            crate::audit::action::BOOTSTRAP_OWNER,
            Some("user"),
            Some(&user_id),
            None,
        )
        .await;
    }

    Ok(Json(RegisterFinishResponse {
        user_id,
        username_token: pending.username_token,
        is_owner,
        session_token,
        recovery_codes,
    }))
}
