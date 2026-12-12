use crate::auth::AuthUser;
use crate::error::{ApiError, ErrorResponse};
use crate::rate_limit::{self, RateLimitKey};
use crate::session;
use crate::AppState;
use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    Json,
};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use utoipa::ToSchema;

/// Link lifetime in seconds.
pub const LINK_TTL_SECONDS: i64 = 300;
const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PLATFORMS: [&str; 4] = ["web", "ios", "android", "desktop"];

#[derive(Debug, Deserialize, ToSchema)]
pub struct StartLinkRequest {
    pub client_id: String,
    pub platform: String,
    /// base64url 32-byte X25519 public key of the new device.
    pub ephemeral_pubkey: String,
    /// base64url SHA-256 of the 128-bit link secret (never sent itself).
    pub secret_hash: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct StartLinkResponse {
    pub link_id: String,
    /// Human confirmation code derived from the ephemeral public key.
    pub code: String,
    pub expires_at: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct LinkStatusResponse {
    pub status: String,
    /// Ephemeral X25519 public key of the new device (public; needed by the approver to seal the bundle).
    pub ephemeral_pubkey: String,
    /// Platform of the requesting device, for the approver's confirmation.
    pub platform: String,
    /// Human confirmation code; both devices must show the same value.
    pub code: String,
    pub approver_pubkey: Option<String>,
    pub sealed_bundle: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ApproveLinkRequest {
    pub code: String,
    /// base64url 32-byte X25519 public key of the approving device.
    pub approver_pubkey: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ApproveLinkResponse {
    pub session_token: String,
    /// Device row created for the new device; the linked client stores it locally.
    pub device_id: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UploadBundleRequest {
    pub sealed_bundle: String,
}

fn decode_base64(value: &str) -> Result<Vec<u8>, ApiError> {
    URL_SAFE_NO_PAD
        .decode(value.trim())
        .map_err(|_| ApiError::BadRequest("invalid_base64".to_string()))
}

fn random_b64(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buffer);
    URL_SAFE_NO_PAD.encode(buffer)
}

/// Eight-character Crockford code derived from the new device's public key.
/// Both devices can compute it, so a user can compare them out of band.
pub fn link_code(ephemeral_pubkey: &[u8]) -> String {
    let digest = Sha256::digest(ephemeral_pubkey);
    let mut bits = 0u64;
    for byte in digest.iter().take(5) {
        bits = (bits << 8) | u64::from(*byte);
    }
    let mut code = String::new();
    for index in (0..8).rev() {
        code.push(CROCKFORD[((bits >> (index * 5)) & 0x1f) as usize] as char);
        if index == 4 {
            code.push('-');
        }
    }
    code
}

fn link_secret(headers: &HeaderMap) -> Result<Vec<u8>, ApiError> {
    let value = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let secret = value
        .strip_prefix("Link ")
        .ok_or_else(|| ApiError::Unauthorized("link_secret_required".to_string()))?;
    let bytes = decode_base64(secret)?;
    if bytes.len() != 32 {
        return Err(ApiError::Unauthorized("link_secret_required".to_string()));
    }
    Ok(bytes)
}

fn secret_matches(secret: &[u8], stored: &[u8]) -> bool {
    Sha256::digest(secret).as_slice().ct_eq(stored).into()
}

fn validate_client_id(client_id: &str) -> Result<(), ApiError> {
    let valid = (16..=64).contains(&client_id.len())
        && client_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if valid {
        Ok(())
    } else {
        Err(ApiError::BadRequest(
            "client_id must be 16-64 characters (alphanumeric, underscore, dash)".to_string(),
        ))
    }
}

struct LinkRow {
    client_id: String,
    platform: String,
    code: String,
    ephemeral_pubkey: String,
    approver_pubkey: Option<String>,
    approver_session_id: Option<String>,
    session_id: Option<String>,
    sealed_bundle: Option<String>,
    status: String,
    expired: bool,
}

async fn load_link(state: &AppState, link_id: &str) -> Result<(LinkRow, Vec<u8>), ApiError> {
    let row = sqlx::query_as::<_, (String, String, Vec<u8>, Option<String>, Option<String>, Option<String>, Option<String>, String, bool, String)>(
        r#"
        SELECT client_id, platform, secret_hash, approver_pubkey, approver_session_id, session_id,
               sealed_bundle, status, expires_at <= datetime('now') AS expired, ephemeral_pubkey
        FROM device_links WHERE id = ?
        "#,
    )
    .bind(link_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("link_not_found".to_string()))?;

    Ok((
        LinkRow {
            client_id: row.0,
            platform: row.1,
            code: sqlx::query_scalar("SELECT code FROM device_links WHERE id = ?")
                .bind(link_id)
                .fetch_one(&state.pool)
                .await?,
            approver_pubkey: row.3,
            approver_session_id: row.4,
            session_id: row.5,
            sealed_bundle: row.6,
            status: row.7,
            expired: row.8,
            ephemeral_pubkey: row.9,
        },
        row.2,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/devices/link",
    tag = "Devices",
    summary = "Start linking a new device",
    description = "Creates a short-lived link record; the server stores only the hash of the link secret (docs/device-linking.md).",
    request_body = StartLinkRequest,
    responses(
        (status = 201, description = "Link created", body = StartLinkResponse),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 429, description = "Rate limited", body = ErrorResponse)
    )
)]
pub async fn start_link(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<StartLinkRequest>,
) -> Result<(StatusCode, Json<StartLinkResponse>), ApiError> {
    let ip = rate_limit::extract_client_ip(&headers, &state.config);
    let decision = rate_limit::check(
        &state.pool,
        &state.config.rate_limits,
        RateLimitKey::DeviceLink { ip },
    )
    .await?;
    if !decision.allowed {
        return Err(ApiError::TooManyRequests {
            message: "rate_limited".to_string(),
            reset_at: decision.reset_at,
        });
    }

    validate_client_id(&body.client_id)?;
    if !PLATFORMS.contains(&body.platform.as_str()) {
        return Err(ApiError::BadRequest("invalid_platform".to_string()));
    }
    let ephemeral_pubkey = decode_base64(&body.ephemeral_pubkey)?;
    if ephemeral_pubkey.len() != 32 {
        return Err(ApiError::BadRequest("invalid_ephemeral_pubkey".to_string()));
    }
    let secret_hash = decode_base64(&body.secret_hash)?;
    if secret_hash.len() != 32 {
        return Err(ApiError::BadRequest("invalid_secret_hash".to_string()));
    }

    // Opportunistically drop expired links.
    sqlx::query("DELETE FROM device_links WHERE expires_at <= datetime('now')")
        .execute(&state.pool)
        .await?;

    let link_id = format!("lnk_{}", random_b64(16));
    let code = link_code(&ephemeral_pubkey);
    sqlx::query(
        r#"
        INSERT INTO device_links (id, client_id, platform, ephemeral_pubkey, secret_hash, code, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now', ?))
        "#,
    )
    .bind(&link_id)
    .bind(&body.client_id)
    .bind(&body.platform)
    .bind(&body.ephemeral_pubkey)
    .bind(&secret_hash)
    .bind(&code)
    .bind(format!("+{LINK_TTL_SECONDS} seconds"))
    .execute(&state.pool)
    .await?;

    let expires_at: String = sqlx::query_scalar("SELECT expires_at FROM device_links WHERE id = ?")
        .bind(&link_id)
        .fetch_one(&state.pool)
        .await?;

    Ok((StatusCode::CREATED, Json(StartLinkResponse { link_id, code, expires_at })))
}

#[utoipa::path(
    get,
    path = "/api/v1/devices/link/{id}",
    tag = "Devices",
    summary = "Poll a device link",
    description = "Requires `Authorization: Link <secret>`. Returns the approval state and, once approved, the sealed bundle.",
    params(("id" = String, Path, description = "Link ID")),
    responses(
        (status = 200, description = "Link status", body = LinkStatusResponse),
        (status = 401, description = "Missing or invalid link secret", body = ErrorResponse),
        (status = 404, description = "Unknown link", body = ErrorResponse)
    )
)]
pub async fn link_status(
    State(state): State<AppState>,
    Path(link_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<LinkStatusResponse>, ApiError> {
    let secret = link_secret(&headers)?;
    let (link, stored_hash) = load_link(&state, &link_id).await?;
    if !secret_matches(&secret, &stored_hash) {
        return Err(ApiError::Unauthorized("invalid_link_secret".to_string()));
    }

    let status = if link.expired {
        "expired"
    } else {
        link.status.as_str()
    };
    let approved = status == "approved";
    Ok(Json(LinkStatusResponse {
        status: status.to_string(),
        ephemeral_pubkey: link.ephemeral_pubkey,
        platform: link.platform,
        code: link.code,
        approver_pubkey: if approved { link.approver_pubkey } else { None },
        sealed_bundle: if approved { link.sealed_bundle } else { None },
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/devices/link/{id}/approve",
    tag = "Devices",
    summary = "Approve a device link",
    description = "The signed-in device confirms the code and mints a session for the new device.",
    params(("id" = String, Path, description = "Link ID")),
    request_body = ApproveLinkRequest,
    responses(
        (status = 200, description = "Session created for the new device", body = ApproveLinkResponse),
        (status = 400, description = "Invalid code", body = ErrorResponse),
        (status = 404, description = "Unknown or expired link", body = ErrorResponse),
        (status = 409, description = "Already approved", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn approve_link(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(link_id): Path<String>,
    Json(body): Json<ApproveLinkRequest>,
) -> Result<Json<ApproveLinkResponse>, ApiError> {
    let (link, _) = load_link(&state, &link_id).await?;
    if link.expired || link.status != "pending" {
        return Err(ApiError::NotFound("link_expired".to_string()));
    }
    if link.approver_pubkey.is_some() {
        return Err(ApiError::Conflict("already_approved".to_string()));
    }
    let stored_code: String = sqlx::query_scalar("SELECT code FROM device_links WHERE id = ?")
        .bind(&link_id)
        .fetch_one(&state.pool)
        .await?;
    if body.code.trim().to_uppercase() != stored_code {
        return Err(ApiError::BadRequest("invalid_code".to_string()));
    }
    let approver_pubkey = decode_base64(&body.approver_pubkey)?;
    if approver_pubkey.len() != 32 {
        return Err(ApiError::BadRequest("invalid_approver_pubkey".to_string()));
    }

    let existing: Option<String> = sqlx::query_scalar("SELECT id FROM devices WHERE client_id = ?")
        .bind(&link.client_id)
        .fetch_optional(&state.pool)
        .await?;
    if existing.is_some() {
        return Err(ApiError::Conflict("device_already_linked".to_string()));
    }

    let device_id = format!("dev_{}", random_b64(16));
    sqlx::query("INSERT INTO devices (id, user_id, client_id, platform) VALUES (?, ?, ?, ?)")
        .bind(&device_id)
        .bind(&auth.user_id)
        .bind(&link.client_id)
        .bind(&link.platform)
        .execute(&state.pool)
        .await?;

    let token = session::create_session(
        &state.pool,
        &auth.user_id,
        Some(&device_id),
        state.config.session_expiry_days,
    )
    .await?;
    let session_id: String = sqlx::query_scalar("SELECT id FROM sessions WHERE token_hash = ?")
        .bind(&token.hash)
        .fetch_one(&state.pool)
        .await?;

    sqlx::query(
        "UPDATE device_links SET approver_pubkey = ?, approver_session_id = ?, device_id = ?, session_id = ? WHERE id = ?",
    )
    .bind(&body.approver_pubkey)
    .bind(&auth.session_id)
    .bind(&device_id)
    .bind(&session_id)
    .bind(&link_id)
    .execute(&state.pool)
    .await?;

    Ok(Json(ApproveLinkResponse {
        session_token: token.raw,
        device_id,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/devices/link/{id}/bundle",
    tag = "Devices",
    summary = "Upload the sealed bundle",
    description = "The approving session uploads the end-to-end sealed key bundle for the new device.",
    params(("id" = String, Path, description = "Link ID")),
    request_body = UploadBundleRequest,
    responses(
        (status = 204, description = "Bundle stored"),
        (status = 403, description = "Not the approving session", body = ErrorResponse),
        (status = 404, description = "Unknown or expired link", body = ErrorResponse),
        (status = 409, description = "Bundle already uploaded", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn upload_bundle(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(link_id): Path<String>,
    Json(body): Json<UploadBundleRequest>,
) -> Result<StatusCode, ApiError> {
    let (link, _) = load_link(&state, &link_id).await?;
    if link.expired || link.status != "pending" {
        return Err(ApiError::NotFound("link_expired".to_string()));
    }
    if link.approver_session_id.as_deref() != Some(auth.session_id.as_str()) {
        return Err(ApiError::Forbidden("not_the_approver".to_string()));
    }
    if link.sealed_bundle.is_some() {
        return Err(ApiError::Conflict("bundle_already_uploaded".to_string()));
    }
    decode_base64(&body.sealed_bundle)?;

    sqlx::query(
        "UPDATE device_links SET sealed_bundle = ?, status = 'approved', approved_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(&body.sealed_bundle)
    .bind(&link_id)
    .execute(&state.pool)
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    delete,
    path = "/api/v1/devices/link/{id}",
    tag = "Devices",
    summary = "Cancel a device link",
    description = "The new device cancels with its link secret; any session minted for it is revoked.",
    params(("id" = String, Path, description = "Link ID")),
    responses(
        (status = 204, description = "Cancelled"),
        (status = 401, description = "Missing or invalid link secret", body = ErrorResponse),
        (status = 404, description = "Unknown link", body = ErrorResponse)
    )
)]
pub async fn cancel_link(
    State(state): State<AppState>,
    Path(link_id): Path<String>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let secret = link_secret(&headers)?;
    let (link, stored_hash) = load_link(&state, &link_id).await?;
    if !secret_matches(&secret, &stored_hash) {
        return Err(ApiError::Unauthorized("invalid_link_secret".to_string()));
    }

    if let Some(session_id) = link.session_id {
        let user_id: Option<String> = sqlx::query_scalar("SELECT user_id FROM sessions WHERE id = ?")
            .bind(&session_id)
            .fetch_optional(&state.pool)
            .await?;
        if let Some(user_id) = user_id {
            let _ = session::revoke_session(&state.pool, &user_id, &session_id).await;
        }
    }
    sqlx::query("UPDATE device_links SET status = 'cancelled' WHERE id = ?")
        .bind(&link_id)
        .execute(&state.pool)
        .await?;

    Ok(StatusCode::NO_CONTENT)
}
