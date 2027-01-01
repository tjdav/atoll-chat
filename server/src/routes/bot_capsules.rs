use crate::auth::AuthUser;
use crate::bot::auth::BotAuth;
use crate::bot::capsules::{
    self, BuildCatalogQuery, BuildComposeRequest, BuildMatchRequest, BuildPreviewRequest,
    CapsuleVersionView, CapsuleView, DeployCapsuleRequest,
};
use crate::error::{ApiError, ErrorResponse};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use utoipa::ToSchema;

#[utoipa::path(
    get,
    path = "/api/v1/bots/{bot_id}",
    tag = "Bot API",
    params(("bot_id" = String, Path, description = "Bot ID")),
    responses(
        (status = 200, description = "Public bot metadata and declarations"),
        (status = 403, description = "Bot not accessible", body = ErrorResponse),
        (status = 404, description = "Bot not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_public_bot(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(bot_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        capsules::public_bot_metadata(&state.pool, &bot_id, &auth.user_id).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/capsules/build/catalog",
    tag = "Bot Capsules",
    params(
        ("capabilities" = Option<String>, Query, description = "Comma-separated capability filter"),
        ("kind" = Option<String>, Query, description = "Primitive kind filter"),
        ("locale" = Option<String>, Query, description = "Locale for recipe metadata"),
        ("category" = Option<String>, Query, description = "Recipe category filter"),
        ("tag" = Option<String>, Query, description = "Recipe tag filter")
    ),
    responses(
        (status = 200, description = "Read-only builder catalog (primitives and recipe metadata)"),
        (status = 400, description = "Invalid query", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Capsules disabled", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn build_catalog(
    State(state): State<AppState>,
    _auth: AuthUser,
    Query(query): Query<BuildCatalogQuery>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(capsules::build_catalog(&state, query).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/capsules/build/match",
    tag = "Bot Capsules",
    request_body = BuildMatchRequest,
    responses(
        (status = 200, description = "Match result"),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 403, description = "Capsules disabled", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn build_match(
    State(state): State<AppState>,
    _auth: AuthUser,
    Json(req): Json<BuildMatchRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(capsules::build_match(&state, req).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/capsules/build/compose",
    tag = "Bot Capsules",
    request_body = BuildComposeRequest,
    responses(
        (status = 200, description = "Composition proposal"),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn build_compose(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<BuildComposeRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(capsules::build_compose(&state, &auth.user_id, req).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/capsules/build/preview",
    tag = "Bot Capsules",
    request_body = BuildPreviewRequest,
    responses(
        (status = 200, description = "Preview result"),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn build_preview(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<BuildPreviewRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(capsules::build_preview(&state, &auth.user_id, req).await?))
}


#[utoipa::path(
    post,
    path = "/api/v1/capsules/build/compile",
    tag = "Bot Capsules",
    responses(
        (status = 200, description = "Compiled manifest/preview from server-mediated engine compile"),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 409, description = "Capsule or bot key not ready", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn build_compile(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(capsules::build_compile(&state, &auth.user_id, body).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/capsules",
    tag = "Bot Capsules",
    request_body = DeployCapsuleRequest,
    responses(
        (status = 201, description = "Capsule created in provisioning state", body = CapsuleView),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 401, description = "Unauthorized", body = ErrorResponse),
        (status = 409, description = "Conflict (quota/runtime)", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn deploy(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<DeployCapsuleRequest>,
) -> Result<(axum::http::StatusCode, Json<CapsuleView>), ApiError> {
    let view = capsules::deploy_capsule(&state, &auth.user_id, req).await?;
    Ok((axum::http::StatusCode::CREATED, Json(view)))
}

#[utoipa::path(
    get,
    path = "/api/v1/capsules",
    tag = "Bot Capsules",
    responses(
        (status = 200, description = "Owned Capsules", body = Vec<CapsuleView>),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<Vec<CapsuleView>>, ApiError> {
    Ok(Json(capsules::list_capsules(&state.pool, &auth.user_id).await?))
}

#[utoipa::path(
    get,
    path = "/api/v1/capsules/{capsule_id}",
    tag = "Bot Capsules",
    params(("capsule_id" = String, Path, description = "Capsule ID")),
    responses(
        (status = 200, description = "Capsule metadata", body = CapsuleView),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(capsule_id): Path<String>,
) -> Result<Json<CapsuleView>, ApiError> {
    if !capsules::capsule_accessible_by_user(&state.pool, &capsule_id, &auth.user_id).await? {
        return Err(ApiError::Forbidden("capsule_not_accessible".to_string()));
    }
    Ok(Json(capsules::load_capsule_view(&state.pool, &capsule_id).await?))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PatchCapsuleRequest {
    pub name: Option<String>,
    pub handle: Option<String>,
    pub description: Option<String>,
    pub icon: Option<String>,
}

#[utoipa::path(
    patch,
    path = "/api/v1/capsules/{capsule_id}",
    tag = "Bot Capsules",
    params(("capsule_id" = String, Path, description = "Capsule ID")),
    request_body = PatchCapsuleRequest,
    responses(
        (status = 200, description = "Updated Capsule", body = CapsuleView),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 409, description = "Handle conflict", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn patch(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(capsule_id): Path<String>,
    Json(req): Json<PatchCapsuleRequest>,
) -> Result<Json<CapsuleView>, ApiError> {
    let view = capsules::patch_capsule(
        &state,
        &capsule_id,
        &auth.user_id,
        req.name,
        req.handle,
        req.description.map(Some),
        req.icon.map(Some),
    )
    .await?;
    Ok(Json(view))
}

#[utoipa::path(
    delete,
    path = "/api/v1/capsules/{capsule_id}",
    tag = "Bot Capsules",
    params(("capsule_id" = String, Path, description = "Capsule ID")),
    responses(
        (status = 204, description = "Deleted"),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn delete(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(capsule_id): Path<String>,
) -> Result<axum::http::StatusCode, ApiError> {
    capsules::delete_capsule(&state, &capsule_id, &auth.user_id).await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

#[utoipa::path(
    get,
    path = "/api/v1/capsules/{capsule_id}/versions",
    tag = "Bot Capsules",
    params(("capsule_id" = String, Path, description = "Capsule ID")),
    responses(
        (status = 200, description = "Versions", body = Vec<CapsuleVersionView>),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_versions(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(capsule_id): Path<String>,
) -> Result<Json<Vec<CapsuleVersionView>>, ApiError> {
    if !capsules::capsule_accessible_by_user(&state.pool, &capsule_id, &auth.user_id).await? {
        return Err(ApiError::Forbidden("capsule_not_accessible".to_string()));
    }
    Ok(Json(capsules::list_versions(&state.pool, &capsule_id).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/capsules/{capsule_id}/versions",
    tag = "Bot Capsules",
    params(("capsule_id" = String, Path, description = "Capsule ID")),
    responses(
        (status = 201, description = "Immutable version created", body = CapsuleVersionView),
        (status = 400, description = "Invalid manifest", body = ErrorResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 409, description = "Version already exists", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn create_version(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(capsule_id): Path<String>,
    Json(body): Json<Value>,
) -> Result<(axum::http::StatusCode, Json<CapsuleVersionView>), ApiError> {
    let manifest = body.get("manifest").cloned().unwrap_or(body);
    let view = capsules::create_version(&state, &capsule_id, &auth.user_id, manifest).await?;
    Ok((axum::http::StatusCode::CREATED, Json(view)))
}

#[utoipa::path(
    post,
    path = "/api/v1/capsules/{capsule_id}/versions/{version}/activate",
    tag = "Bot Capsules",
    params(
        ("capsule_id" = String, Path, description = "Capsule ID"),
        ("version" = String, Path, description = "Semantic version")
    ),
    responses(
        (status = 200, description = "Activated version", body = CapsuleVersionView),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 409, description = "Bot not provisioned", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn activate_version(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((capsule_id, version)): Path<(String, String)>,
) -> Result<Json<CapsuleVersionView>, ApiError> {
    Ok(Json(
        capsules::activate_version(&state, &capsule_id, &version, &auth.user_id).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/capsules/{capsule_id}/versions/{version}/manifest",
    tag = "Bot Capsules",
    params(
        ("capsule_id" = String, Path, description = "Capsule ID"),
        ("version" = String, Path, description = "Semantic version")
    ),
    responses(
        (status = 200, description = "Stored manifest"),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_manifest(
    State(state): State<AppState>,
    auth: AuthUser,
    Path((capsule_id, version)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    if !capsules::capsule_accessible_by_user(&state.pool, &capsule_id, &auth.user_id).await? {
        return Err(ApiError::Forbidden("capsule_not_accessible".to_string()));
    }
    Ok(Json(
        capsules::manifest_json_for_version(&state.pool, &capsule_id, &version).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/capsules/{capsule_id}/versions/{version}/bot-bundle",
    tag = "Bot Capsules",
    params(
        ("capsule_id" = String, Path, description = "Capsule ID"),
        ("version" = String, Path, description = "Semantic version")
    ),
    responses(
        (status = 200, description = "Encrypted bot bundle"),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_bot_bundle(
    State(state): State<AppState>,
    auth: BotAuth,
    Path((capsule_id, version)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    if auth.capsule_id != capsule_id {
        return Err(ApiError::Forbidden("bot_not_owner_of_capsule".to_string()));
    }
    Ok(Json(
        capsules::bot_bundle_for_version(&state.pool, &capsule_id, &version).await?,
    ))
}
