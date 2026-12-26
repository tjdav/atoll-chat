use crate::auth::AuthUser;
use crate::error::{ApiError, ErrorResponse};
use crate::invites::{self, CreateInviteOptions};
use crate::permissions::{perm, Permissions};
use crate::rate_limit::{self, RateLimitKey, Window};
use crate::AppState;
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateInviteRequest {
    pub max_uses: Option<i64>,
    pub expires_in_days: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CreateInviteResponse {
    pub id: String,
    pub code: String,
    pub max_uses: i64,
    pub current_uses: i64,
    #[schema(value_type = Option<String>, example = "2026-10-12T00:00:00Z")]
    pub expires_at: Option<DateTime<Utc>>,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListInvitesQuery {
    pub include_revoked: Option<bool>,
    pub created_by_me: Option<bool>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct InviteListItem {
    pub id: String,
    pub code: String,
    pub max_uses: i64,
    pub current_uses: i64,
    #[schema(value_type = Option<String>, example = "2026-10-12T00:00:00Z")]
    pub expires_at: Option<DateTime<Utc>>,
    #[schema(value_type = Option<String>, example = "2026-10-12T00:00:00Z")]
    pub revoked_at: Option<DateTime<Utc>>,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub created_at: DateTime<Utc>,
    pub created_by: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ListInvitesResponse {
    pub invites: Vec<InviteListItem>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ValidateInviteResponse {
    pub valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(value_type = Option<String>, example = "2026-10-12T00:00:00Z")]
    pub expires_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining_uses: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Short-lived proof that ALTCHA + invite validation succeeded. Pass to
    /// register/start and register/finish instead of a fresh ALTCHA payload.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invite_ticket: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ValidateInviteQuery {
    pub altcha: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ValidateInviteRequest {
    pub code: String,
    pub altcha: Option<String>,
}

async fn validate_invite_row(
    state: &AppState,
    code: &str,
) -> Result<ValidateInviteResponse, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT max_uses, current_uses, expires_at, revoked_at
        FROM server_invites
        WHERE code = ?
        "#,
    )
    .bind(code.trim())
    .fetch_optional(&state.pool)
    .await?;

    let row = match row {
        Some(r) => r,
        None => {
            return Ok(ValidateInviteResponse {
                valid: false,
                expires_at: None,
                remaining_uses: None,
                reason: Some("not_found".to_string()),
                invite_ticket: None,
            });
        }
    };

    use sqlx::Row;
    let max_uses: i64 = row.get("max_uses");
    let current_uses: i64 = row.get("current_uses");
    let expires_at: Option<DateTime<Utc>> = row.get("expires_at");
    let revoked_at: Option<DateTime<Utc>> = row.get("revoked_at");

    if revoked_at.is_some() {
        return Ok(ValidateInviteResponse {
            valid: false,
            expires_at: None,
            remaining_uses: None,
            reason: Some("revoked".to_string()),
            invite_ticket: None,
        });
    }

    let now = Utc::now();
    if let Some(exp) = expires_at {
        if exp < now {
            return Ok(ValidateInviteResponse {
                valid: false,
                expires_at: Some(exp),
                remaining_uses: None,
                reason: Some("expired".to_string()),
                invite_ticket: None,
            });
        }
    }

    if max_uses > 0 && current_uses >= max_uses {
        return Ok(ValidateInviteResponse {
            valid: false,
            expires_at,
            remaining_uses: Some(0),
            reason: Some("exhausted".to_string()),
            invite_ticket: None,
        });
    }

    let remaining_uses = if max_uses > 0 {
        Some(max_uses - current_uses)
    } else {
        None
    };

    Ok(ValidateInviteResponse {
        valid: true,
        expires_at,
        remaining_uses,
        reason: None,
        invite_ticket: None,
    })
}

async fn get_user_permissions(state: &AppState, user_id: &str) -> Result<Permissions, ApiError> {
    let raw_perms: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT r.permissions
        FROM user_roles ur
        JOIN roles r ON ur.role_id = r.id
        WHERE ur.user_id = ?
        "#,
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;

    let mut combined = Vec::new();
    for p_json in raw_perms {
        if let Ok(perms) = Permissions::from_json(&p_json) {
            combined.extend(perms.inner().clone());
        }
    }

    Ok(Permissions::from_json(
        &serde_json::to_string(&combined).unwrap_or_else(|_| "[]".to_string()),
    )
    .unwrap_or_else(|_| Permissions::from_json("[]").unwrap()))
}

/// POST /api/v1/admin/invites
#[utoipa::path(
    post,
    path = "/api/v1/admin/invites",
    tag = "Admin",
    summary = "Create server invite",
    description = "Creates a server-wide invite code. Distinct from room invites. See §7.3 and §8.3.",
    security(
        ("bearer_auth" = [])
    ),
    request_body = CreateInviteRequest,
    responses(
        (status = 201, description = "Server invite created successfully", body = CreateInviteResponse),
        (status = 400, description = "Invalid max_uses or expires_in_days parameter", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden or invite limit reached", body = ErrorResponse),
        (status = 429, description = "Rate limit exceeded", body = ErrorResponse)
    )
)]
pub async fn create_invite_handler(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<CreateInviteRequest>,
) -> Result<Json<CreateInviteResponse>, ApiError> {
    // 1. Rate limiting
    let decision_hourly = rate_limit::check(
        &state.pool,
        &state.config.rate_limits,
        RateLimitKey::InviteCreate {
            user_id: auth.user_id.clone(),
            window: Window::Hour,
        },
    )
    .await?;

    if !decision_hourly.allowed {
        return Err(ApiError::TooManyRequests {
            message: "invite creation rate limit exceeded".into(),
            reset_at: decision_hourly.reset_at,
        });
    }

    let decision_daily = rate_limit::check(
        &state.pool,
        &state.config.rate_limits,
        RateLimitKey::InviteCreate {
            user_id: auth.user_id.clone(),
            window: Window::Day,
        },
    )
    .await?;

    if !decision_daily.allowed {
        return Err(ApiError::TooManyRequests {
            message: "invite creation rate limit exceeded".into(),
            reset_at: decision_daily.reset_at,
        });
    }

    // 2. Permission checks
    let permissions = get_user_permissions(&state, &auth.user_id).await?;
    let has_unlimited = permissions.has(perm::INVITE_UNLIMITED);
    let has_limited = permissions.has(perm::INVITE_LIMITED);

    if !has_unlimited && !has_limited {
        return Err(ApiError::Forbidden("forbidden".to_string()));
    }

    // 3. Validation
    if let Some(uses) = body.max_uses {
        if !(0..=10000).contains(&uses) {
            return Err(ApiError::BadRequest(
                "max_uses must be between 0 and 10000".to_string(),
            ));
        }
    }

    if let Some(days) = body.expires_in_days {
        if !(0..=365).contains(&days) {
            return Err(ApiError::BadRequest(
                "expires_in_days must be between 0 and 365".to_string(),
            ));
        }
    }

    if !has_unlimited && has_limited {
        // Limited inviter checks
        let requested_uses = body.max_uses.unwrap_or(state.config.invite_default_uses);
        if requested_uses == 0 || requested_uses > state.config.invite_limited_max_uses {
            return Err(ApiError::Forbidden("forbidden".to_string()));
        }

        let open_count: i64 = sqlx::query_scalar(
            r#"
            SELECT COUNT(*) FROM server_invites
            WHERE created_by = ?
              AND revoked_at IS NULL
              AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
              AND (max_uses = 0 OR current_uses < max_uses)
            "#,
        )
        .bind(&auth.user_id)
        .fetch_one(&state.pool)
        .await?;

        if open_count >= state.config.invite_limited_max_open {
            return Err(ApiError::Forbidden("invite_limit_reached".to_string()));
        }
    }

    let invite = invites::create_invite(
        &state.pool,
        &auth.user_id,
        CreateInviteOptions {
            max_uses: body.max_uses,
            expires_in_days: body.expires_in_days,
        },
        &state.config,
    )
    .await?;

    let _ = crate::audit::log(
        &state.pool,
        Some(&auth.user_id),
        crate::audit::action::INVITE_CREATE,
        Some("invite"),
        Some(&invite.id),
        None,
    )
    .await;

    Ok(Json(CreateInviteResponse {
        id: invite.id,
        code: invite.code,
        max_uses: invite.max_uses,
        current_uses: invite.current_uses,
        expires_at: invite.expires_at,
        created_at: invite.created_at,
    }))
}

/// GET /api/v1/admin/invites
#[utoipa::path(
    get,
    path = "/api/v1/admin/invites",
    tag = "Admin",
    summary = "List server invites",
    description = "Fetches server-wide invites. Distinct from room invites. See §7.3 and §8.3.",
    security(
        ("bearer_auth" = [])
    ),
    params(
        ListInvitesQuery
    ),
    responses(
        (status = 200, description = "Server invites list retrieved successfully", body = ListInvitesResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    )
)]
pub async fn list_invites_handler(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(query): Query<ListInvitesQuery>,
) -> Result<Json<ListInvitesResponse>, ApiError> {
    let permissions = get_user_permissions(&state, &auth.user_id).await?;
    let has_unlimited = permissions.has(perm::INVITE_UNLIMITED);
    let has_limited = permissions.has(perm::INVITE_LIMITED);

    if !has_unlimited && !has_limited {
        return Err(ApiError::Forbidden("forbidden".to_string()));
    }

    let include_revoked = query.include_revoked.unwrap_or(false);
    let created_by_me = query.created_by_me.unwrap_or(false);

    let all_invites = invites::list_invites(&state.pool, include_revoked).await?;

    let filtered: Vec<InviteListItem> = all_invites
        .into_iter()
        .filter(|inv| {
            if !has_unlimited || created_by_me {
                inv.created_by.as_deref() == Some(&auth.user_id)
            } else {
                true
            }
        })
        .map(|inv| InviteListItem {
            id: inv.id,
            code: inv.code,
            max_uses: inv.max_uses,
            current_uses: inv.current_uses,
            expires_at: inv.expires_at,
            revoked_at: inv.revoked_at,
            created_at: inv.created_at,
            created_by: inv.created_by,
        })
        .collect();

    Ok(Json(ListInvitesResponse { invites: filtered }))
}

/// DELETE /api/v1/admin/invites/{id}
#[utoipa::path(
    delete,
    path = "/api/v1/admin/invites/{id}",
    tag = "Admin",
    summary = "Revoke server invite",
    description = "Revokes a server-wide invite by ID. See §7.3 and §8.3.",
    security(
        ("bearer_auth" = [])
    ),
    params(
        ("id" = String, Path, description = "Server invite ID to revoke")
    ),
    responses(
        (status = 204, description = "Server invite revoked successfully"),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Invite not found", body = ErrorResponse),
        (status = 409, description = "Invite already revoked", body = ErrorResponse)
    )
)]
pub async fn revoke_invite_handler(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let permissions = get_user_permissions(&state, &auth.user_id).await?;
    let has_unlimited = permissions.has(perm::INVITE_UNLIMITED);
    let has_limited = permissions.has(perm::INVITE_LIMITED);

    if !has_unlimited && !has_limited {
        return Err(ApiError::Forbidden("forbidden".to_string()));
    }

    let invite = invites::get_invite_by_id(&state.pool, &id).await?;
    let invite = match invite {
        Some(inv) => inv,
        None => return Err(ApiError::NotFound("invite_not_found".to_string())),
    };

    if !has_unlimited && invite.created_by.as_deref() != Some(&auth.user_id) {
        return Err(ApiError::NotFound("invite_not_found".to_string()));
    }

    let revoked = invites::revoke_invite(&state.pool, &id).await?;
    if revoked {
        let _ = crate::audit::log(
            &state.pool,
            Some(&auth.user_id),
            crate::audit::action::INVITE_REVOKE,
            Some("invite"),
            Some(&id),
            None,
        )
        .await;
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::Conflict("invite_already_revoked".to_string()))
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/invites/{code}",
    tag = "Public",
    summary = "Public invite validation",
    description = "Validate a server invite code publicly without consuming it. When ALTCHA is enabled, pass a solved payload in ?altcha= (Server Spec v3.0.4 §7.3, §8.1).",
    params(
        ("code" = String, Path, description = "Server invite code to validate"),
        ValidateInviteQuery
    ),
    responses(
        (status = 200, description = "Invite validation result", body = ValidateInviteResponse),
        (status = 400, description = "ALTCHA verification failed", body = ErrorResponse),
        (status = 429, description = "Rate limit exceeded", body = ErrorResponse)
    )
)]
pub async fn validate_invite_public_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Query(query): Query<ValidateInviteQuery>,
) -> Result<Json<ValidateInviteResponse>, ApiError> {
    let ip = rate_limit::extract_client_ip(&headers, &state.config);
    let decision = rate_limit::check(
        &state.pool,
        &state.config.rate_limits,
        RateLimitKey::InviteRedeem { ip },
    )
    .await?;

    if !decision.allowed {
        return Err(ApiError::TooManyRequests {
            message: "invite redemption rate limit exceeded".into(),
            reset_at: decision.reset_at,
        });
    }

    crate::routes::register::validate_altcha(&state.altcha_config, query.altcha.as_deref())?;
    Ok(Json(validate_invite_row(&state, &code).await?))
}

