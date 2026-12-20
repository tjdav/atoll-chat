use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;
use webauthn_rs::prelude::{
    CredentialID, Passkey, PublicKeyCredential, RegisterPublicKeyCredential, Url, Uuid, Webauthn,
    WebauthnBuilder,
};

use crate::auth::AuthUser;
use crate::error::{ApiError, ErrorResponse};
use crate::passkeys::{PendingPasskeyAuthentication, PendingPasskeyRegistration};
use crate::AppState;

const RP_NAME: &str = "Atoll Chat";

fn webauthn(state: &AppState) -> Result<Webauthn, ApiError> {
    let origin = state
        .config
        .app_url
        .as_deref()
        .unwrap_or("http://localhost:8080");
    let origin = Url::parse(origin)
        .map_err(|_| ApiError::Internal(anyhow::anyhow!("invalid APP_URL for WebAuthn")))?;
    let rp_id = origin.domain().ok_or_else(|| {
        ApiError::Internal(anyhow::anyhow!(
            "APP_URL must be a domain (not an IP address) for WebAuthn"
        ))
    })?;
    WebauthnBuilder::new(rp_id, &origin)
        .and_then(|builder| builder.rp_name(RP_NAME).build())
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("WebAuthn configuration: {error}")))
}

async fn load_passkeys(state: &AppState, user_id: &str) -> Result<Vec<Passkey>, ApiError> {
    let rows: Vec<String> =
        sqlx::query_scalar("SELECT passkey FROM passkey_credentials WHERE user_id = ?")
            .bind(user_id)
            .fetch_all(&state.pool)
            .await?;
    rows.into_iter()
        .map(|raw| {
            serde_json::from_str::<Passkey>(&raw)
                .map_err(|error| ApiError::Internal(anyhow::Error::from(error)))
        })
        .collect()
}

