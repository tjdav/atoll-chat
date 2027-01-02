use crate::bot::events::{actor_kind, append_event, event_context, origin_capsule};
use crate::bot::grants::{closure, is_valid_capability, version_capabilities};
use crate::bot::runtime;
use crate::bot::util::{audit, ensure_capsules_enabled, new_id, parse_json};
use crate::error::ApiError;
use bot_proto::schema::{validate, SchemaKind};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct BuildMatchRequest {
    pub intent: String,
    pub locale: Option<String>,
    #[serde(default, alias = "telemetryTier")]
    pub telemetry_tier: Option<Value>,
    #[serde(default, alias = "telemetryConsent")]
    pub telemetry_consent: Option<bool>,
    #[serde(default, alias = "telemetryPreviewAcknowledged")]
    pub telemetry_preview_acknowledged: Option<bool>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BuildComposeRequest {
    pub intent: String,
    #[serde(default, alias = "recipeId")]
    pub recipe_id: Option<String>,
    pub slots: Option<Value>,
    pub locale: Option<String>,
    #[serde(default, alias = "draftId")]
    pub draft_id: Option<String>,
    #[serde(default, alias = "telemetryTier")]
    pub telemetry_tier: Option<Value>,
    #[serde(default, alias = "telemetryConsent")]
    pub telemetry_consent: Option<bool>,
    #[serde(default, alias = "telemetryPreviewAcknowledged")]
    pub telemetry_preview_acknowledged: Option<bool>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BuildPreviewRequest {
    #[serde(default, alias = "draftId")]
    pub draft_id: Option<String>,
    pub composition: Option<Value>,
    pub locale: Option<String>,
    #[serde(default, alias = "telemetryTier")]
    pub telemetry_tier: Option<Value>,
    #[serde(default, alias = "telemetryConsent")]
    pub telemetry_consent: Option<bool>,
    #[serde(default, alias = "telemetryPreviewAcknowledged")]
    pub telemetry_preview_acknowledged: Option<bool>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BuildCatalogQuery {
    pub capabilities: Option<String>,
    pub kind: Option<String>,
    pub locale: Option<String>,
    pub category: Option<String>,
    pub tag: Option<String>,
}

fn sanitize_catalog_value(
    value: &str,
    allowed: impl Fn(char) -> bool,
    field: &str,
) -> Result<String, ApiError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > 256 || !trimmed.chars().all(|c| allowed(c)) {
        return Err(ApiError::BadRequest(format!("invalid_catalog_{field}")));
    }
    Ok(trimmed.to_string())
}

pub async fn build_catalog(
    state: &crate::AppState,
    query: BuildCatalogQuery,
) -> Result<Value, ApiError> {
    ensure_capsules_enabled(state).await?;
    let capabilities = query.capabilities.as_deref().map(|value| {
        sanitize_catalog_value(value, |c| c.is_ascii_alphanumeric() || c == '_' || c == ',', "capabilities")
    }).transpose()?;
    let kind = query.kind.as_deref().map(|value| {
        sanitize_catalog_value(value, |c| c.is_ascii_alphanumeric() || c == '-', "kind")
    }).transpose()?;
    let locale = query.locale.as_deref().map(|value| {
        sanitize_catalog_value(value, |c| c.is_ascii_alphanumeric() || c == '-' || c == '_', "locale")
    }).transpose()?;
    let category = query.category.as_deref().map(|value| {
        sanitize_catalog_value(value, |c| c.is_ascii_alphanumeric() || c == '-' || c == '_', "category")
    }).transpose()?;
    let tag = query.tag.as_deref().map(|value| {
        sanitize_catalog_value(value, |c| c.is_ascii_alphanumeric() || c == '-' || c == '_', "tag")
    }).transpose()?;
    let mut params: Vec<String> = Vec::new();
    if let Some(value) = capabilities.filter(|v| !v.is_empty()) {
        params.push(format!("capabilities={value}"));
    }
    if let Some(value) = kind.filter(|v| !v.is_empty()) {
        params.push(format!("kind={value}"));
    }
    if let Some(value) = locale.filter(|v| !v.is_empty()) {
        params.push(format!("locale={value}"));
    }
    if let Some(value) = category.filter(|v| !v.is_empty()) {
        params.push(format!("category={value}"));
    }
    if let Some(value) = tag.filter(|v| !v.is_empty()) {
        params.push(format!("tag={value}"));
    }
    let suffix = if params.is_empty() {
        "/v1/catalog".to_string()
    } else {
        format!("/v1/catalog?{}", params.join("&"))
    };
    call_engine_get(state, &suffix).await
}

pub async fn call_engine(
    state: &crate::AppState,
    path_suffix: &str,
    body: &Value,
) -> Result<Value, ApiError> {
    call_engine_request(state, reqwest::Method::POST, path_suffix, Some(body)).await
}

pub async fn call_engine_get(
    state: &crate::AppState,
    path_suffix: &str,
) -> Result<Value, ApiError> {
    call_engine_request(state, reqwest::Method::GET, path_suffix, None).await
}

async fn call_engine_request(
    state: &crate::AppState,
    method: reqwest::Method,
    path_suffix: &str,
    body: Option<&Value>,
) -> Result<Value, ApiError> {
    if !state.config.bot.engine_available {
        return Err(ApiError::InternalCustom(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "engine_unavailable".to_string(),
        ));
    }
    let base = state
        .config
        .bot
        .engine_url
        .as_deref()
        .ok_or_else(|| {
            ApiError::InternalCustom(
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                "engine_unavailable".to_string(),
            )
        })?
        .trim_end_matches('/');
    let url = format!("{base}{path_suffix}");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(
            state.config.bot.engine_timeout_seconds.max(1),
        ))
        .build()
        .map_err(|e| ApiError::Internal(e.into()))?;
    let mut req = client.request(method, &url);
    if let Some(body) = body {
        req = req.json(body);
    }
    if let Some(token) = state.config.bot.engine_service_token.as_deref() {
        req = req.header("x-bot-engine-token", token);
    }
    let resp = req.send().await.map_err(|e| {
        tracing::warn!(error = %e, "bot engine call failed");
        ApiError::InternalCustom(
            axum::http::StatusCode::BAD_GATEWAY,
            "engine_unreachable".to_string(),
        )
    })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let value: Value = serde_json::from_str(&text).map_err(|_| {
        ApiError::InternalCustom(
            axum::http::StatusCode::BAD_GATEWAY,
            "engine_invalid_response".to_string(),
        )
    })?;
    if !status.is_success() {
        return Err(ApiError::InternalCustom(
            axum::http::StatusCode::BAD_GATEWAY,
            format!("engine_error_{}", status.as_u16()),
        ));
    }
    Ok(value)
}

/// Sanitize client-supplied engine builder payloads: only contract fields pass through,
/// never owner/room/bot identifiers or credentials.
pub fn sanitize_engine_payload(request: &Value) -> Value {
    const ALLOWED: &[&str] = &[
        "intent",
        "locale",
        "recipeId",
        "slots",
        "draftId",
        "composition",
        "ui",
        "capabilities",
        "telemetryTier",
        "telemetryConsent",
        "telemetryPreviewAcknowledged",
        "model",
    ];
    let mut out = serde_json::Map::new();
    if let Some(obj) = request.as_object() {
        for key in ALLOWED {
            if let Some(value) = obj.get(*key) {
                out.insert((*key).to_string(), value.clone());
            }
        }
    }
    Value::Object(out)
}

fn attach_telemetry_fields(
    payload: &mut Value,
    telemetry_tier: Option<&Value>,
    telemetry_consent: Option<bool>,
    telemetry_preview_acknowledged: Option<bool>,
) {
    let Some(obj) = payload.as_object_mut() else {
        return;
    };
    if let Some(value) = telemetry_tier {
        obj.insert("telemetryTier".to_string(), value.clone());
    }
    if let Some(value) = telemetry_consent {
        obj.insert("telemetryConsent".to_string(), json!(value));
    }
    if let Some(value) = telemetry_preview_acknowledged {
        obj.insert("telemetryPreviewAcknowledged".to_string(), json!(value));
    }
}

pub fn validate_telemetry_payload(body: &Value) -> Result<(), ApiError> {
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
                .ok_or_else(|| ApiError::BadRequest("telemetry_tier_missing".to_string()))?
                .to_string()
        }
        _ => {
            return Err(ApiError::BadRequest(
                "invalid_telemetry_tier_shape".to_string(),
            ))
        }
    };
    if !matches!(tier.as_str(), "ephemeral" | "match_only" | "intent_match") {
        return Err(ApiError::BadRequest(format!(
            "invalid_telemetry_tier:{tier}"
        )));
    }
    if tier != "ephemeral" && !consent {
        return Err(ApiError::BadRequest(
            "telemetry_consent_required".to_string(),
        ));
    }
    if tier == "intent_match" && preview_acknowledged == Some(false) {
        return Err(ApiError::BadRequest(
            "telemetry_preview_not_acknowledged".to_string(),
        ));
    }
    Ok(())
}

