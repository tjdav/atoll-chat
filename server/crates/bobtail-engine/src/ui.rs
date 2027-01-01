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

/// Policy reviewer for production recipe-only mode. Recipe UI is rendered
/// deterministically from schema-validated declarative templates, so no
/// external model is needed; the same static policy checks still fail closed.
pub struct RecipeOnlyReviewer;

#[async_trait]
impl UiReviewer for RecipeOnlyReviewer {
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
    if config.recipe_only {
        return std::sync::Arc::new(RecipeOnlyReviewer);
    }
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

fn escape_html_text(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn escape_html_attr(input: &str) -> String {
    escape_html_text(input).replace('"', "&quot;")
}

fn render_template_node(node: &Value, indent: usize, out: &mut String) {
    let pad = " ".repeat(indent);
    let tag = node["tag"].as_str().unwrap_or("div");
    out.push_str(&pad);
    out.push('<');
    out.push_str(tag);
    if let Some(attrs) = node.get("attrs").and_then(Value::as_object) {
        for (name, value) in attrs {
            match value {
                Value::Bool(true) => {
                    out.push(' ');
                    out.push_str(name);
                    out.push_str("=\"\"");
                }
                Value::Bool(false) | Value::Null => {}
                Value::String(text) => {
                    out.push(' ');
                    out.push_str(name);
                    out.push_str("=\"");
                    out.push_str(&escape_html_attr(text));
                    out.push('"');
                }
                other => {
                    out.push(' ');
                    out.push_str(name);
                    out.push_str("=\"");
                    out.push_str(&escape_html_attr(&other.to_string()));
                    out.push('"');
                }
            }
        }
    }
    out.push('>');
    if let Some(text) = node.get("text").and_then(Value::as_str) {
        out.push_str(&escape_html_text(text));
    }
    let children = node
        .get("children")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    if children.is_empty() {
        out.push_str("</");
        out.push_str(tag);
        out.push_str(">\n");
        return;
    }
    out.push('\n');
    for child in children {
        render_template_node(child, indent + 2, out);
    }
    out.push_str(&pad);
    out.push_str("</");
    out.push_str(tag);
    out.push_str(">\n");
}

fn template_class(template: Option<&Value>, fallback: &str) -> String {
    template
        .and_then(|t| t.get("class"))
        .and_then(Value::as_str)
        .filter(|value| {
            !value.is_empty()
                && value
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        })
        .unwrap_or(fallback)
        .to_string()
}

pub fn generated_ui_source(recipe: &Value) -> String {
    let recipe_id = recipe["id"].as_str().unwrap_or("capsule");
    let ui = recipe.get("ui");
    let template = ui.and_then(|value| value.get("template"));
    let class = template_class(template, if recipe_id == "magic-8-ball" { "magic-8-ball" } else { "capsule-ui" });
    let mut getters: Vec<String> = Vec::new();
    let title = template
        .and_then(|t| t.get("title"))
        .and_then(Value::as_str)
        .or_else(|| recipe.get("label").and_then(Value::as_str))
        .unwrap_or("Capsule");
    getters.push(format!("  title: () => {}", serde_json::to_string(title).unwrap_or_else(|_| "\"Capsule\"".into())));
    let initial_text = template
        .and_then(|t| t.get("initialText"))
        .and_then(Value::as_str)
        .unwrap_or(if recipe_id == "magic-8-ball" { "Ask the Magic 8-Ball" } else { "" });
    if !initial_text.is_empty() {
        getters.push(format!(
            "  result: ({{ state }}) => state.result ?? {}",
            serde_json::to_string(initial_text).unwrap_or_else(|_| "\"\"".into())
        ));
    }
    let mut body = String::new();
    if let Some(nodes) = template.and_then(|t| t.get("nodes")).and_then(Value::as_array) {
        for node in nodes {
            render_template_node(node, 4, &mut body);
        }
    } else if recipe_id == "magic-8-ball" {
        body.push_str("    <ui-text token=\"result\"></ui-text>\n");
        body.push_str("    <ui-button action=\"shake\">Ask</ui-button>\n");
    } else {
        body.push_str("    <ui-text token=\"title\"></ui-text>\n");
    }
    let mut style = format!(
        ".{class} {{ display: flex; flex-direction: column; gap: 8px; padding: 8px; }}\n"
    );
    if class == "capsule-ui" {
        style = ".capsule-ui { padding: 8px; }\n".to_string();
    }
    format!(
        "<template>\n  <div class=\"{class}\">\n{body}  </div>\n</template>\n<script type=\"module\">\nexport const getters = {{\n{}\n}}\n</script>\n<style>\n{style}</style>\n",
        getters.join(",\n")
    )
}

pub struct UiGateOutput {
    pub source: String,
    pub attempts: u32,
    pub validation: ValidationResult,
}

pub async fn validate_and_review_ui(
    recipe: &Value,
    config: &EngineConfig,
    reviewer: &dyn UiReviewer,
) -> Result<UiGateOutput, EngineError> {
    let max_attempts = 3u32;
    let mut last_reasons: Vec<String> = Vec::new();
    for attempt in 1..=max_attempts {
        let source = generated_ui_source(recipe);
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
