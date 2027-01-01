//! Bobtail stateless Capsule builder engine (bobtail-spec-v1).

pub mod catalog;
pub mod compiler;
pub mod composer;
pub mod config;
pub mod error;
pub mod matcher;
pub mod provider;
pub mod simulator;
pub mod ui;
pub mod validator;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use config::EngineConfig;
use error::EngineError;
use provider::LlmProvider;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use ui::UiReviewer;

#[derive(Clone)]
pub struct EngineState {
    pub config: Arc<EngineConfig>,
    pub reviewer: Arc<dyn UiReviewer>,
    pub provider: Arc<dyn LlmProvider>,
}

pub fn router(config: EngineConfig) -> Router {
    let reviewer = ui::reviewer_for_config(&config);
    router_with_reviewer(config, reviewer)
}

pub fn router_with_reviewer(config: EngineConfig, reviewer: Arc<dyn UiReviewer>) -> Router {
    let provider = provider::provider_for_config(&config);
    router_with_services(config, provider, reviewer)
}

pub fn router_with_services(
    config: EngineConfig,
    provider: Arc<dyn LlmProvider>,
    reviewer: Arc<dyn UiReviewer>,
) -> Router {
    let state = EngineState {
        config: Arc::new(config),
        reviewer,
        provider,
    };
    Router::new()
        .route("/v1/health", get(health))
        .route("/v1/catalog", get(get_catalog))
        .route("/v1/recipes", get(list_recipes))
        .route("/v1/recipes/{id}", get(get_recipe))
        .route("/v1/telemetry/config", get(telemetry_config))
        .route("/v1/match", post(match_endpoint))
        .route("/v1/compose", post(compose_endpoint))
        .route("/v1/validate", post(validate_endpoint))
        .route("/v1/compile", post(compile_endpoint))
        .route("/v1/preview", post(preview_endpoint))
        .with_state(state)
}

