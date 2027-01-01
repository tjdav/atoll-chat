use crate::catalog::primitive_entries;
use crate::composer::compose_recipe_with_mode;
use crate::config::EngineConfig;
use crate::validator::validate_recipe;
use async_trait::async_trait;
use bot_proto::test_profile::ServiceProfile;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Debug, thiserror::Error)]
pub enum ProviderError {
    #[error("llm provider unavailable: {0}")]
    Unavailable(String),
    #[error("llm provider returned invalid response: {0}")]
    InvalidResponse(String),
}

#[async_trait]
pub trait LlmProvider: Send + Sync {
    async fn complete(&self, prompt: &str) -> Result<Value, ProviderError>;
}

/// Deterministic test-profile provider. It never contacts a network and always
/// returns a bounded, schema-valid recipe shape for any non-empty intent.
pub struct DeterministicProvider;

#[async_trait]
impl LlmProvider for DeterministicProvider {
    async fn complete(&self, prompt: &str) -> Result<Value, ProviderError> {
        if prompt.contains("[test:malformed]") {
            return Ok(Value::String("not-json".to_string()));
        }
        if prompt.contains("[test:unsafe]") {
            let mut recipe = deterministic_recipe("unsafe intent");
            recipe["handlers"]["run"]["type"] = json!("loop");
            return Ok(recipe);
        }
        let intent = prompt
            .lines()
            .find_map(|line| line.strip_prefix("INTENT: "))
            .unwrap_or("composed task")
            .trim();
        let hash = fnv1a(intent);
        Ok(deterministic_recipe(&format!("composed-{hash:016x}")))
    }
}

