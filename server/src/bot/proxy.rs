use crate::bot::grants::has_capability;
use crate::error::ApiError;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::net::IpAddr;
use std::time::Duration;
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct ProxyRequest {
    pub url: String,
    pub method: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProxyResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body_base64: String,
}

async fn bot_has_any_capability(
    pool: &SqlitePool,
    bot_id: &str,
    capability: &str,
) -> Result<bool, ApiError> {
    let grants: Vec<String> = sqlx::query_scalar(
        "SELECT room_id FROM room_bot_grants WHERE bot_id = ? AND status = 'active'",
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    for rid in grants {
        if has_capability(pool, bot_id, &rid, capability).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn host_matches_allowlist(host: &str, entry: &str) -> bool {
    let entry = entry.trim();
    if entry.is_empty() {
        return false;
    }
    if let Some(suffix) = entry.strip_prefix("*.") {
        return host == suffix || host.ends_with(&format!(".{suffix}"));
    }
    if entry.contains("://") {
        // URL pattern: compare host component.
        if let Ok(url) = reqwest::Url::parse(entry) {
            if let Some(pattern_host) = url.host_str() {
                if pattern_host == host {
                    return true;
                }
                if let Some(suffix) = pattern_host.strip_prefix("*.") {
                    return host == suffix || host.ends_with(&format!(".{suffix}"));
                }
            }
        }
    }
    host.eq_ignore_ascii_case(entry)
}

fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 64
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
        }
    }
}

