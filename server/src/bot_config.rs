//! Bot-platform feature flags and operational limits (bot-spec-v1 §5.1).

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotConfig {
    pub bots_enabled: bool,
    pub capsules_enabled: bool,
    pub engine_available: bool,
    pub engine_url: Option<String>,
    pub llm_proxy_enabled: bool,
    pub operator_queue_enabled: bool,
    pub webhooks_enabled: bool,
    pub max_capsules_per_user: u32,
    pub max_bots_per_room: u32,
    pub max_bots_per_user: u32,
    pub max_state_bytes_per_bot: u64,
    pub max_state_keys_per_bot: u32,
    pub max_timers_per_bot: u32,
    pub max_manifest_bytes: u64,
    pub max_ui_source_bytes: u64,
    pub max_asset_bytes: u64,
    pub max_command_payload_bytes: u64,
    pub max_events_per_minute: u32,
    pub max_webhooks_per_minute: u32,
    pub auto_suspend_failure_threshold: u32,
    pub llm_daily_budget_units: u64,
    pub event_log_retention_days: u64,
    pub command_ttl_hours: u64,
    pub state_revoke_grace_days: u64,
    pub runtime_enrollment_token: Option<String>,
    pub server_signing_key_path: String,
    /// `production` (default) or `test` (deterministic LLM/reviewer stubs only).
    pub engine_profile: String,
    /// Recipe-only engine mode: deterministic catalog matching and templates without external AI.
    pub recipe_only: bool,
    /// Enables bot MLS content membership and content/history decryption.
    pub mls_content_enabled: bool,
    /// Instance hostname used in CoreCrypto ClientId domain values.
    pub mls_domain: Option<String>,
    pub llm_provider: Option<String>,
    pub reviewer_provider: Option<String>,
    pub engine_service_token: Option<String>,
    pub engine_timeout_seconds: u64,
    pub llm_base_url: Option<String>,
    pub llm_api_key: Option<String>,
    pub llm_default_model: String,
    pub proxy_allow_private_ips: bool,
}

impl Default for BotConfig {
    fn default() -> Self {
        Self {
            bots_enabled: false,
            capsules_enabled: false,
            engine_available: false,
            engine_url: None,
            llm_proxy_enabled: false,
            operator_queue_enabled: false,
            webhooks_enabled: false,
            max_capsules_per_user: 100,
            max_bots_per_room: 25,
            max_bots_per_user: 100,
            max_state_bytes_per_bot: 10 * 1024 * 1024,
            max_state_keys_per_bot: 10_000,
            max_timers_per_bot: 100,
            max_manifest_bytes: 262_144,
            max_ui_source_bytes: 262_144,
            max_asset_bytes: 52_428_800,
            max_command_payload_bytes: 65_536,
            max_events_per_minute: 600,
            max_webhooks_per_minute: 120,
            auto_suspend_failure_threshold: 5,
            llm_daily_budget_units: 100_000,
            event_log_retention_days: 30,
            command_ttl_hours: 24,
            state_revoke_grace_days: 30,
            runtime_enrollment_token: None,
            server_signing_key_path: "./data/bot-server-signing.key".to_string(),
            engine_profile: "production".to_string(),
            recipe_only: false,
            mls_content_enabled: false,
            mls_domain: None,
            llm_provider: None,
            reviewer_provider: None,
            engine_service_token: None,
            engine_timeout_seconds: 30,
            llm_base_url: None,
            llm_api_key: None,
            llm_default_model: "gpt-4o-mini".to_string(),
            proxy_allow_private_ips: false,
        }
    }
}

fn parse_bool(value: Option<String>, default: bool) -> bool {
    match value {
        Some(v) => {
            let v = v.trim();
            v.eq_ignore_ascii_case("true") || v == "1"
        }
        None => default,
    }
}

fn parse_u32(value: Option<String>, default: u32) -> Result<u32, String> {
    match value {
        Some(v) => v
            .trim()
            .parse::<u32>()
            .map_err(|_| format!("invalid bot config value: {v}")),
        None => Ok(default),
    }
}