pub async fn build_match(
    state: &crate::AppState,
    req: BuildMatchRequest,
) -> Result<Value, ApiError> {
    ensure_capsules_enabled(state).await?;
    let mut payload = json!({
        "intent": req.intent,
        "locale": req.locale,
    });
    attach_telemetry_fields(
        &mut payload,
        req.telemetry_tier.as_ref(),
        req.telemetry_consent,
        req.telemetry_preview_acknowledged,
    );
    let payload = sanitize_engine_payload(&payload);
    validate_telemetry_payload(&payload)?;
    call_engine(state, "/v1/match", &payload).await
}

pub async fn build_compose(
    state: &crate::AppState,
    owner_user_id: &str,
    req: BuildComposeRequest,
) -> Result<Value, ApiError> {
    ensure_capsules_enabled(state).await?;
    let mut payload = json!({
        "intent": req.intent,
        "recipeId": req.recipe_id,
        "slots": req.slots,
        "locale": req.locale,
        "draftId": req.draft_id,
    });
    attach_telemetry_fields(
        &mut payload,
        req.telemetry_tier.as_ref(),
        req.telemetry_consent,
        req.telemetry_preview_acknowledged,
    );
    let payload = sanitize_engine_payload(&payload);
    validate_telemetry_payload(&payload)?;
    let response = call_engine(state, "/v1/compose", &payload).await?;
    let draft_id = new_id("draft");
    let recipe_id = response
        .get("recipeId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| req.recipe_id.clone());
    sqlx::query(
        "INSERT INTO bot_drafts (id, owner_user_id, composition_json, recipe_id, expires_at) VALUES (?, ?, ?, ?, datetime('now', '+24 hours'))",
    )
    .bind(&draft_id)
    .bind(owner_user_id)
    .bind(response.to_string())
    .bind(&recipe_id)
    .execute(&state.pool)
    .await?;
    let mut out = response;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("draftId".to_string(), Value::String(draft_id));
    }
    Ok(out)
}

pub async fn build_preview(
    state: &crate::AppState,
    owner_user_id: &str,
    req: BuildPreviewRequest,
) -> Result<Value, ApiError> {
    ensure_capsules_enabled(state).await?;
    let composition = if let Some(draft_id) = req.draft_id.as_deref() {
        let raw: Option<String> = sqlx::query_scalar(
            "SELECT composition_json FROM bot_drafts WHERE id = ? AND owner_user_id = ?",
        )
        .bind(draft_id)
        .bind(owner_user_id)
        .fetch_optional(&state.pool)
        .await?;
        let raw = raw.ok_or_else(|| ApiError::NotFound("draft_not_found".to_string()))?;
        Some(serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null))
    } else {
        req.composition.clone()
    };
    let mut payload = json!({
        "composition": composition,
        "locale": req.locale,
        "draftId": req.draft_id,
    });
    attach_telemetry_fields(
        &mut payload,
        req.telemetry_tier.as_ref(),
        req.telemetry_consent,
        req.telemetry_preview_acknowledged,
    );
    let payload = sanitize_engine_payload(&payload);
    validate_telemetry_payload(&payload)?;
    call_engine(state, "/v1/preview", &payload).await
}