/// POST /api/v1/invites/validate
#[utoipa::path(
    post,
    path = "/api/v1/invites/validate",
    tag = "Public",
    summary = "Validate invite with ALTCHA",
    description = "Validate a server invite code without consuming it. Requires ALTCHA when enabled and issues a short-lived invite_ticket for the registration steps (Server Spec v3.0.4 §7.3, §8.1).",
    request_body = ValidateInviteRequest,
    responses(
        (status = 200, description = "Invite validation result", body = ValidateInviteResponse),
        (status = 400, description = "ALTCHA verification failed", body = ErrorResponse),
        (status = 429, description = "Rate limit exceeded", body = ErrorResponse)
    )
)]
pub async fn validate_invite_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ValidateInviteRequest>,
) -> Result<Json<ValidateInviteResponse>, ApiError> {
    let ip = rate_limit::extract_client_ip(&headers, &state.config);
    let decision = rate_limit::check(
        &state.pool,
        &state.config.rate_limits,
        RateLimitKey::InviteRedeem { ip },
    )
    .await?;

    if !decision.allowed {
        return Err(ApiError::TooManyRequests {
            message: "invite redemption rate limit exceeded".into(),
            reset_at: decision.reset_at,
        });
    }

    crate::routes::register::validate_altcha(&state.altcha_config, body.altcha.as_deref())?;
    let mut response = validate_invite_row(&state, &body.code).await?;
    if response.valid {
        let mut ticket_bytes = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut ticket_bytes);
        let ticket = URL_SAFE_NO_PAD.encode(ticket_bytes);
        state
            .registration_store
            .insert_invite_ticket(ticket.clone(), body.code.trim().to_string());
        response.invite_ticket = Some(ticket);
    }
    Ok(Json(response))
}