pub async fn outbound_proxy(
    state: &crate::AppState,
    bot_id: &str,
    req: ProxyRequest,
) -> Result<ProxyResponse, ApiError> {
    if !bot_has_any_capability(&state.pool, bot_id, "network_http").await? {
        return Err(ApiError::Forbidden("missing_capability:network_http".to_string()));
    }
    let url = reqwest::Url::parse(&req.url)
        .map_err(|_| ApiError::BadRequest("invalid_url".to_string()))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(ApiError::BadRequest("unsupported_url_scheme".to_string()));
    }
    let host = url
        .host_str()
        .ok_or_else(|| ApiError::BadRequest("invalid_url_host".to_string()))?
        .to_string();
    // Capsule allowlist check.
    let allowlist_raw: Option<String> = sqlx::query_scalar(
        r#"
        SELECT v.network_allowlist_json
        FROM bot_identities b
        JOIN bot_capsules c ON c.id = b.capsule_id
        JOIN bot_capsule_versions v ON v.id = c.active_version_id
        WHERE b.id = ?
        "#,
    )
    .bind(bot_id)
    .fetch_optional(&state.pool)
    .await?;
    let allowlist: Vec<String> =
        serde_json::from_str(&allowlist_raw.unwrap_or_else(|| "[]".to_string())).unwrap_or_default();
    if !allowlist.iter().any(|entry| host_matches_allowlist(&host, entry)) {
        return Err(ApiError::Forbidden("domain_not_allowlisted".to_string()));
    }
    // Resolve and block private/metadata addresses unless explicitly allowed (tests only).
    if !state.config.bot.proxy_allow_private_ips {
        let port = url.port_or_known_default().unwrap_or(80);
        let addrs: Vec<_> = tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|_| ApiError::BadRequest("dns_resolution_failed".to_string()))?
            .collect();
        if addrs.is_empty() {
            return Err(ApiError::BadRequest("dns_resolution_failed".to_string()));
        }
        for addr in addrs {
            if is_private_ip(addr.ip()) {
                return Err(ApiError::Forbidden("private_address_blocked".to_string()));
            }
        }
    }
    let method = reqwest::Method::from_bytes(
        req.method.unwrap_or_else(|| "GET".to_string()).to_ascii_uppercase().as_bytes(),
    )
    .map_err(|_| ApiError::BadRequest("invalid_method".to_string()))?;
    if matches!(method, reqwest::Method::CONNECT | reqwest::Method::TRACE) {
        return Err(ApiError::BadRequest("method_not_allowed".to_string()));
    }
    let body = req.body.unwrap_or_default().into_bytes();
    if body.len() > 1024 * 1024 {
        return Err(ApiError::InternalCustom(
            StatusCode::PAYLOAD_TOO_LARGE,
            "proxy_request_too_large".to_string(),
        ));
    }
    let timeout = Duration::from_millis(req.timeout_ms.unwrap_or(10_000).min(30_000));
    let client = reqwest::Client::builder()
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| ApiError::Internal(e.into()))?;
    let mut request = client.request(method, url.clone());
    if let Some(headers) = req.headers {
        for (k, v) in headers {
            if k.eq_ignore_ascii_case("host") || k.eq_ignore_ascii_case("content-length") {
                continue;
            }
            request = request.header(k, v);
        }
    }
    if !body.is_empty() {
        request = request.body(body);
    }
    let resp = request.send().await.map_err(|_| {
        ApiError::InternalCustom(StatusCode::BAD_GATEWAY, "proxy_request_failed".to_string())
    })?;
    if resp.status().is_redirection() {
        return Err(ApiError::Forbidden("redirect_blocked".to_string()));
    }
    let status = resp.status().as_u16();
    let mut headers = HashMap::new();
    for (k, v) in resp.headers() {
        if let Ok(s) = v.to_str() {
            headers.insert(k.as_str().to_string(), s.to_string());
        }
    }
    let bytes = resp.bytes().await.map_err(|_| {
        ApiError::InternalCustom(StatusCode::BAD_GATEWAY, "proxy_response_failed".to_string())
    })?;
    if bytes.len() > 10 * 1024 * 1024 {
        return Err(ApiError::InternalCustom(
            StatusCode::BAD_GATEWAY,
            "proxy_response_too_large".to_string(),
        ));
    }
    Ok(ProxyResponse {
        status,
        headers,
        body_base64: base64::Engine::encode(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD,
            &bytes,
        ),
    })
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct LlmCompleteRequest {
    pub prompt: Option<String>,
    pub messages: Option<Vec<Value>>,
    pub model: Option<String>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f32>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct LlmCompleteResponse {
    pub text: String,
    pub model: String,
    pub provider: String,
    pub usage: Value,
}

pub async fn llm_complete(
    state: &crate::AppState,
    bot_id: &str,
    req: LlmCompleteRequest,
) -> Result<LlmCompleteResponse, ApiError> {
    if !state.config.bot.llm_proxy_enabled {
        return Err(ApiError::Forbidden("llm_proxy_disabled".to_string()));
    }
    if !bot_has_any_capability(&state.pool, bot_id, "use_llm").await? {
        return Err(ApiError::Forbidden("missing_capability:use_llm".to_string()));
    }
    let base_url = state
        .config
        .bot
        .llm_base_url
        .as_deref()
        .ok_or_else(|| {
            ApiError::InternalCustom(StatusCode::SERVICE_UNAVAILABLE, "llm_provider_unavailable".to_string())
        })?
        .trim_end_matches('/');
    let day = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let used: i64 = sqlx::query_scalar(
        "SELECT COALESCE(units, 0) FROM bot_llm_usage WHERE bot_id = ? AND day = ?",
    )
    .bind(bot_id)
    .bind(&day)
    .fetch_optional(&state.pool)
    .await?
    .unwrap_or(0);
    if used >= state.config.bot.llm_daily_budget_units as i64 {
        return Err(ApiError::TooManyRequests {
            message: "llm_budget_exceeded".to_string(),
            reset_at: chrono::Utc::now() + chrono::Duration::hours(1),
        });
    }
    let model = req
        .model
        .clone()
        .unwrap_or_else(|| state.config.bot.llm_default_model.clone());
    let messages = req.messages.unwrap_or_else(|| {
        vec![json!({
            "role": "user",
            "content": req.prompt.clone().unwrap_or_default()
        })]
    });
    let payload = json!({
        "model": model,
        "messages": messages,
        "max_tokens": req.max_tokens,
        "temperature": req.temperature,
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| ApiError::Internal(e.into()))?;
    let mut request = client.post(format!("{base_url}/chat/completions")).json(&payload);
    if let Some(key) = state.config.bot.llm_api_key.as_deref() {
        request = request.header("authorization", format!("Bearer {key}"));
    }
    let resp = request.send().await.map_err(|_| {
        ApiError::InternalCustom(StatusCode::BAD_GATEWAY, "llm_request_failed".to_string())
    })?;
    if !resp.status().is_success() {
        return Err(ApiError::InternalCustom(
            StatusCode::BAD_GATEWAY,
            format!("llm_provider_error_{}", resp.status().as_u16()),
        ));
    }
    let value: Value = resp.json().await.map_err(|_| {
        ApiError::InternalCustom(StatusCode::BAD_GATEWAY, "llm_invalid_response".to_string())
    })?;
    let text = value
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let usage = value.get("usage").cloned().unwrap_or_else(|| json!({}));
    let units = usage
        .get("total_tokens")
        .and_then(Value::as_i64)
        .unwrap_or(1)
        .max(1);
    sqlx::query(
        r#"
        INSERT INTO bot_llm_usage (bot_id, day, units, requests)
        VALUES (?, ?, ?, 1)
        ON CONFLICT(bot_id, day) DO UPDATE SET
            units = units + excluded.units,
            requests = requests + 1
        "#,
    )
    .bind(bot_id)
    .bind(&day)
    .bind(units)
    .execute(&state.pool)
    .await?;
    Ok(LlmCompleteResponse {
        text,
        model: value
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or(&model)
            .to_string(),
        provider: "platform".to_string(),
        usage,
    })
}