/// Server-mediated final compile adapter (M1 T1-05). Resolves the bot command
/// key or preview owner key server-side, strips client-supplied recipient keys,
/// and forwards only contract fields to the engine.
pub async fn build_compile(
    state: &crate::AppState,
    owner_user_id: &str,
    body: Value,
) -> Result<Value, ApiError> {
    ensure_capsules_enabled(state).await?;
    let obj = body
        .as_object()
        .ok_or_else(|| ApiError::BadRequest("invalid_compile_request".to_string()))?;
    validate_telemetry_payload(&body)?;
    let mut payload = serde_json::Map::new();
    for key in [
        "intent",
        "recipeId",
        "slots",
        "locale",
        "composition",
        "telemetryTier",
        "telemetryConsent",
        "telemetryPreviewAcknowledged",
    ] {
        if let Some(v) = obj.get(key) {
            payload.insert(key.to_string(), v.clone());
        }
    }
    let preview = obj.get("preview").and_then(Value::as_bool).unwrap_or(false);
    let capsule_id = obj
        .get("capsuleId")
        .or_else(|| obj.get("capsule_id"))
        .and_then(Value::as_str)
        .map(str::to_string);
    for (camel, snake) in [
        ("version", "version"),
        ("name", "name"),
        ("handle", "handle"),
    ] {
        if let Some(v) = obj.get(camel).or_else(|| obj.get(snake)) {
            payload.insert(camel.to_string(), v.clone());
        }
    }
    if let Some(ref cid) = capsule_id {
        payload.insert("capsuleId".to_string(), json!(cid));
        let owner: Option<String> =
            sqlx::query_scalar("SELECT owner_user_id FROM bot_capsules WHERE id = ?")
                .bind(cid)
                .fetch_optional(&state.pool)
                .await?;
        match owner.as_deref() {
            Some(o) if o == owner_user_id => {}
            Some(_) => return Err(ApiError::Forbidden("not_capsule_owner".to_string())),
            None => return Err(ApiError::NotFound("capsule_not_found".to_string())),
        }
    }
    if preview {
        payload.insert("preview".to_string(), json!(true));
        let pubkey: Option<String> =
            sqlx::query_scalar("SELECT pubkey FROM user_encryption_keys WHERE user_id = ?")
                .bind(owner_user_id)
                .fetch_optional(&state.pool)
                .await?;
        let pubkey =
            pubkey.ok_or_else(|| ApiError::Conflict("user_encryption_key_missing".to_string()))?;
        payload.insert("previewOwnerPublicKey".to_string(), json!(pubkey));
    } else {
        let cid = capsule_id
            .ok_or_else(|| ApiError::BadRequest("capsule_id_required_for_compile".to_string()))?;
        let bot_pubkey: Option<String> = sqlx::query_scalar(
            r#"
            SELECT k.bot_command_pubkey
            FROM bot_key_bundles k
            JOIN bot_identities b ON b.id = k.bot_id
            JOIN bot_capsules c ON c.id = b.capsule_id
            WHERE c.id = ? AND k.active = 1
            ORDER BY k.version DESC LIMIT 1
            "#,
        )
        .bind(&cid)
        .fetch_optional(&state.pool)
        .await?;
        let bot_pubkey =
            bot_pubkey.ok_or_else(|| ApiError::Conflict("bot_not_provisioned".to_string()))?;
        payload.insert("botCommandPubkey".to_string(), json!(bot_pubkey));
    }
    call_engine(state, "/v1/compile", &Value::Object(payload)).await
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CapsuleView {
    pub id: String,
    pub owner_user_id: String,
    pub handle: String,
    pub name: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub status: String,
    pub active_version_id: Option<String>,
    pub active_version: Option<String>,
    pub visibility: String,
    pub bot_id: Option<String>,
    pub bot_status: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

pub async fn load_capsule_view(
    pool: &SqlitePool,
    capsule_id: &str,
) -> Result<CapsuleView, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT c.id, c.owner_user_id, c.handle, c.name, c.description, c.icon, c.status,
               c.active_version_id, v.version AS active_version, c.visibility,
               b.id AS bot_id, b.status AS bot_status, c.created_at, c.updated_at
        FROM bot_capsules c
        LEFT JOIN bot_capsule_versions v ON v.id = c.active_version_id
        LEFT JOIN bot_identities b ON b.capsule_id = c.id
        WHERE c.id = ?
        "#,
    )
    .bind(capsule_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("capsule_not_found".to_string()))?;
    Ok(CapsuleView {
        id: row.try_get("id")?,
        owner_user_id: row.try_get("owner_user_id")?,
        handle: row.try_get("handle")?,
        name: row.try_get("name")?,
        description: row.try_get("description").ok().flatten(),
        icon: row.try_get("icon").ok().flatten(),
        status: row.try_get("status")?,
        active_version_id: row.try_get("active_version_id").ok().flatten(),
        active_version: row.try_get("active_version").ok().flatten(),
        visibility: row.try_get("visibility")?,
        bot_id: row.try_get("bot_id").ok().flatten(),
        bot_status: row.try_get("bot_status").ok().flatten(),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

pub async fn list_capsules(
    pool: &SqlitePool,
    owner_user_id: &str,
) -> Result<Vec<CapsuleView>, ApiError> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM bot_capsules WHERE owner_user_id = ? ORDER BY created_at DESC",
    )
    .bind(owner_user_id)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::new();
    for id in ids {
        out.push(load_capsule_view(pool, &id).await?);
    }
    Ok(out)
}

pub fn slug_handle(name: &str) -> String {
    let mut slug: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    slug = slug.trim_matches('-').to_string();
    if slug.len() < 3 {
        slug = format!("bot-{slug}");
    }
    slug.truncate(38);
    slug.trim_matches('-').to_string()
}

pub async fn unique_handle(pool: &SqlitePool, base: &str) -> Result<String, ApiError> {
    let mut candidate = base.to_string();
    for suffix in 1..=1000 {
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM bot_capsules WHERE handle = ?")
            .bind(&candidate)
            .fetch_optional(pool)
            .await?;
        if exists.is_none() {
            return Ok(candidate);
        }
        let suffix_str = format!("-{suffix}");
        let mut trimmed = base.to_string();
        trimmed.truncate(38usize.saturating_sub(suffix_str.len()));
        trimmed = trimmed.trim_matches('-').to_string();
        candidate = format!("{trimmed}{suffix_str}");
    }
    Err(ApiError::Conflict("handle_unavailable".to_string()))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct DeployCapsuleRequest {
    pub name: String,
    pub handle: Option<String>,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub draft_id: Option<String>,
    pub approved_composition: Option<Value>,
}

pub async fn deploy_capsule(
    state: &crate::AppState,
    owner_user_id: &str,
    req: DeployCapsuleRequest,
) -> Result<CapsuleView, ApiError> {
    ensure_capsules_enabled(state).await?;
    let name = req.name.trim();
    if name.is_empty() || name.len() > 80 {
        return Err(ApiError::BadRequest("invalid_capsule_name".to_string()));
    }
    let max_capsules = state.config.bot.max_capsules_per_user;
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_capsules WHERE owner_user_id = ? AND status != 'deleted'",
    )
    .bind(owner_user_id)
    .fetch_one(&state.pool)
    .await?;
    if count >= max_capsules as i64 {
        return Err(ApiError::TooManyRequests {
            message: "capsule_quota_exceeded".to_string(),
            reset_at: Utc::now() + chrono::Duration::hours(1),
        });
    }
    if let Some(draft_id) = req.draft_id.as_deref() {
        let exists: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM bot_drafts WHERE id = ? AND owner_user_id = ?")
                .bind(draft_id)
                .bind(owner_user_id)
                .fetch_optional(&state.pool)
                .await?;
        if exists.is_none() {
            return Err(ApiError::NotFound("draft_not_found".to_string()));
        }
    }
    if runtime::active_runtime_id(&state.pool).await?.is_none() {
        return Err(ApiError::Conflict("no_runtime_enrolled".to_string()));
    }
    let handle = match req.handle.as_deref().map(str::trim).filter(|h| !h.is_empty()) {
        Some(requested) => {
            let slug = slug_handle(requested);
            if slug.len() < 3 {
                return Err(ApiError::BadRequest("invalid_handle".to_string()));
            }
            let collision: Option<i64> =
                sqlx::query_scalar("SELECT 1 FROM bot_capsules WHERE handle = ?")
                    .bind(&slug)
                    .fetch_optional(&state.pool)
                    .await?;
            if collision.is_some() {
                return Err(ApiError::Conflict("handle_taken".to_string()));
            }
            slug
        }
        None => {
            let base_handle = slug_handle(name);
            if base_handle.len() < 3 {
                return Err(ApiError::BadRequest("invalid_handle".to_string()));
            }
            unique_handle(&state.pool, &base_handle).await?
        }
    };
    let capsule_id = new_id("cap");
    let bot_id = new_id("bot");
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        r#"
        INSERT INTO bot_capsules (id, owner_user_id, handle, name, description, icon, status, visibility)
        VALUES (?, ?, ?, ?, ?, ?, 'provisioning', 'private')
        "#,
    )
    .bind(&capsule_id)
    .bind(owner_user_id)
    .bind(&handle)
    .bind(name)
    .bind(&req.description)
    .bind(&req.icon)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"
        INSERT INTO bot_identities (id, capsule_id, owner_user_id, display_name, handle, status)
        VALUES (?, ?, ?, ?, ?, 'pending')
        "#,
    )
    .bind(&bot_id)
    .bind(&capsule_id)
    .bind(owner_user_id)
    .bind(name)
    .bind(&handle)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    runtime::provision_bot_assignment(
        &state.pool,
        &bot_id,
        &capsule_id,
        state.config.bot.mls_domain.as_deref(),
        state.config.bot.mls_content_enabled,
    )
    .await?;
    audit(
        &state.pool,
        Some(owner_user_id),
        "bot.capsule.deploy",
        "capsule",
        Some(&capsule_id),
        None,
    )
    .await?;
    load_capsule_view(&state.pool, &capsule_id).await
}

