use crate::config::EngineConfig;
use crate::error::EngineError;
use crate::validator::{validate_ui_source, ValidationResult};
use async_trait::async_trait;
use bot_proto::test_profile::{deterministic_reviewer_decision, ProviderSelection, ServiceProfile};
use serde_json::{json, Value};

#[async_trait]
pub trait UiReviewer: Send + Sync {
    async fn review(&self, source: &str) -> Result<(), Vec<String>>;
}

pub struct DeterministicReviewer;

#[async_trait]
impl UiReviewer for DeterministicReviewer {
    async fn review(&self, source: &str) -> Result<(), Vec<String>> {
        deterministic_reviewer_decision(source).map_err(|e| vec![e])
    }
}

pub struct ProductionReviewer {
    url: Option<String>,
    provider: Option<String>,
}

#[async_trait]
impl UiReviewer for ProductionReviewer {
    async fn review(&self, source: &str) -> Result<(), Vec<String>> {
        // Production reviewers must be explicitly configured and must never fall back to the stub.
        let Some(provider) = self.provider.as_deref() else {
            return Err(vec!["reviewer provider not configured".into()]);
        };
        if provider.eq_ignore_ascii_case("stub") || provider.eq_ignore_ascii_case("test") {
            return Err(vec!["stub reviewer not allowed in production".into()]);
        }
        let Some(url) = self.url.as_deref() else {
            return Err(vec!["reviewer endpoint not configured; failing closed".into()]);
        };
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| vec![format!("reviewer client error: {e}")])?;
        let resp = client
            .post(url)
            .json(&json!({ "source": source, "provider": provider }))
            .send()
            .await
            .map_err(|e| vec![format!("reviewer unavailable: {e}")])?;
        if !resp.status().is_success() {
            return Err(vec![format!("reviewer returned status {}", resp.status())]);
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| vec![format!("reviewer invalid response: {e}")])?;
        if body.get("approved").and_then(Value::as_bool) == Some(true) {
            Ok(())
        } else {
            let reasons = body
                .get("reasons")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_else(|| vec!["reviewer rejected generated UI".into()]);
            Err(reasons)
        }
    }
}

pub fn reviewer_for_config(config: &EngineConfig) -> std::sync::Arc<dyn UiReviewer> {
    match config.profile {
        ServiceProfile::Test => std::sync::Arc::new(DeterministicReviewer),
        ServiceProfile::Production => {
            let provider = ProviderSelection {
                llm_provider: config.llm_provider.clone(),
                reviewer_provider: config.reviewer_provider.clone(),
            };
            if provider.validate(ServiceProfile::Production).is_err() {
                std::sync::Arc::new(ProductionReviewer {
                    url: None,
                    provider: None,
                })
            } else {
                std::sync::Arc::new(ProductionReviewer {
                    url: config.reviewer_url.clone(),
                    provider: config.reviewer_provider.clone(),
                })
            }
        }
    }
}

pub fn generated_ui_source(recipe_id: &str) -> String {
    match recipe_id {
        "magic-8-ball" => concat!(
            "<template>\n",
            "  <div class=\"magic-8-ball\">\n",
            "    <ui-text token=\"result\"></ui-text>\n",
            "    <ui-button action=\"shake\">Ask</ui-button>\n",
            "  </div>\n",
            "</template>\n",
            "<script type=\"module\">\n",
            "export const getters = {\n",
            "  result: ({ state }) => state.result ?? 'Ask the Magic 8-Ball'\n",
            "}\n",
            "</script>\n",
            "<style>\n",
            ".magic-8-ball { display: flex; flex-direction: column; gap: 8px; }\n",
            "</style>\n"
        )
        .to_string(),
        _ => concat!(
            "<template>\n",
            "  <div class=\"capsule-ui\"><ui-text token=\"title\"></ui-text></div>\n",
            "</template>\n",
            "<script type=\"module\">\n",
            "export const getters = { title: () => 'Capsule' }\n",
            "</script>\n",
            "<style>\n",
            ".capsule-ui { padding: 8px; }\n",
            "</style>\n"
        )
        .to_string(),
    }
}

pub struct UiGateOutput {
    pub source: String,
    pub attempts: u32,
    pub validation: ValidationResult,
}

pub async fn validate_and_review_ui(
    recipe_id: &str,
    config: &EngineConfig,
    reviewer: &dyn UiReviewer,
) -> Result<UiGateOutput, EngineError> {
    let max_attempts = 3u32;
    let mut last_reasons: Vec<String> = Vec::new();
    for attempt in 1..=max_attempts {
        let source = generated_ui_source(recipe_id);
        let static_result = validate_ui_source(&source, config.max_ui_source_bytes);
        if !static_result.valid {
            last_reasons = static_result
                .errors
                .iter()
                .map(|e| format!("{}: {}", e.code, e.message))
                .collect();
            continue;
        }
        match reviewer.review(&source).await {
            Ok(()) => {
                return Ok(UiGateOutput {
                    source,
                    attempts: attempt,
                    validation: ValidationResult {
                        valid: true,
                        errors: vec![],
                    },
                })
            }
            Err(reasons) => {
                last_reasons = reasons;
            }
        }
    }
    Err(EngineError::Refusal(format!(
        "unsafe_output: UI validation failed after {max_attempts} attempts: {}",
        last_reasons.join("; ")
    )))
}