fn parse_u64(value: Option<String>, default: u64) -> Result<u64, String> {
    match value {
        Some(v) => v
            .trim()
            .parse::<u64>()
            .map_err(|_| format!("invalid bot config value: {v}")),
        None => Ok(default),
    }
}

impl BotConfig {
    /// Read bot platform configuration from a lookup function. Invalid numeric
    /// values fall back to the documented default rather than crashing startup.
    pub fn from_lookup<F>(lookup: F) -> Self
    where
        F: Fn(&str) -> Option<String>,
    {
        let defaults = Self::default();
        let get = |key: &str| lookup(key);
        Self {
            bots_enabled: parse_bool(get("BOTS_ENABLED"), defaults.bots_enabled),
            capsules_enabled: parse_bool(get("CAPSULES_ENABLED"), defaults.capsules_enabled),
            engine_available: parse_bool(get("BOT_ENGINE_AVAILABLE"), defaults.engine_available),
            engine_url: get("BOT_ENGINE_URL")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            llm_proxy_enabled: parse_bool(
                get("BOT_LLM_PROXY_ENABLED"),
                defaults.llm_proxy_enabled,
            ),
            operator_queue_enabled: parse_bool(
                get("BOT_OPERATOR_QUEUE_ENABLED"),
                defaults.operator_queue_enabled,
            ),
            webhooks_enabled: parse_bool(get("BOT_WEBHOOKS_ENABLED"), defaults.webhooks_enabled),
            max_capsules_per_user: parse_u32(
                get("SERVER_MAX_CAPSULES_PER_USER"),
                defaults.max_capsules_per_user,
            )
            .unwrap_or(defaults.max_capsules_per_user),
            max_bots_per_room: parse_u32(
                get("SERVER_MAX_BOTS_PER_ROOM"),
                defaults.max_bots_per_room,
            )
            .unwrap_or(defaults.max_bots_per_room),
            max_bots_per_user: parse_u32(
                get("SERVER_MAX_BOTS_PER_USER"),
                defaults.max_bots_per_user,
            )
            .unwrap_or(defaults.max_bots_per_user),
            max_state_bytes_per_bot: parse_u64(
                get("BOT_MAX_STATE_BYTES_PER_BOT"),
                defaults.max_state_bytes_per_bot,
            )
            .unwrap_or(defaults.max_state_bytes_per_bot),
            max_state_keys_per_bot: parse_u32(
                get("BOT_MAX_STATE_KEYS_PER_BOT"),
                defaults.max_state_keys_per_bot,
            )
            .unwrap_or(defaults.max_state_keys_per_bot),
            max_timers_per_bot: parse_u32(
                get("BOT_MAX_TIMERS_PER_BOT"),
                defaults.max_timers_per_bot,
            )
            .unwrap_or(defaults.max_timers_per_bot),
            max_manifest_bytes: parse_u64(
                get("BOT_MAX_MANIFEST_BYTES"),
                defaults.max_manifest_bytes,
            )
            .unwrap_or(defaults.max_manifest_bytes),
            max_ui_source_bytes: parse_u64(
                get("BOT_MAX_UI_SOURCE_BYTES"),
                defaults.max_ui_source_bytes,
            )
            .unwrap_or(defaults.max_ui_source_bytes),
            max_asset_bytes: parse_u64(
                get("BOT_MAX_ASSET_BYTES"),
                defaults.max_asset_bytes,
            )
            .unwrap_or(defaults.max_asset_bytes),
            max_command_payload_bytes: parse_u64(
                get("BOT_MAX_COMMAND_PAYLOAD_BYTES"),
                defaults.max_command_payload_bytes,
            )
            .unwrap_or(defaults.max_command_payload_bytes),
            max_events_per_minute: parse_u32(
                get("BOT_MAX_EVENTS_PER_MINUTE"),
                defaults.max_events_per_minute,
            )
            .unwrap_or(defaults.max_events_per_minute),
            max_webhooks_per_minute: parse_u32(
                get("BOT_MAX_WEBHOOKS_PER_MINUTE"),
                defaults.max_webhooks_per_minute,
            )
            .unwrap_or(defaults.max_webhooks_per_minute),
            auto_suspend_failure_threshold: parse_u32(
                get("BOT_AUTO_SUSPEND_FAILURE_THRESHOLD"),
                defaults.auto_suspend_failure_threshold,
            )
            .unwrap_or(defaults.auto_suspend_failure_threshold),
            llm_daily_budget_units: parse_u64(
                get("BOT_LLM_DAILY_BUDGET_UNITS"),
                defaults.llm_daily_budget_units,
            )
            .unwrap_or(defaults.llm_daily_budget_units),
            event_log_retention_days: parse_u64(
                get("BOT_EVENT_LOG_RETENTION_DAYS"),
                defaults.event_log_retention_days,
            )
            .unwrap_or(defaults.event_log_retention_days),
            command_ttl_hours: parse_u64(
                get("BOT_COMMAND_TTL_HOURS"),
                defaults.command_ttl_hours,
            )
            .unwrap_or(defaults.command_ttl_hours),
            state_revoke_grace_days: parse_u64(
                get("BOT_STATE_REVOKE_GRACE_DAYS"),
                defaults.state_revoke_grace_days,
            )
            .unwrap_or(defaults.state_revoke_grace_days),
            runtime_enrollment_token: get("BOT_RUNTIME_ENROLLMENT_TOKEN")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            server_signing_key_path: get("BOT_SERVER_SIGNING_KEY_PATH")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(defaults.server_signing_key_path),
            engine_profile: get("BOT_ENGINE_PROFILE")
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .unwrap_or(defaults.engine_profile),
            recipe_only: parse_bool(get("BOT_ENGINE_RECIPE_ONLY"), defaults.recipe_only),
            mls_content_enabled: parse_bool(
                get("BOT_MLS_CONTENT_ENABLED"),
                defaults.mls_content_enabled,
            ),
            mls_domain: get("BOT_MLS_DOMAIN")
                .map(|s| s.trim().trim_end_matches('.').to_ascii_lowercase())
                .filter(|s| !s.is_empty()),
            llm_provider: get("BOT_LLM_PROVIDER")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            reviewer_provider: get("BOT_REVIEWER_PROVIDER")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            engine_service_token: get("BOT_ENGINE_SERVICE_TOKEN")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            engine_timeout_seconds: parse_u64(
                get("BOT_ENGINE_TIMEOUT_SECONDS"),
                defaults.engine_timeout_seconds,
            )
            .unwrap_or(defaults.engine_timeout_seconds),
            llm_base_url: get("BOT_LLM_BASE_URL")
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| !s.is_empty()),
            llm_api_key: get("BOT_LLM_API_KEY")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            llm_default_model: get("BOT_LLM_DEFAULT_MODEL")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(defaults.llm_default_model),
            proxy_allow_private_ips: parse_bool(
                get("BOT_PROXY_ALLOW_PRIVATE_IPS"),
                defaults.proxy_allow_private_ips,
            ),
        }
    }

    /// Validate profile/provider combinations. Production refuses to start the
    /// engine without a configured provider/reviewer or when stubs are selected.
    pub fn validate_for_env(&self, app_env: &str) -> Result<(), String> {
        if self.engine_profile != "production" && self.engine_profile != "test" {
            return Err(format!(
                "invalid BOT_ENGINE_PROFILE '{}': expected production or test",
                self.engine_profile
            ));
        }
        if app_env == "production" && self.engine_profile == "test" {
            return Err("BOT_ENGINE_PROFILE=test is not allowed when APP_ENV=production".to_string());
        }
        if let Some(domain) = self.mls_domain.as_deref() {
            if domain.trim().is_empty()
                || domain.len() > 253
                || domain.starts_with('.')
                || domain.ends_with('.')
                || !domain
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
            {
                return Err(format!("invalid BOT_MLS_DOMAIN '{domain}'"));
            }
        }
        if self.mls_content_enabled && self.mls_domain.is_none() {
            return Err("BOT_MLS_DOMAIN is required when BOT_MLS_CONTENT_ENABLED=true".to_string());
        }
        let profile = if self.engine_profile == "test" {
            bot_proto::test_profile::ServiceProfile::Test
        } else {
            bot_proto::test_profile::ServiceProfile::Production
        };
        let selection = bot_proto::test_profile::ProviderSelection {
            llm_provider: self.llm_provider.clone(),
            reviewer_provider: self.reviewer_provider.clone(),
        };
        if self.engine_available || self.engine_profile == "test" {
            if self.engine_available && !self.recipe_only {
                selection
                    .validate(profile)
                    .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    pub fn from_env() -> Self {
        Self::from_lookup(|key| std::env::var(key).ok())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn defaults_cover_required_bot_configuration() {
        let cfg = BotConfig::default();
        assert!(!cfg.bots_enabled);
        assert!(!cfg.capsules_enabled);
        assert_eq!(cfg.max_bots_per_room, 25);
        assert_eq!(cfg.max_bots_per_user, 100);
        assert_eq!(cfg.command_ttl_hours, 24);
        assert_eq!(cfg.state_revoke_grace_days, 30);
        assert_eq!(cfg.max_manifest_bytes, 262_144);
    }

    #[test]
    fn production_profile_refuses_missing_providers_and_stub() {
        let mut cfg = BotConfig::default();
        cfg.engine_available = true;
        assert!(cfg.validate_for_env("production").is_err());
        cfg.llm_provider = Some("stub".into());
        cfg.reviewer_provider = Some("stub".into());
        assert!(cfg.validate_for_env("production").is_err());
        cfg.engine_profile = "test".into();
        assert!(cfg.validate_for_env("production").is_err());
        assert!(cfg.validate_for_env("development").is_ok());
        let mut recipe_only = BotConfig::default();
        recipe_only.engine_available = true;
        recipe_only.recipe_only = true;
        assert!(recipe_only.validate_for_env("production").is_ok());

        let mut mls = BotConfig::default();
        mls.mls_content_enabled = true;
        assert!(mls.validate_for_env("production").is_err());
        mls.mls_domain = Some("bad domain".into());
        assert!(mls.validate_for_env("production").is_err());
        mls.mls_domain = Some("chat.example.com".into());
        assert!(mls.validate_for_env("production").is_ok());
    }

    #[test]
    fn lookup_parses_flags_limits_and_invalid_values_fall_back() {
        let values = HashMap::from([
            ("BOTS_ENABLED".to_string(), "true".to_string()),
            ("CAPSULES_ENABLED".to_string(), "1".to_string()),
            ("SERVER_MAX_BOTS_PER_ROOM".to_string(), "50".to_string()),
            ("BOT_MAX_STATE_BYTES_PER_BOT".to_string(), "not-a-number".to_string()),
            ("BOT_COMMAND_TTL_HOURS".to_string(), "48".to_string()),
            ("BOT_ENGINE_URL".to_string(), " http://engine:9000 ".to_string()),
            ("BOT_ENGINE_RECIPE_ONLY".to_string(), "true".to_string()),
            ("BOT_MLS_CONTENT_ENABLED".to_string(), "true".to_string()),
            ("BOT_MLS_DOMAIN".to_string(), " Chat.Example.COM. ".to_string()),
        ]);
        let cfg = BotConfig::from_lookup(|key| values.get(key).cloned());
        assert!(cfg.bots_enabled);
        assert!(cfg.capsules_enabled);
        assert_eq!(cfg.max_bots_per_room, 50);
        assert_eq!(cfg.max_state_bytes_per_bot, 10 * 1024 * 1024);
        assert_eq!(cfg.command_ttl_hours, 48);
        assert_eq!(cfg.engine_url.as_deref(), Some("http://engine:9000"));
        assert!(cfg.recipe_only);
        assert!(cfg.mls_content_enabled);
        assert_eq!(cfg.mls_domain.as_deref(), Some("chat.example.com"));
    }
}