fn fnv1a(value: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in value.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn deterministic_recipe(id: &str) -> Value {
    let id = if id.starts_with("composed-") && id.len() <= 64 {
        id.to_string()
    } else {
        format!("composed-{:016x}", fnv1a(id))
    };
    json!({
        "schemaVersion": "1.0",
        "id": id,
        "version": "1.0.0",
        "label": "Composed Capsule",
        "description": "Capsule composed deterministically from the primitive catalog.",
        "kind": "pure",
        "target": "capsule",
        "minRuntimeVersion": "0.1.0",
        "minCatalogVersion": "1.0",
        "capabilities": ["read_commands"],
        "handlers": {
            "run": {
                "type": "expose-command",
                "config": {
                    "name": "run",
                    "description": "Run composed handler",
                    "argsSchema": {"type": "object"}
                },
                "children": [{
                    "type": "reply-local",
                    "config": {
                        "resultType": "text",
                        "body": "Composed response from the verified recipe."
                    }
                }]
            }
        },
        "ui": {"mode": "none"}
    })
}

pub struct UnavailableProvider {
    pub reason: String,
}

#[async_trait]
impl LlmProvider for UnavailableProvider {
    async fn complete(&self, _prompt: &str) -> Result<Value, ProviderError> {
        Err(ProviderError::Unavailable(self.reason.clone()))
    }
}

pub struct HttpProvider {
    pub url: String,
    pub api_key: Option<String>,
    pub timeout_seconds: u64,
}

#[async_trait]
impl LlmProvider for HttpProvider {
    async fn complete(&self, prompt: &str) -> Result<Value, ProviderError> {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(self.timeout_seconds.clamp(1, 120)))
            .build()
            .map_err(|e| ProviderError::Unavailable(e.to_string()))?;
        let mut req = client.post(&self.url).json(&json!({
            "messages": [
                { "role": "system", "content": "You are a Bobtail Capsule composer. Return only JSON matching the requested recipe schema." },
                { "role": "user", "content": prompt }
            ],
            "response_format": { "type": "json_object" },
            "temperature": 0
        }));
        if let Some(key) = self.api_key.as_deref() {
            req = req.header("authorization", format!("Bearer {key}"));
        }
        let resp = req
            .send()
            .await
            .map_err(|e| ProviderError::Unavailable(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(ProviderError::Unavailable(format!(
                "provider status {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| ProviderError::InvalidResponse(e.to_string()))?;
        if let Some(content) = body
            .get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(Value::as_str)
        {
            return serde_json::from_str::<Value>(content)
                .map_err(|e| ProviderError::InvalidResponse(format!("provider JSON content invalid: {e}")));
        }
        Ok(body)
    }
}

pub fn provider_for_config(config: &EngineConfig) -> Arc<dyn LlmProvider> {
    if config.recipe_only {
        return Arc::new(UnavailableProvider {
            reason: "recipe-only mode disables tier-2 AI composition".into(),
        });
    }
    match config.profile {
        ServiceProfile::Test => Arc::new(DeterministicProvider),
        ServiceProfile::Production => {
            if config
                .llm_provider
                .as_deref()
                .map(|p| p.eq_ignore_ascii_case("stub") || p.eq_ignore_ascii_case("test"))
                .unwrap_or(true)
            {
                return Arc::new(UnavailableProvider {
                    reason: "production LLM provider is not configured with a non-stub provider".into(),
                });
            }
            match config.llm_url.as_deref() {
                Some(url) => Arc::new(HttpProvider {
                    url: url.to_string(),
                    api_key: config.llm_api_key.clone(),
                    timeout_seconds: config.llm_timeout_seconds,
                }),
                None => Arc::new(UnavailableProvider {
                    reason: "production LLM endpoint is not configured; failing closed".into(),
                }),
            }
        }
    }
}

pub fn build_compose_prompt(intent: &str, locale: Option<&str>) -> String {
    let catalog: Vec<String> = primitive_entries()
        .into_iter()
        .filter(|p| p["status"] == "normative")
        .map(|p| {
            format!(
                "{} ({}) capabilities={}",
                p["id"].as_str().unwrap_or(""),
                p["kind"].as_str().unwrap_or(""),
                p["capabilities"]
            )
        })
        .collect();
    format!(
        "Compose a private Capsule for the user intent using ONLY normative primitives from the pinned catalog.\n\
         Return a single JSON RecipeV1 object with schemaVersion=1.0, id (lowercase kebab-case), version, label, description, kind (pure|assisted|operated), target=capsule, capabilities, handlers (trigger-root primitive instances), optional ui.mode.\n\
         Do not include code, HTML, scripts, credentials, tenant identifiers, or reserved/deferred primitives.\n\
         Locale: {}\n\
         Normative catalog: {}\n\
         INTENT: {}\n",
        locale.unwrap_or("en"),
        catalog.join("; "),
        intent
    )
}

/// Tier-2 composition: call provider with catalog prompt, validate structured
/// output, retry once with validation feedback, then refuse if still invalid.
pub async fn compose_with_provider(
    provider: &dyn LlmProvider,
    intent: &str,
    locale: Option<&str>,
    slots: Option<&Value>,
) -> Value {
    let base_prompt = build_compose_prompt(intent, locale);
    let mut feedback = String::new();
    let mut attempts = 0u32;
    let mut last_reason = "composition_failed".to_string();
    for attempt in 1..=2u32 {
        attempts = attempt;
        let prompt = if feedback.is_empty() {
            base_prompt.clone()
        } else {
            format!("{base_prompt}\nVALIDATION_ERRORS: {feedback}\nReturn corrected JSON only.")
        };
        let raw = match provider.complete(&prompt).await {
            Ok(value) => value,
            Err(err) => {
                last_reason = err.to_string();
                feedback = last_reason.clone();
                continue;
            }
        };
        let parsed = match raw {
            Value::String(text) => match serde_json::from_str::<Value>(&text) {
                Ok(v) => v,
                Err(e) => {
                    last_reason = format!("provider output is not valid JSON: {e}");
                    feedback = last_reason.clone();
                    continue;
                }
            },
            other => other,
        };
        let recipe = parsed
            .get("recipe")
            .cloned()
            .unwrap_or_else(|| parsed.clone());
        let validation = validate_recipe(&recipe);
        if !validation.valid {
            let messages: Vec<String> = validation
                .errors
                .iter()
                .map(|e| format!("{}:{}:{}", e.code, e.path, e.message))
                .collect();
            last_reason = format!("provider recipe invalid: {}", messages.join("; "));
            feedback = last_reason.clone();
            continue;
        }
        match compose_recipe_with_mode(recipe, slots, "composed", locale) {
            Ok(mut composition) => {
                if let Some(obj) = composition.as_object_mut() {
                    obj.insert(
                        "provenance".to_string(),
                        json!({
                            "recipeId": obj.get("recipeId").cloned().unwrap_or(Value::Null),
                            "recipeVersion": obj.get("recipeVersion").cloned().unwrap_or(Value::Null),
                            "mode": "composed",
                            "engineVersion": env!("CARGO_PKG_VERSION"),
                            "attempts": attempts
                        }),
                    );
                }
                return composition;
            }
            Err(err) => {
                last_reason = err.to_string();
                feedback = last_reason.clone();
            }
        }
    }
    json!({
        "kind": "refusal",
        "refusal": {
            "code": "composition_failed",
            "message": "The composer could not produce a valid verified Capsule composition.",
            "attempts": attempts,
            "reason": last_reason
        }
    })
}
