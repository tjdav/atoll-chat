use axum::{extract::State, Json};
use serde::Serialize;
use utoipa::ToSchema;

use crate::{
    auth::AuthUser,
    error::{ApiError, ErrorResponse},
    recovery_code,
    AppState,
};

/// Number of one-time recovery codes issued per set.
pub const RECOVERY_CODE_COUNT: usize = 8;

#[derive(Debug, Serialize, ToSchema)]
pub struct RegenerateRecoveryCodesResponse {
    pub recovery_codes: Vec<String>,
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/recovery-codes/regenerate",
    tag = "User",
    summary = "Regenerate recovery codes",
    description = "Invalidates every previous recovery code and returns a fresh set once (Server Spec v3.0.4 §8.2).",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "New recovery codes", body = RegenerateRecoveryCodesResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    )
)]
pub async fn regenerate(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<RegenerateRecoveryCodesResponse>, ApiError> {
    crate::passkeys::require_stepup(&state.pool, &auth).await?;
    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|e| ApiError::Internal(e.into()))?;

    // Old codes stop working immediately; they stay as consumed rows for audit.
    sqlx::query(
        "UPDATE recovery_codes SET consumed_at = CURRENT_TIMESTAMP WHERE user_id = ? AND consumed_at IS NULL",
    )
    .bind(&auth.user_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| ApiError::Internal(e.into()))?;

    let mut recovery_codes = Vec::with_capacity(RECOVERY_CODE_COUNT);
    for _ in 0..RECOVERY_CODE_COUNT {
        let code = recovery_code::persist_for_user(&mut *tx, &auth.user_id)
            .await
            .map_err(|e| ApiError::Internal(e.into()))?;
        recovery_codes.push(code);
    }

    tx.commit()
        .await
        .map_err(|e| ApiError::Internal(e.into()))?;

    Ok(Json(RegenerateRecoveryCodesResponse { recovery_codes }))
}
