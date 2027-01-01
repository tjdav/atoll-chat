use bot_proto::test_profile::{ProviderSelection, ServiceProfile};

#[derive(Debug, Clone)]
pub struct EngineConfig {
    pub bind: String,
    pub service_token: Option<String>,
    pub profile: ServiceProfile,
    pub recipe_only: bool,
    pub llm_provider: Option<String>,
    pub reviewer_provider: Option<String>,
    pub reviewer_url: Option<String>,
    pub llm_url: Option<String>,
    pub llm_api_key: Option<String>,
    pub llm_timeout_seconds: u64,
    pub catalog_version: String,
    pub engine_version: String,
    pub max_ui_source_bytes: usize,
    pub telemetry_tier: String,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("invalid engine config: {0}")]
    Invalid(String),
}

impl EngineConfig {
    pub fn test_default() -> Self {
        Self {
            bind: "127.0.0.1:0".into(),
            service_token: None,
            profile: ServiceProfile::Test,
            recipe_only: false,
            llm_provider: Some("stub".into()),
            reviewer_provider: Some("stub".into()),
            reviewer_url: None,
            llm_url: None,
            llm_api_key: None,
            llm_timeout_seconds: 20,
            catalog_version: "1.0".into(),
            engine_version: env!("CARGO_PKG_VERSION").into(),
            max_ui_source_bytes: 262_144,
            telemetry_tier: "ephemeral".into(),
        }
    }

    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    pub fn from_lookup<F>(lookup: F) -> Result<Self, ConfigError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let get = |k: &str| lookup(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        let profile = match get("BOBTAIL_ENGINE_PROFILE").unwrap_or_else(|| "production".into()).as_str() {
            "test" => ServiceProfile::Test,
            "production" => ServiceProfile::Production,
            other => return Err(ConfigError::Invalid(format!("unknown profile {other}"))),
        };
        let recipe_only = get("BOBTAIL_RECIPE_ONLY")
            .map(|value| {
                value.eq_ignore_ascii_case("true")
                    || value == "1"
                    || value.eq_ignore_ascii_case("yes")
                    || value.eq_ignore_ascii_case("on")
            })
            .unwrap_or(false);
        let llm_provider = get("BOBTAIL_LLM_PROVIDER");
        let reviewer_provider = get("BOBTAIL_REVIEWER_PROVIDER");
        if !recipe_only {
            ProviderSelection {
                llm_provider: llm_provider.clone(),
                reviewer_provider: reviewer_provider.clone(),
            }
            .validate(profile)
            .map_err(|e| ConfigError::Invalid(e.to_string()))?;
        }
        Ok(Self {
            bind: get("BOBTAIL_ENGINE_BIND").unwrap_or_else(|| "127.0.0.1:8090".into()),
            service_token: get("BOBTAIL_ENGINE_SERVICE_TOKEN"),
            profile,
            recipe_only,
            llm_provider,
            reviewer_provider,
            reviewer_url: get("BOBTAIL_REVIEWER_URL"),
            llm_url: get("BOBTAIL_LLM_URL"),
            llm_api_key: get("BOBTAIL_LLM_API_KEY"),
            llm_timeout_seconds: get("BOBTAIL_LLM_TIMEOUT_SECONDS")
                .and_then(|v| v.parse().ok())
                .unwrap_or(20),
            catalog_version: get("BOBTAIL_CATALOG_VERSION").unwrap_or_else(|| "1.0".into()),
            engine_version: env!("CARGO_PKG_VERSION").into(),
            max_ui_source_bytes: get("BOBTAIL_MAX_UI_SOURCE_BYTES")
                .and_then(|v| v.parse().ok())
                .unwrap_or(262_144),
            telemetry_tier: get("BOBTAIL_TELEMETRY_TIER").unwrap_or_else(|| "ephemeral".into()),
        })
    }

    pub fn selection(&self) -> ProviderSelection {
        ProviderSelection {
            llm_provider: self.llm_provider.clone(),
            reviewer_provider: self.reviewer_provider.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn recipe_only_production_allows_missing_external_providers() {
        let cfg = EngineConfig::from_lookup(|key| match key {
            "BOBTAIL_ENGINE_PROFILE" => Some("production".to_string()),
            "BOBTAIL_RECIPE_ONLY" => Some("true".to_string()),
            _ => None,
        })
        .expect("recipe-only production config");
        assert_eq!(cfg.profile, ServiceProfile::Production);
        assert!(cfg.recipe_only);
        assert!(cfg.llm_provider.is_none());
        assert!(cfg.reviewer_provider.is_none());

        let strict = EngineConfig::from_lookup(|key| match key {
            "BOBTAIL_ENGINE_PROFILE" => Some("production".to_string()),
            _ => None,
        });
        assert!(strict.is_err(), "production without providers must stay fail-closed");
    }

    #[test]
    fn recipe_only_parses_common_truthy_values() {
        let values = HashMap::from([
            ("BOBTAIL_ENGINE_PROFILE".to_string(), "production".to_string()),
            ("BOBTAIL_RECIPE_ONLY".to_string(), "1".to_string()),
        ]);
        let cfg = EngineConfig::from_lookup(|key| values.get(key).cloned()).unwrap();
        assert!(cfg.recipe_only);
    }
}