pub async fn public_bot_metadata(
    pool: &SqlitePool,
    bot_id: &str,
    requester_user_id: &str,
) -> Result<Value, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT b.id, b.capsule_id, b.owner_user_id, b.display_name, b.handle, b.status,
               b.key_bundle_version, c.active_version_id, v.version AS active_version,
               v.capabilities_json, v.commands_json, v.settings_json, v.surfaces_json,
               v.actions_json, v.asset_slots_json, v.min_runtime_version,
               v.min_catalog_version, c.created_at, c.updated_at
        FROM bot_identities b
        JOIN bot_capsules c ON c.id = b.capsule_id
        LEFT JOIN bot_capsule_versions v ON v.id = c.active_version_id
        WHERE b.id = ? AND b.status != 'deleted' AND c.status != 'deleted'
        "#,
    )
    .bind(bot_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("bot_not_found".to_string()))?;
    let owner_user_id: String = row.try_get("owner_user_id")?;
    let allowed = owner_user_id == requester_user_id
        || sqlx::query_scalar::<_, i64>(
            "SELECT 1 FROM bot_operator_bindings WHERE bot_id = ? AND user_id = ?",
        )
        .bind(bot_id)
        .bind(requester_user_id)
        .fetch_optional(pool)
        .await?
        .is_some()
        || sqlx::query_scalar::<_, i64>(
            r#"
            SELECT 1 FROM room_bot_grants g
            JOIN room_members m ON m.room_id = g.room_id
            WHERE g.bot_id = ? AND g.status = 'active' AND m.user_id = ?
            LIMIT 1
            "#,
        )
        .bind(bot_id)
        .bind(requester_user_id)
        .fetch_optional(pool)
        .await?
        .is_some();
    if !allowed {
        return Err(ApiError::Forbidden("bot_not_accessible".to_string()));
    }
    let commands: Value = parse_json(row.try_get("commands_json").ok().flatten(), json!([]));
    let settings: Value = parse_json(row.try_get("settings_json").ok().flatten(), json!([]));
    let surfaces: Value = parse_json(row.try_get("surfaces_json").ok().flatten(), json!([]));
    let actions: Value = parse_json(row.try_get("actions_json").ok().flatten(), json!([]));
    let asset_slots: Value = parse_json(row.try_get("asset_slots_json").ok().flatten(), json!([]));
    let capabilities: Vec<String> =
        parse_json(row.try_get("capabilities_json").ok().flatten(), Vec::new());
    let key_bundle = sqlx::query(
        "SELECT version, bot_identity_pubkey, bot_command_pubkey, created_at FROM bot_key_bundles WHERE bot_id = ? AND active = 1 ORDER BY version DESC LIMIT 1",
    )
    .bind(bot_id)
    .fetch_optional(pool)
    .await?;
    let key_bundle_json = match key_bundle {
        Some(k) => json!({
            "version": k.try_get::<i64, _>("version").ok(),
            "botIdentityPubkey": k.try_get::<String, _>("bot_identity_pubkey").ok(),
            "botCommandPubkey": k.try_get::<String, _>("bot_command_pubkey").ok(),
            "createdAt": k.try_get::<Option<DateTime<Utc>>, _>("created_at").ok().flatten()
        }),
        None => Value::Null,
    };
    Ok(json!({
        "botId": row.try_get::<String, _>("id")?,
        "capsuleId": row.try_get::<String, _>("capsule_id")?,
        "displayName": row.try_get::<String, _>("display_name")?,
        "handle": row.try_get::<String, _>("handle")?,
        "status": row.try_get::<String, _>("status")?,
        "keyBundleVersion": row.try_get::<i64, _>("key_bundle_version").ok(),
        "keyBundle": key_bundle_json,
        "activeVersionId": row.try_get::<Option<String>, _>("active_version_id").ok().flatten(),
        "activeVersion": row.try_get::<Option<String>, _>("active_version").ok().flatten(),
        "minRuntimeVersion": row.try_get::<Option<String>, _>("min_runtime_version").ok().flatten(),
        "minCatalogVersion": row.try_get::<Option<String>, _>("min_catalog_version").ok().flatten(),
        "capabilities": capabilities,
        "commands": commands,
        "settings": settings,
        "surfaces": surfaces,
        "actions": actions,
        "assetSlots": asset_slots,
        "createdAt": row.try_get::<Option<DateTime<Utc>>, _>("created_at").ok().flatten(),
        "updatedAt": row.try_get::<Option<DateTime<Utc>>, _>("updated_at").ok().flatten(),
    }))
}

