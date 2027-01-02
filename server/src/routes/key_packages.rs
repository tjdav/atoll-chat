use axum::{extract::State, http::StatusCode, Json};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use utoipa::ToSchema;

use crate::{
    auth::AuthUser,
    error::{ApiError, ErrorResponse},
    key_packages::{self, UnconsumedCount, UploadedKeyPackage},
    limits,
    rate_limit::{self, RateLimitKey, Window},
    AppState,
};

const SERVER_MAX_KEYPACKAGES_PER_DEVICE: i64 = 50;

#[derive(Debug, Deserialize, ToSchema)]
pub struct UploadPackageItem {
    pub client_id: String,
    pub cipher_suite: i64,
    /// Base64url encoded binary MLS KeyPackage (§7.5)
    #[schema(value_type = String, format = Binary)]
    pub key_package_data: String,
    #[serde(default)]
    pub is_last_resort: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UploadKeyPackagesRequest {
    pub packages: Vec<UploadPackageItem>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct UploadKeyPackagesResponse {
    pub uploaded: usize,
    pub unconsumed_count: u32,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ClaimKeyPackageRequest {
    pub user_id: Option<String>,
    pub bot_id: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct DeleteKeyPackagesRequest {
    pub client_id: String,
    /// RFC 3339 cutoff: only packages created before it are deleted. Omit to
    /// delete every unconsumed package for the device.
    pub before: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DeleteKeyPackagesResponse {
    pub deleted: u64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ClaimKeyPackageResponse {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    pub client_id: String,
    pub cipher_suite: i64,
    /// Base64url encoded binary MLS KeyPackage (§7.5)
    #[schema(value_type = String, format = Binary)]
    pub key_package_data: String,
    pub is_last_resort: bool,
}

#[utoipa::path(
    post,
    path = "/api/v1/keypackages",
    tag = "Keypackages",
    summary = "Upload MLS KeyPackages (§7.5)",
    description = "Uploads a batch of binary MLS KeyPackages for the authenticated user's devices (§7.5). Implementation-defined API route.",
    security(("bearer_auth" = [])),
    request_body = UploadKeyPackagesRequest,
    responses(
        (status = 201, description = "KeyPackages uploaded", body = UploadKeyPackagesResponse),
        (status = 400, description = "Invalid client ID, cipher suite, or package data", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 409, description = "Per-device limit reached", body = ErrorResponse)
    )
)]
pub async fn upload(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(payload): Json<UploadKeyPackagesRequest>,
) -> Result<(StatusCode, Json<UploadKeyPackagesResponse>), ApiError> {
    if payload.packages.is_empty() {
        return Err(ApiError::BadRequest("empty_batch".into()));
    }

    if payload.packages.len() > 50 {
        return Err(ApiError::BadRequest("batch_size_exceeded".into()));
    }

    // Collect distinct client_ids to validate ownership
    let mut client_ids = HashSet::new();

    for item in &payload.packages {
        // client_id validation: 16-64 chars, alphanumeric + _ + -
        let cid = item.client_id.trim();
        if cid.len() < 16 || cid.len() > 64 {
            return Err(ApiError::BadRequest("invalid_client_id".into()));
        }
        if !cid
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return Err(ApiError::BadRequest("invalid_client_id".into()));
        }

        // cipher_suite validation: 1..=255
        if !(1..=255).contains(&item.cipher_suite) {
            return Err(ApiError::BadRequest("invalid_cipher_suite".into()));
        }

        // key_package_data validation: valid base64 decoding to 1B..=64KB
        let decoded = STANDARD
            .decode(&item.key_package_data)
            .map_err(|_| ApiError::BadRequest("invalid_key_package_data".into()))?;

        if decoded.is_empty() || decoded.len() > 65536 {
            return Err(ApiError::BadRequest("invalid_key_package_data".into()));
        }

        client_ids.insert(cid.to_string());
    }

    // Verify each client_id is owned by the authenticated user
    for cid in &client_ids {
        let device_exists: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM devices WHERE user_id = ? AND client_id = ?")
                .bind(&auth.user_id)
                .bind(cid)
                .fetch_optional(&state.pool)
                .await?;

        if device_exists.is_none() {
            return Err(ApiError::BadRequest("unknown_client_id".into()));
        }
    }

    // Get instance limit for keypackages_per_device, clamped to SERVER_MAX_KEYPACKAGES_PER_DEVICE
    let effective_limits = limits::get_limits(&state.pool, &state.server_hard_max).await?;
    let per_device_limit = effective_limits
        .keypackages_per_device
        .min(SERVER_MAX_KEYPACKAGES_PER_DEVICE);

    let domain_packages: Vec<UploadedKeyPackage> = payload
        .packages
        .into_iter()
        .map(|item| UploadedKeyPackage {
            client_id: item.client_id,
            cipher_suite: item.cipher_suite,
            key_package_data: STANDARD
                .decode(&item.key_package_data)
                .expect("already decoded"),
            is_last_resort: item.is_last_resort,
        })
        .collect();

    let uploaded_summaries = key_packages::upload_key_packages(
        &state.pool,
        &auth.user_id,
        domain_packages,
        per_device_limit,
    )
    .await?;

    let count_res = key_packages::count_unconsumed(&state.pool, &auth.user_id).await?;

    Ok((
        StatusCode::CREATED,
        Json(UploadKeyPackagesResponse {
            uploaded: uploaded_summaries.len(),
            unconsumed_count: count_res.total,
        }),
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/keypackages/count",
    tag = "Keypackages",
    summary = "Get unconsumed KeyPackages count (§7.5)",
    description = "Returns the count of available unconsumed MLS KeyPackages for the authenticated user (§7.5). Implementation-defined API route.",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Unconsumed KeyPackages count", body = UnconsumedCount),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    )
)]
pub async fn count(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<key_packages::UnconsumedCount>, ApiError> {
    let unconsumed = key_packages::count_unconsumed(&state.pool, &auth.user_id).await?;
    Ok(Json(unconsumed))
}

#[utoipa::path(
    post,
    path = "/api/v1/keypackages/claim",
    tag = "Keypackages",
    summary = "Claim an unconsumed KeyPackage (§7.5)",
    description = "Claims an available MLS KeyPackage for a target user (§7.5). Implementation-defined API route.",
    security(("bearer_auth" = [])),
    request_body = ClaimKeyPackageRequest,
    responses(
        (status = 200, description = "KeyPackage claimed", body = ClaimKeyPackageResponse),
        (status = 400, description = "User ID required", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 404, description = "No keypackages available for user", body = ErrorResponse),
        (status = 429, description = "Rate limit exceeded", body = ErrorResponse)
    )
)]
pub async fn claim(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(payload): Json<ClaimKeyPackageRequest>,
) -> Result<Json<ClaimKeyPackageResponse>, ApiError> {
    let target_user_id = payload.user_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let target_bot_id = payload.bot_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    match (target_user_id, target_bot_id) {
        (Some(_), Some(_)) => {
            return Err(ApiError::BadRequest("user_id_or_bot_id_required".into()))
        }
        (None, None) => return Err(ApiError::BadRequest("user_id required".into())),
        _ => {}
    }

    // Rate limiting: minute window
    let decision_min = rate_limit::check(
        &state.pool,
        &state.config.rate_limits,
        RateLimitKey::KpClaim {
            user_id: auth.user_id.clone(),
            window: Window::Minute,
        },
    )
    .await?;

    if !decision_min.allowed {
        return Err(ApiError::TooManyRequests {
            message: "keypackage claim rate limit (minute) exceeded".into(),
            reset_at: decision_min.reset_at,
        });
    }

    // Rate limiting: hour window
    let decision_hour = rate_limit::check(
        &state.pool,
        &state.config.rate_limits,
        RateLimitKey::KpClaim {
            user_id: auth.user_id.clone(),
            window: Window::Hour,
        },
    )
    .await?;

    if !decision_hour.allowed {
        return Err(ApiError::TooManyRequests {
            message: "keypackage claim rate limit (hourly) exceeded".into(),
            reset_at: decision_hour.reset_at,
        });
    }

    let claimed = if let Some(bot_id) = target_bot_id {
        key_packages::claim_key_package_for_bot(&state.pool, bot_id).await?
    } else {
        key_packages::claim_key_package(&state.pool, target_user_id.unwrap()).await?
    };

    let response = ClaimKeyPackageResponse {
        id: claimed.id,
        user_id: claimed.user_id,
        bot_id: claimed.bot_id,
        client_id: claimed.client_id,
        cipher_suite: claimed.cipher_suite,
        key_package_data: STANDARD.encode(&claimed.key_package_data),
        is_last_resort: claimed.is_last_resort,
    };

    Ok(Json(response))
}

#[utoipa::path(
    delete,
    path = "/api/v1/keypackages",
    tag = "Keypackages",
    summary = "Delete unconsumed KeyPackages (§7.5)",
    description = "Deletes the authenticated device's unconsumed MLS KeyPackages, optionally only those created before a cutoff. Used for client-side key-package rotation. Implementation-defined API route.",
    security(("bearer_auth" = [])),
    request_body = DeleteKeyPackagesRequest,
    responses(
        (status = 200, description = "KeyPackages deleted", body = DeleteKeyPackagesResponse),
        (status = 400, description = "Invalid client ID or cutoff", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    )
)]
pub async fn delete(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(payload): Json<DeleteKeyPackagesRequest>,
) -> Result<Json<DeleteKeyPackagesResponse>, ApiError> {
    let client_id = payload.client_id.trim();
    if client_id.len() < 16
        || client_id.len() > 64
        || !client_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(ApiError::BadRequest("invalid_client_id".into()));
    }

    let device_exists: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM devices WHERE user_id = ? AND client_id = ?")
            .bind(&auth.user_id)
            .bind(client_id)
            .fetch_optional(&state.pool)
            .await?;
    if device_exists.is_none() {
        return Err(ApiError::BadRequest("unknown_client_id".into()));
    }

    let before = match payload.before.as_deref() {
        Some(value) if !value.trim().is_empty() => Some(
            chrono::DateTime::parse_from_rfc3339(value.trim())
                .map_err(|_| ApiError::BadRequest("invalid_before".into()))?
                .with_timezone(&chrono::Utc),
        ),
        _ => None,
    };

    let deleted =
        key_packages::delete_unconsumed(&state.pool, &auth.user_id, client_id, before).await?;

    Ok(Json(DeleteKeyPackagesResponse { deleted }))
}