fn authorize(state: &EngineState, headers: &HeaderMap) -> Result<(), EngineError> {
    let Some(expected) = state.config.service_token.as_deref() else {
        return Ok(());
    };
    let provided = headers
        .get("x-bot-engine-token")
        .and_then(|v| v.to_str().ok())
        .or_else(|| {
            headers
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
        });
    match provided {
        Some(value) if constant_time_eq(value.as_bytes(), expected.as_bytes()) => Ok(()),
        _ => Err(EngineError::Unauthorized),
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn health(State(state): State<EngineState>) -> Json<Value> {
    Json(json!({
        "status": "ok",
        "engineVersion": state.config.engine_version,
        "catalogVersion": state.config.catalog_version,
        "profile": format!("{:?}", state.config.profile).to_lowercase(),
        "recipeOnly": state.config.recipe_only
    }))
}

#[derive(Debug, Deserialize)]
pub struct CatalogQuery {
    pub capabilities: Option<String>,
    pub kind: Option<String>,
    pub locale: Option<String>,
    pub category: Option<String>,
    pub tag: Option<String>,
}

async fn get_catalog(
    State(state): State<EngineState>,
    headers: HeaderMap,
    Query(query): Query<CatalogQuery>,
) -> Result<Json<Value>, EngineError> {
    authorize(&state, &headers)?;
    let caps: Option<Vec<String>> = query.capabilities.map(|c| {
        c.split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    });
    Ok(Json(catalog::catalog_json(
        &state.config.catalog_version,
        &state.config.engine_version,
        query.locale.as_deref(),
        caps.as_deref(),
        query.kind.as_deref(),
        query.category.as_deref(),
        query.tag.as_deref(),
    )))
}

async fn list_recipes(
    State(state): State<EngineState>,
    headers: HeaderMap,
) -> Result<Json<Value>, EngineError> {
    authorize(&state, &headers)?;
    let recipes: Vec<Value> = catalog::recipe_library()
        .into_iter()
        .map(catalog::recipe_metadata)
        .collect();
    Ok(Json(json!({
        "catalogVersion": state.config.catalog_version,
        "recipes": recipes
    })))
}

async fn get_recipe(
    State(state): State<EngineState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, EngineError> {
    authorize(&state, &headers)?;
    catalog::recipe_library()
        .into_iter()
        .find(|r| r["id"].as_str() == Some(id.as_str()))
        .map(Json)
        .ok_or_else(|| EngineError::NotFound(format!("recipe {id} not found")))
}

async fn telemetry_config(State(state): State<EngineState>) -> Json<Value> {
    Json(json!({
        "defaultTier": "ephemeral",
        "activeTier": state.config.telemetry_tier,
        "tiers": [
            { "id": "ephemeral", "description": "No intent persisted (default).", "requiresConsent": false },
            { "id": "match_only", "description": "Persist recipe ID, confidence and refusal code only.", "requiresConsent": true },
            { "id": "intent_match", "description": "Persist prompt text and match outcome after explicit consent and preview.", "requiresConsent": true, "requiresPreview": true }
        ],
        "consent": {
            "requiredForNonDefaultTiers": true,
            "acceptedShapes": [
                { "telemetryTier": "match_only", "telemetryConsent": true },
                { "telemetryTier": { "tier": "intent_match", "consent": true, "previewAcknowledged": true } }
            ],
            "previewFields": ["intent", "recipeId", "confidence", "refusalCode"]
        },
        "rawIntentPersistedByDefault": false,
        "recipeOnly": state.config.recipe_only,
        "providerRetention": {
            "llmProvider": state.config.llm_provider,
            "reviewerProvider": state.config.reviewer_provider,
            "note": "Prompt/response content is not stored by the engine beyond transient execution."
        }
    }))
}

async fn match_endpoint(
    State(state): State<EngineState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, EngineError> {
    authorize(&state, &headers)?;
    validate_telemetry_body(&body)?;
    let intent = body
        .get("intent")
        .and_then(Value::as_str)
        .ok_or_else(|| EngineError::Validation("missing intent".into()))?;
    let max_len = 2000;
    if intent.len() > max_len {
        return Err(EngineError::Validation("intent too long".into()));
    }
    if body.get("tenantId").is_some()
        || body.get("userId").is_some()
        || body.get("roomId").is_some()
    {
        return Err(EngineError::Validation(
            "tenant identifiers must not be sent to the engine".into(),
        ));
    }
    Ok(Json(matcher::match_intent_with_locale(
        intent,
        body.get("locale").and_then(Value::as_str),
    )))
}

fn validate_telemetry_body(body: &Value) -> Result<(), EngineError> {
    let Some(value) = body.get("telemetryTier") else {
        return Ok(());
    };
    if value.is_null() {
        return Ok(());
    }
    let mut consent = body
        .get("telemetryConsent")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut preview_acknowledged = body
        .get("telemetryPreviewAcknowledged")
        .and_then(Value::as_bool);
    let tier = match value {
        Value::String(s) => s.clone(),
        Value::Object(o) => {
            if let Some(c) = o.get("consent").and_then(Value::as_bool) {
                consent = c;
            }
            if let Some(p) = o
                .get("previewAcknowledged")
                .or_else(|| o.get("preview"))
                .and_then(Value::as_bool)
            {
                preview_acknowledged = Some(p);
            }
            o.get("tier")
                .or_else(|| o.get("id"))
                .or_else(|| o.get("name"))
                .and_then(Value::as_str)
                .ok_or_else(|| EngineError::Validation("telemetryTier object missing tier".into()))?
                .to_string()
        }
        _ => {
            return Err(EngineError::Validation(
                "invalid telemetryTier shape".into(),
            ))
        }
    };
    if !matches!(tier.as_str(), "ephemeral" | "match_only" | "intent_match") {
        return Err(EngineError::Validation(format!(
            "invalid telemetry tier {tier}"
        )));
    }
    if tier != "ephemeral" && !consent {
        return Err(EngineError::Validation(format!(
            "telemetry_consent_required: tier {tier} requires explicit consent"
        )));
    }
    if tier == "intent_match" && preview_acknowledged == Some(false) {
        return Err(EngineError::Validation(
            "telemetry_preview_not_acknowledged".into(),
        ));
    }
    Ok(())
}

async fn compose_endpoint(
    State(state): State<EngineState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, EngineError> {
    authorize(&state, &headers)?;
    validate_telemetry_body(&body)?;
    if body.get("tenantId").is_some()
        || body.get("userId").is_some()
        || body.get("roomId").is_some()
    {
        return Err(EngineError::Validation(
            "tenant identifiers rejected".into(),
        ));
    }
    let intent = body.get("intent").and_then(Value::as_str);
    let locale = body.get("locale").and_then(Value::as_str);
    let base = composer::compose(
        intent,
        body.get("recipeId").and_then(Value::as_str),
        body.get("slots"),
        locale,
    )?;
    let should_compose = base.get("kind").and_then(Value::as_str) == Some("refusal")
        && base
            .get("refusal")
            .and_then(|r| r.get("code"))
            .and_then(Value::as_str)
            == Some("no_match")
        && body.get("recipeId").is_none()
        && intent.is_some();
    let result = if should_compose && !state.config.recipe_only {
        provider::compose_with_provider(
            state.provider.as_ref(),
            intent.unwrap_or(""),
            locale,
            body.get("slots"),
        )
        .await
    } else {
        base
    };
    Ok(Json(result))
}

async fn validate_endpoint(
    State(state): State<EngineState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, EngineError> {
    authorize(&state, &headers)?;
    let (result, capabilities) =
        validator::validate_request(&body, state.config.max_ui_source_bytes);
    let mut value =
        serde_json::to_value(&result).map_err(|e| EngineError::Internal(e.to_string()))?;
    value["requiredCapabilities"] = capabilities["requiredCapabilities"].clone();
    Ok(Json(value))
}

async fn compile_endpoint(
    State(state): State<EngineState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, EngineError> {
    authorize(&state, &headers)?;
    validate_telemetry_body(&body)?;
    if body.get("tenantId").is_some()
        || body.get("userId").is_some()
        || body.get("roomId").is_some()
    {
        return Err(EngineError::Validation(
            "tenant identifiers rejected".into(),
        ));
    }
    let result = compiler::compile(&body, &state.config, state.reviewer.as_ref()).await?;
    Ok(Json(result))
}

async fn preview_endpoint(
    State(state): State<EngineState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(StatusCode, Json<Value>), EngineError> {
    authorize(&state, &headers)?;
    validate_telemetry_body(&body)?;
    let result = simulator::simulate_ast(&body).await?;
    Ok((StatusCode::OK, Json(result)))
}

pub fn validate_reference_catalog() -> Result<(), String> {
    for recipe in catalog::recipe_library() {
        let result = validator::validate_recipe(&recipe);
        if !result.valid {
            return Err(format!("{:?}", result.errors));
        }
    }
    for primitive in catalog::primitive_entries() {
        bot_proto::schema::validate(bot_proto::schema::SchemaKind::Primitive, &primitive)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reference_catalog_schemas_validate() {
        validate_reference_catalog().unwrap();
    }

    #[test]
    fn telemetry_consent_is_required_for_non_default_tiers() {
        assert!(validate_telemetry_body(&json!({})).is_ok());
        assert!(validate_telemetry_body(&json!({ "telemetryTier": "ephemeral" })).is_ok());
        assert!(validate_telemetry_body(&json!({ "telemetryTier": "match_only" })).is_err());
        assert!(validate_telemetry_body(&json!({
            "telemetryTier": "match_only",
            "telemetryConsent": true
        }))
        .is_ok());
        assert!(validate_telemetry_body(&json!({ "telemetryTier": "intent_match" })).is_err());
        assert!(validate_telemetry_body(&json!({
            "telemetryTier": "intent_match",
            "telemetryConsent": true
        }))
        .is_ok());
        assert!(validate_telemetry_body(&json!({
            "telemetryTier": { "tier": "intent_match", "consent": false }
        }))
        .is_err());
        assert!(validate_telemetry_body(&json!({
            "telemetryTier": { "tier": "intent_match", "consent": true, "previewAcknowledged": false }
        }))
        .is_err());
        assert!(validate_telemetry_body(&json!({
            "telemetryTier": { "id": "match_only", "consent": true }
        }))
        .is_ok());
        assert!(validate_telemetry_body(&json!({ "telemetryTier": "unknown" })).is_err());
    }
}