pub async fn capsule_accessible_by_user(
    pool: &SqlitePool,
    capsule_id: &str,
    user_id: &str,
) -> Result<bool, ApiError> {
    let owner: Option<String> = sqlx::query_scalar(
        "SELECT owner_user_id FROM bot_capsules WHERE id = ? AND status != 'deleted'",
    )
    .bind(capsule_id)
    .fetch_optional(pool)
    .await?;
    if owner.as_deref() == Some(user_id) {
        return Ok(true);
    }
    let granted: Option<i64> = sqlx::query_scalar(
        r#"
        SELECT 1 FROM room_bot_grants g
        JOIN room_members m ON m.room_id = g.room_id
        WHERE g.capsule_id = ? AND m.user_id = ? AND g.status = 'active'
        LIMIT 1
        "#,
    )
    .bind(capsule_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    Ok(granted.is_some())
}

pub async fn patch_capsule(
    state: &crate::AppState,
    capsule_id: &str,
    owner_user_id: &str,
    name: Option<String>,
    handle: Option<String>,
    description: Option<Option<String>>,
    icon: Option<Option<String>>,
) -> Result<CapsuleView, ApiError> {
    let view = load_capsule_view(&state.pool, capsule_id).await?;
    if view.owner_user_id != owner_user_id {
        return Err(ApiError::Forbidden("not_capsule_owner".to_string()));
    }
    if let Some(ref n) = name {
        if n.trim().is_empty() || n.len() > 80 {
            return Err(ApiError::BadRequest("invalid_capsule_name".to_string()));
        }
    }
    if let Some(ref h) = handle {
        let slug = slug_handle(h);
        if slug != *h {
            return Err(ApiError::BadRequest("invalid_handle".to_string()));
        }
        let collision: Option<String> =
            sqlx::query_scalar("SELECT id FROM bot_capsules WHERE handle = ? AND id != ?")
                .bind(h)
                .bind(capsule_id)
                .fetch_optional(&state.pool)
                .await?;
        if collision.is_some() {
            return Err(ApiError::Conflict("handle_taken".to_string()));
        }
    }
    let next_name = name.map(|n| n.trim().to_string()).unwrap_or(view.name);
    let next_handle = handle.unwrap_or(view.handle);
    let next_desc = match description {
        Some(d) => d,
        None => view.description,
    };
    let next_icon = match icon {
        Some(i) => i,
        None => view.icon,
    };
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "UPDATE bot_capsules SET name = ?, handle = ?, description = ?, icon = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(&next_name)
    .bind(&next_handle)
    .bind(&next_desc)
    .bind(&next_icon)
    .bind(capsule_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE bot_identities SET display_name = ?, handle = ? WHERE capsule_id = ?")
        .bind(&next_name)
        .bind(&next_handle)
        .bind(capsule_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    load_capsule_view(&state.pool, capsule_id).await
}

pub async fn delete_capsule(
    state: &crate::AppState,
    capsule_id: &str,
    owner_user_id: &str,
) -> Result<(), ApiError> {
    let view = load_capsule_view(&state.pool, capsule_id).await?;
    if view.owner_user_id != owner_user_id {
        return Err(ApiError::Forbidden("not_capsule_owner".to_string()));
    }
    sqlx::query("DELETE FROM bot_capsules WHERE id = ?")
        .bind(capsule_id)
        .execute(&state.pool)
        .await?;
    audit(
        &state.pool,
        Some(owner_user_id),
        "bot.capsule.delete",
        "capsule",
        Some(capsule_id),
        None,
    )
    .await?;
    Ok(())
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CapsuleVersionView {
    pub id: String,
    pub capsule_id: String,
    pub version: String,
    pub status: String,
    pub capabilities: Vec<String>,
    pub min_runtime_version: String,
    pub min_catalog_version: String,
    pub ui_component_tag: Option<String>,
    pub created_at: DateTime<Utc>,
    pub activated_at: Option<DateTime<Utc>>,
}

pub async fn create_version(
    state: &crate::AppState,
    capsule_id: &str,
    owner_user_id: &str,
    manifest: Value,
) -> Result<CapsuleVersionView, ApiError> {
    ensure_capsules_enabled(state).await?;
    let view = load_capsule_view(&state.pool, capsule_id).await?;
    if view.owner_user_id != owner_user_id {
        return Err(ApiError::Forbidden("not_capsule_owner".to_string()));
    }
    // Validate manifest against the normative schema, then ensure server-side
    // structural consistency (never parse AST/UI source).
    validate(SchemaKind::CapsuleManifest, &manifest)
        .map_err(|e| ApiError::BadRequest(format!("invalid_manifest:{e}")))?;
    if manifest.get("capsuleId").and_then(Value::as_str) != Some(capsule_id) {
        return Err(ApiError::BadRequest(
            "manifest_capsule_mismatch".to_string(),
        ));
    }
    let version = manifest
        .get("version")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::BadRequest("missing_version".to_string()))?
        .to_string();
    let cap_list: Vec<String> = serde_json::from_value(
        manifest
            .get("capabilities")
            .cloned()
            .unwrap_or_else(|| json!([])),
    )
    .map_err(|_| ApiError::BadRequest("invalid_capabilities".to_string()))?;
    if cap_list.iter().any(|c| !is_valid_capability(c)) {
        return Err(ApiError::BadRequest("unknown_capability".to_string()));
    }
    let expanded = closure(&cap_list)?;
    for c in &expanded {
        if !cap_list.contains(c) {
            return Err(ApiError::BadRequest(format!(
                "capability_dependency_missing:{c}"
            )));
        }
    }
    let ui_source = manifest
        .get("ui")
        .and_then(|u| u.get("source"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    if ui_source.len() as u64 > state.config.bot.max_ui_source_bytes {
        return Err(ApiError::BadRequest("ui_source_too_large".to_string()));
    }
    let manifest_bytes = manifest.to_string().len() as u64;
    if manifest_bytes > state.config.bot.max_manifest_bytes {
        return Err(ApiError::BadRequest("manifest_too_large".to_string()));
    }
    let encrypted_bundle = manifest
        .get("bot")
        .and_then(|b| b.get("encrypted"))
        .cloned()
        .unwrap_or(Value::Null);
    let ui_component_tag = manifest
        .get("ui")
        .and_then(|ui| ui.get("componentTag"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let version_id = new_id("capver");
    let res = sqlx::query(
        r#"
        INSERT INTO bot_capsule_versions
            (id, capsule_id, version, schema_version, min_runtime_version, min_catalog_version,
             capabilities_json, commands_json, settings_json, surfaces_json, actions_json,
             asset_slots_json, network_allowlist_json, ui_component_tag, ui_source,
             encrypted_bot_bundle_json, recipe_provenance_json, status, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
        "#,
    )
    .bind(&version_id)
    .bind(capsule_id)
    .bind(&version)
    .bind(
        manifest
            .get("schemaVersion")
            .and_then(Value::as_str)
            .unwrap_or("1.0"),
    )
    .bind(
        manifest
            .get("minRuntimeVersion")
            .and_then(Value::as_str)
            .unwrap_or("0.1.0"),
    )
    .bind(
        manifest
            .get("minCatalogVersion")
            .and_then(Value::as_str)
            .unwrap_or("1.0"),
    )
    .bind(json!(cap_list).to_string())
    .bind(
        manifest
            .get("commands")
            .cloned()
            .unwrap_or_else(|| json!([]))
            .to_string(),
    )
    .bind(
        manifest
            .get("settings")
            .cloned()
            .unwrap_or_else(|| json!([]))
            .to_string(),
    )
    .bind(
        manifest
            .get("surfaces")
            .cloned()
            .unwrap_or_else(|| json!([]))
            .to_string(),
    )
    .bind(
        manifest
            .get("actions")
            .cloned()
            .unwrap_or_else(|| json!([]))
            .to_string(),
    )
    .bind(
        manifest
            .get("assetSlots")
            .cloned()
            .unwrap_or_else(|| json!([]))
            .to_string(),
    )
    .bind(
        manifest
            .get("networkAllowlist")
            .cloned()
            .unwrap_or_else(|| json!([]))
            .to_string(),
    )
    .bind(&ui_component_tag)
    .bind(ui_source)
    .bind(encrypted_bundle.to_string())
    .bind(manifest.get("recipeProvenance").map(|v| v.to_string()))
    .bind(owner_user_id)
    .execute(&state.pool)
    .await;
    if let Err(e) = res {
        if e.to_string().contains("UNIQUE") {
            return Err(ApiError::Conflict("version_already_exists".to_string()));
        }
        return Err(ApiError::Internal(e.into()));
    }
    let row = sqlx::query(
        "SELECT id, capsule_id, version, status, capabilities_json, min_runtime_version, min_catalog_version, ui_component_tag, created_at, activated_at FROM bot_capsule_versions WHERE id = ?",
    )
    .bind(&version_id)
    .fetch_one(&state.pool)
    .await?;
    version_view_from_row(&row)
}

fn version_view_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<CapsuleVersionView, ApiError> {
    let caps_json: String = row.try_get("capabilities_json")?;
    let capabilities: Vec<String> = serde_json::from_str(&caps_json).unwrap_or_default();
    Ok(CapsuleVersionView {
        id: row.try_get("id")?,
        capsule_id: row.try_get("capsule_id")?,
        version: row.try_get("version")?,
        status: row.try_get("status")?,
        capabilities,
        min_runtime_version: row.try_get("min_runtime_version")?,
        min_catalog_version: row.try_get("min_catalog_version")?,
        ui_component_tag: row.try_get("ui_component_tag").ok().flatten(),
        created_at: row.try_get("created_at")?,
        activated_at: row.try_get("activated_at").ok().flatten(),
    })
}

pub async fn list_versions(
    pool: &SqlitePool,
    capsule_id: &str,
) -> Result<Vec<CapsuleVersionView>, ApiError> {
    let rows = sqlx::query(
        "SELECT id, capsule_id, version, status, capabilities_json, min_runtime_version, min_catalog_version, ui_component_tag, created_at, activated_at FROM bot_capsule_versions WHERE capsule_id = ? ORDER BY created_at ASC",
    )
    .bind(capsule_id)
    .fetch_all(pool)
    .await?;
    rows.iter().map(version_view_from_row).collect()
}

pub async fn activate_version(
    state: &crate::AppState,
    capsule_id: &str,
    version: &str,
    owner_user_id: &str,
) -> Result<CapsuleVersionView, ApiError> {
    ensure_capsules_enabled(state).await?;
    let capsule = load_capsule_view(&state.pool, capsule_id).await?;
    if capsule.owner_user_id != owner_user_id {
        return Err(ApiError::Forbidden("not_capsule_owner".to_string()));
    }
    let bot_id = capsule
        .bot_id
        .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("capsule missing bot identity")))?;
    if capsule.bot_status.as_deref() != Some("active") {
        return Err(ApiError::Conflict("bot_not_provisioned".to_string()));
    }
    let row = sqlx::query(
        "SELECT id, capsule_id, version, status, capabilities_json, min_runtime_version, min_catalog_version, ui_component_tag, created_at, activated_at FROM bot_capsule_versions WHERE capsule_id = ? AND version = ?",
    )
    .bind(capsule_id)
    .bind(version)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("capsule_version_not_found".to_string()))?;
    let version_id: String = row.try_get("id")?;
    let new_caps = version_capabilities(&state.pool, &version_id).await?;
    let old_version_id = capsule.active_version_id.clone();
    let slot_compat = |slots_json: &str| -> std::collections::HashMap<String, (String, String)> {
        let parsed: Vec<Value> = serde_json::from_str(slots_json).unwrap_or_default();
        parsed
            .into_iter()
            .filter_map(|slot| {
                let id = slot.get("id").and_then(Value::as_str)?.to_string();
                let kind = slot.get("type").and_then(Value::as_str).unwrap_or("").to_string();
                let scope = slot.get("scope").and_then(Value::as_str).unwrap_or("room").to_string();
                Some((id, (kind, scope)))
            })
            .collect()
    };
    let mut inherited_bindings: Vec<(String, String, String, String, String)> = Vec::new();
    if let Some(old_id) = old_version_id.as_deref() {
        if old_id != version_id {
            let compatible_slot_ids: Vec<String>;
            let old_slots_json: String = sqlx::query_scalar(
                "SELECT asset_slots_json FROM bot_capsule_versions WHERE id = ?",
            )
            .bind(old_id)
            .fetch_optional(&state.pool)
            .await?
            .unwrap_or_else(|| "[]".to_string());
            let new_slots_json: String = sqlx::query_scalar(
                "SELECT asset_slots_json FROM bot_capsule_versions WHERE id = ?",
            )
            .bind(&version_id)
            .fetch_optional(&state.pool)
            .await?
            .unwrap_or_else(|| "[]".to_string());
            let old_slots = slot_compat(&old_slots_json);
            let new_slots = slot_compat(&new_slots_json);
            compatible_slot_ids = old_slots
                .iter()
                .filter(|(id, signature)| new_slots.get(*id) == Some(signature))
                .map(|(id, _)| id.clone())
                .collect();
            if !compatible_slot_ids.is_empty() {
                let binding_rows = sqlx::query(
                    "SELECT slot_id, scope_kind, scope_key, asset_id, updated_by FROM bot_asset_bindings WHERE capsule_version_id = ?",
                )
                .bind(old_id)
                .fetch_all(&state.pool)
                .await?;
                for binding in binding_rows {
                    let slot_id: String = binding.try_get("slot_id")?;
                    if !compatible_slot_ids.contains(&slot_id) {
                        continue;
                    }
                    inherited_bindings.push((
                        slot_id,
                        binding.try_get("scope_kind")?,
                        binding.try_get("scope_key")?,
                        binding.try_get("asset_id")?,
                        binding.try_get("updated_by")?,
                    ));
                }
            }
        }
    }
    let mut tx = state.pool.begin().await?;
    for (slot_id, scope_kind, scope_key, asset_id, updated_by) in &inherited_bindings {
        sqlx::query(
            r#"
            INSERT OR IGNORE INTO bot_asset_bindings
                (capsule_version_id, slot_id, scope_kind, scope_key, asset_id, updated_by, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            "#,
        )
        .bind(&version_id)
        .bind(slot_id)
        .bind(scope_kind)
        .bind(scope_key)
        .bind(asset_id)
        .bind(updated_by)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("UPDATE bot_capsule_versions SET status = 'superseded' WHERE capsule_id = ? AND status = 'active'")
        .bind(capsule_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE bot_capsule_versions SET status = 'active', activated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(&version_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE bot_capsules SET active_version_id = ?, status = 'active', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(&version_id)
        .bind(capsule_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    // Compute room grant upgrade bookkeeping and emit durable events.
    let grants = sqlx::query(
        "SELECT g.id, g.room_id, g.bot_id, g.status FROM room_bot_grants g WHERE g.capsule_id = ? AND g.status IN ('active','upgrade_pending')",
    )
    .bind(capsule_id)
    .fetch_all(&state.pool)
    .await?;
    for grant in grants {
        let grant_id: String = grant.try_get("id")?;
        let room_id: String = grant.try_get("room_id")?;
        let grant_bot_id: String = grant.try_get("bot_id")?;
        let existing_scopes: Vec<String> =
            sqlx::query_scalar("SELECT scope FROM room_bot_scopes WHERE grant_id = ?")
                .bind(&grant_id)
                .fetch_all(&state.pool)
                .await?;
        let declined: Vec<String> = sqlx::query_scalar(
            "SELECT capability FROM room_bot_declined_capabilities WHERE grant_id = ?",
        )
        .bind(&grant_id)
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();
        let missing: Vec<String> = new_caps
            .iter()
            .filter(|c| !existing_scopes.contains(c) && !declined.contains(c))
            .cloned()
            .collect();
        if !missing.is_empty() {
            sqlx::query("UPDATE room_bot_grants SET status = 'upgrade_pending', version_id = ? WHERE id = ?")
                .bind(&version_id)
                .bind(&grant_id)
                .execute(&state.pool)
                .await?;
            let ctx = event_context(
                actor_kind("capsule", capsule_id, vec!["owner".to_string()]),
                &room_id,
                None,
                Some(origin_capsule(capsule_id, version, None, None)),
                None,
                None,
                None,
            );
            append_event(
                &state.pool,
                &state.bot_signing_key,
                &grant_bot_id,
                "bot.capsule_upgrade_pending",
                ctx,
                json!({ "capsuleId": capsule_id, "version": version, "missingCapabilities": missing }),
            )
            .await?;
        } else {
            sqlx::query("UPDATE room_bot_grants SET status = 'active', version_id = ? WHERE id = ?")
                .bind(&version_id)
                .bind(&grant_id)
                .execute(&state.pool)
                .await?;
            let ctx = event_context(
                actor_kind("capsule", capsule_id, vec!["owner".to_string()]),
                &room_id,
                None,
                Some(origin_capsule(capsule_id, version, None, None)),
                None,
                None,
                None,
            );
            append_event(
                &state.pool,
                &state.bot_signing_key,
                &grant_bot_id,
                "bot.capsule_version_activated",
                ctx,
                json!({ "capsuleId": capsule_id, "versionId": version_id, "version": version }),
            )
            .await?;
        }
    }
    if let Some(runtime_id) = runtime::active_runtime_id(&state.pool).await? {
        let _ = runtime::create_job(
            &state.pool,
            &runtime_id,
            Some(&bot_id),
            Some(&version_id),
            "runtime.activate_capsule_version",
            json!({
                "botId": bot_id,
                "capsuleId": capsule_id,
                "versionId": version_id,
                "version": version,
                "mlsContentEnabled": state.config.bot.mls_content_enabled,
                "mlsDomain": state.config.bot.mls_domain
            }),
        )
        .await;
    }
    // Ensure capsule version row has active status in the response.
    let row = sqlx::query(
        "SELECT id, capsule_id, version, status, capabilities_json, min_runtime_version, min_catalog_version, ui_component_tag, created_at, activated_at FROM bot_capsule_versions WHERE id = ?",
    )
    .bind(&version_id)
    .fetch_one(&state.pool)
    .await?;
    version_view_from_row(&row)
}

pub async fn manifest_json_for_version(
    pool: &SqlitePool,
    capsule_id: &str,
    version: &str,
) -> Result<Value, ApiError> {
    let version_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM bot_capsule_versions WHERE capsule_id = ? AND version = ?",
    )
    .bind(capsule_id)
    .bind(version)
    .fetch_optional(pool)
    .await?;
    let version_id =
        version_id.ok_or_else(|| ApiError::NotFound("capsule_version_not_found".to_string()))?;
    crate::bot::util::load_capsule_manifest_json(pool, &version_id).await
}

pub async fn bot_bundle_for_version(
    pool: &SqlitePool,
    capsule_id: &str,
    version: &str,
) -> Result<Value, ApiError> {
    let row = sqlx::query(
        "SELECT id, version, min_runtime_version, min_catalog_version, encrypted_bot_bundle_json FROM bot_capsule_versions WHERE capsule_id = ? AND version = ?",
    )
    .bind(capsule_id)
    .bind(version)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("capsule_version_not_found".to_string()))?;
    let encrypted: String = row.try_get("encrypted_bot_bundle_json")?;
    let bundle: Value = serde_json::from_str(&encrypted).unwrap_or(Value::Null);
    Ok(json!({
        "capsuleId": capsule_id,
        "version": row.try_get::<String, _>("version")?,
        "minRuntimeVersion": row.try_get::<String, _>("min_runtime_version")?,
        "minCatalogVersion": row.try_get::<String, _>("min_catalog_version")?,
        "encrypted": bundle
    }))
}