fn random_id() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PasskeyRegisterStartRequest {
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PasskeyRegisterStartResponse {
    pub ceremony_id: String,
    #[schema(value_type = Object)]
    pub options: serde_json::Value,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PasskeyRegisterFinishRequest {
    pub ceremony_id: String,
    #[schema(value_type = Object)]
    pub credential: serde_json::Value,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PasskeyView {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PasskeyListResponse {
    pub passkeys: Vec<PasskeyView>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PasskeyRegisterFinishResponse {
    pub passkey: PasskeyView,
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/passkeys",
    tag = "User",
    summary = "List passkeys",
    description = "Lists the WebAuthn passkeys registered on the account. The credential material never leaves the server.",
    security(
        ("bearer_auth" = [])
    ),
    responses(
        (status = 200, description = "Passkeys listed", body = PasskeyListResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    )
)]
pub async fn list(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> Result<Json<PasskeyListResponse>, ApiError> {
    let rows: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT id, name, created_at, last_used_at FROM passkey_credentials WHERE user_id = ? ORDER BY created_at ASC",
    )
    .bind(&auth_user.user_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(PasskeyListResponse {
        passkeys: rows
            .into_iter()
            .map(|(id, name, created_at, last_used_at)| PasskeyView {
                id,
                name,
                created_at,
                last_used_at,
            })
            .collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/passkeys/register/start",
    tag = "User",
    summary = "Start passkey registration",
    description = "Starts a WebAuthn registration ceremony for the signed-in account. The ceremony state stays on the server.",
    security(
        ("bearer_auth" = [])
    ),
    request_body = PasskeyRegisterStartRequest,
    responses(
        (status = 200, description = "Registration options", body = PasskeyRegisterStartResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    )
)]
pub async fn register_start(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<PasskeyRegisterStartRequest>,
) -> Result<Json<PasskeyRegisterStartResponse>, ApiError> {
    let webauthn = webauthn(&state)?;

    let credential_ids: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT credential_id FROM passkey_credentials WHERE user_id = ?",
    )
    .bind(&auth_user.user_id)
    .fetch_all(&state.pool)
    .await?;
    let exclude: Vec<CredentialID> = credential_ids
        .into_iter()
        .map(|raw| CredentialID::from(raw))
        .collect();

    // Stable per-account user handle: the account id hashed to 16 bytes.
    let mut handle = [0u8; 16];
    handle.copy_from_slice(&Sha256::digest(auth_user.user_id.as_bytes())[..16]);
    let user_unique_id = Uuid::from_bytes(handle);
    let (options, reg_state) = webauthn
        .start_passkey_registration(
            user_unique_id,
            &auth_user.user_id,
            RP_NAME,
            Some(exclude),
        )
        .map_err(|error| ApiError::BadRequest(format!("passkey_registration_failed: {error}")))?;

    let ceremony_id = random_id();
    state.passkey_store.insert_registration(
        ceremony_id.clone(),
        PendingPasskeyRegistration {
            user_id: auth_user.user_id,
            name: body.name.unwrap_or_else(|| "Passkey".to_string()),
            state: reg_state,
            created_at: std::time::Instant::now(),
        },
    );

    Ok(Json(PasskeyRegisterStartResponse {
        ceremony_id,
        options: serde_json::to_value(options)
            .map_err(|error| ApiError::Internal(anyhow::Error::from(error)))?,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/passkeys/register/finish",
    tag = "User",
    summary = "Finish passkey registration",
    description = "Verifies the authenticator response for a registration ceremony and stores the passkey on the account.",
    security(
        ("bearer_auth" = [])
    ),
    request_body = PasskeyRegisterFinishRequest,
    responses(
        (status = 201, description = "Passkey registered", body = PasskeyRegisterFinishResponse),
        (status = 400, description = "Invalid ceremony or credential", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 409, description = "Credential already registered", body = ErrorResponse)
    )
)]
pub async fn register_finish(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<PasskeyRegisterFinishRequest>,
) -> Result<(StatusCode, Json<PasskeyRegisterFinishResponse>), ApiError> {
    let webauthn = webauthn(&state)?;
    let pending = state
        .passkey_store
        .take_registration(&body.ceremony_id)
        .ok_or_else(|| ApiError::BadRequest("invalid_or_expired_ceremony".to_string()))?;
    if pending.user_id != auth_user.user_id {
        return Err(ApiError::BadRequest(
            "invalid_or_expired_ceremony".to_string(),
        ));
    }

    let credential: RegisterPublicKeyCredential =
        serde_json::from_value(body.credential).map_err(|_| {
            ApiError::BadRequest("invalid_passkey_credential".to_string())
        })?;
    let passkey: Passkey = webauthn
        .finish_passkey_registration(&credential, &pending.state)
        .map_err(|error| {
            ApiError::BadRequest(format!("passkey_registration_failed: {error}"))
        })?;

    let credential_id: &[u8] = passkey.cred_id().as_ref();
    let existing: Option<String> =
        sqlx::query_scalar("SELECT id FROM passkey_credentials WHERE credential_id = ?")
            .bind(credential_id)
            .fetch_optional(&state.pool)
            .await?;
    if existing.is_some() {
        return Err(ApiError::Conflict(
            "credential_already_registered".to_string(),
        ));
    }

    let passkey_json = serde_json::to_string(&passkey)
        .map_err(|error| ApiError::Internal(anyhow::Error::from(error)))?;
    let id = random_id();
    let name = body.name.unwrap_or(pending.name);
    sqlx::query(
        "INSERT INTO passkey_credentials (id, user_id, credential_id, passkey, name) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&auth_user.user_id)
    .bind(credential_id)
    .bind(&passkey_json)
    .bind(&name)
    .execute(&state.pool)
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(PasskeyRegisterFinishResponse {
            passkey: PasskeyView {
                id,
                name,
                created_at: chrono::Utc::now().to_rfc3339(),
                last_used_at: None,
            },
        }),
    ))
}

#[utoipa::path(
    delete,
    path = "/api/v1/users/me/passkeys/{id}",
    tag = "User",
    summary = "Delete passkey",
    description = "Removes a passkey from the signed-in account.",
    security(
        ("bearer_auth" = [])
    ),
    responses(
        (status = 204, description = "Passkey removed"),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "Passkey not found", body = ErrorResponse)
    )
)]
pub async fn delete(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let result = sqlx::query("DELETE FROM passkey_credentials WHERE id = ? AND user_id = ?")
        .bind(&id)
        .bind(&auth_user.user_id)
        .execute(&state.pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound("passkey_not_found".to_string()));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AssertStartResponse {
    pub ceremony_id: String,
    #[schema(value_type = Object)]
    pub options: serde_json::Value,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct AssertFinishRequest {
    pub ceremony_id: String,
    #[schema(value_type = Object)]
    pub credential: serde_json::Value,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AssertFinishResponse {
    pub verified: bool,
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/passkeys/assert/start",
    tag = "User",
    summary = "Start passkey verification",
    description = "Starts a WebAuthn assertion for the signed-in account. A successful assertion unlocks the sensitive account actions for five minutes on this session.",
    security(
        ("bearer_auth" = [])
    ),
    responses(
        (status = 200, description = "Assertion options", body = AssertStartResponse),
        (status = 400, description = "No passkeys registered", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    )
)]
pub async fn assert_start(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> Result<Json<AssertStartResponse>, ApiError> {
    let webauthn = webauthn(&state)?;
    let passkeys = load_passkeys(&state, &auth_user.user_id).await?;
    if passkeys.is_empty() {
        return Err(ApiError::BadRequest("no_passkeys".to_string()));
    }
    let (options, auth_state) = webauthn
        .start_passkey_authentication(&passkeys)
        .map_err(|error| ApiError::BadRequest(format!("passkey_assertion_failed: {error}")))?;

    let ceremony_id = random_id();
    state.passkey_store.insert_authentication(
        ceremony_id.clone(),
        PendingPasskeyAuthentication {
            user_id: auth_user.user_id,
            session_id: auth_user.session_id,
            state: auth_state,
            created_at: std::time::Instant::now(),
        },
    );

    Ok(Json(AssertStartResponse {
        ceremony_id,
        options: serde_json::to_value(options)
            .map_err(|error| ApiError::Internal(anyhow::Error::from(error)))?,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/passkeys/assert/finish",
    tag = "User",
    summary = "Finish passkey verification",
    description = "Verifies the authenticator assertion and records a five-minute step-up for the session.",
    security(
        ("bearer_auth" = [])
    ),
    request_body = AssertFinishRequest,
    responses(
        (status = 200, description = "Assertion verified", body = AssertFinishResponse),
        (status = 400, description = "Invalid ceremony or credential", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    )
)]
pub async fn assert_finish(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<AssertFinishRequest>,
) -> Result<Json<AssertFinishResponse>, ApiError> {
    let webauthn = webauthn(&state)?;
    let pending = state
        .passkey_store
        .take_authentication(&body.ceremony_id)
        .ok_or_else(|| ApiError::BadRequest("invalid_or_expired_ceremony".to_string()))?;
    if pending.user_id != auth_user.user_id || pending.session_id != auth_user.session_id {
        return Err(ApiError::BadRequest(
            "invalid_or_expired_ceremony".to_string(),
        ));
    }

    let credential: PublicKeyCredential = serde_json::from_value(body.credential)
        .map_err(|_| ApiError::BadRequest("invalid_passkey_credential".to_string()))?;
    let result = webauthn
        .finish_passkey_authentication(&credential, &pending.state)
        .map_err(|error| ApiError::BadRequest(format!("passkey_assertion_failed: {error}")))?;

    // Persist the updated counter/backup flags when the authenticator reports
    // them, and record the last use either way.
    let credential_id: &[u8] = result.cred_id().as_ref();
    if let Some(raw) = sqlx::query_scalar::<_, String>(
        "SELECT passkey FROM passkey_credentials WHERE credential_id = ?",
    )
    .bind(credential_id)
    .fetch_optional(&state.pool)
    .await?
    {
        let mut passkey: Passkey = serde_json::from_str(&raw)
            .map_err(|error| ApiError::Internal(anyhow::Error::from(error)))?;
        if passkey.update_credential(&result) == Some(true) {
            let updated = serde_json::to_string(&passkey)
                .map_err(|error| ApiError::Internal(anyhow::Error::from(error)))?;
            sqlx::query(
                "UPDATE passkey_credentials SET passkey = ?, last_used_at = CURRENT_TIMESTAMP WHERE credential_id = ?",
            )
            .bind(updated)
            .bind(credential_id)
            .execute(&state.pool)
            .await?;
        } else {
            sqlx::query(
                "UPDATE passkey_credentials SET last_used_at = CURRENT_TIMESTAMP WHERE credential_id = ?",
            )
            .bind(credential_id)
            .execute(&state.pool)
            .await?;
        }
    }

    crate::passkeys::record_stepup(&state.pool, &auth_user.user_id, &auth_user.session_id).await?;

    Ok(Json(AssertFinishResponse { verified: true }))
}
