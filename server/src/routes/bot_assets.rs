use crate::auth::AuthUser;
use crate::bot::assets::{
    self, AssetView, BindAssetRequest, RewrapAssetKeyRequest, UploadAssetRequest,
};
use crate::error::{ApiError, ErrorResponse};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde_json::Value;

#[utoipa::path(
    post,
    path = "/api/v1/capsules/{capsule_id}/assets",
    tag = "Bot Assets",
    params(("capsule_id" = String, Path, description = "Capsule ID")),
    request_body = UploadAssetRequest,
    responses(
        (status = 201, description = "Asset uploaded", body = AssetView),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 413, description = "Asset too large", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn upload(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(capsule_id): Path<String>,
    Json(req): Json<UploadAssetRequest>,
) -> Result<(StatusCode, Json<AssetView>), ApiError> {
    let view = assets::upload_asset(&state, &capsule_id, &auth.user_id, req).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[utoipa::path(
    get,
    path = "/api/v1/capsules/{capsule_id}/assets/{asset_id}",
    tag = "Bot Assets",
    params(
        ("capsule_id" = String, Path, description = "Capsule ID"),
        ("asset_id" = String, Path, description = "Asset ID")
    ),
    responses(
        (status = 200, description = "Encrypted asset blob metadata and ciphertext", body = AssetView),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((capsule_id, asset_id)): Path<(String, String)>,
) -> Result<Json<AssetView>, ApiError> {
    Ok(Json(
        assets::get_asset_for_user(&state, &capsule_id, &asset_id, &auth.user_id).await?,
    ))
}

#[utoipa::path(
    put,
    path = "/api/v1/capsules/{capsule_id}/versions/{version}/assets/{slot_id}",
    tag = "Bot Assets",
    params(
        ("capsule_id" = String, Path, description = "Capsule ID"),
        ("version" = String, Path, description = "Capsule version"),
        ("slot_id" = String, Path, description = "Asset slot ID")
    ),
    request_body = BindAssetRequest,
    responses(
        (status = 200, description = "Slot bound (data write; version unchanged)"),
        (status = 400, description = "Slot/asset mismatch", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bind(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((capsule_id, version, slot_id)): Path<(String, String, String)>,
    Json(req): Json<BindAssetRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        assets::bind_asset_slot(
            &state,
            &capsule_id,
            &version,
            &slot_id,
            &auth.user_id,
            req,
        )
        .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/capsules/{capsule_id}/versions/{version}/assets",
    tag = "Bot Assets",
    params(
        ("capsule_id" = String, Path, description = "Capsule ID"),
        ("version" = String, Path, description = "Capsule version")
    ),
    responses(
        (status = 200, description = "Slot bindings"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_bindings(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((capsule_id, version)): Path<(String, String)>,
) -> Result<Json<Vec<Value>>, ApiError> {
    Ok(Json(
        assets::list_asset_bindings(&state, &capsule_id, &version, &auth.user_id).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/capsules/{capsule_id}/assets/{asset_id}/wraps",
    tag = "Bot Assets",
    params(
        ("capsule_id" = String, Path, description = "Capsule ID"),
        ("asset_id" = String, Path, description = "Asset ID")
    ),
    request_body = RewrapAssetKeyRequest,
    responses(
        (status = 200, description = "Content key wrap stored"),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn add_wrap(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((capsule_id, asset_id)): Path<(String, String)>,
    Json(req): Json<RewrapAssetKeyRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        assets::add_asset_key_wrap(&state, &capsule_id, &asset_id, &auth.user_id, req).await?,
    ))
}
