use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct RuntimeConfig {
    pub server_url: String,
    pub runtime_id: Option<String>,
    pub enrollment_token: Option<String>,
    pub master_key: [u8; 32],
    pub keystore_path: PathBuf,
    pub poll_interval_ms: u64,
    pub heartbeat_interval_ms: u64,
    pub max_steps_per_event: usize,
    pub max_nodes: usize,
    pub max_depth: usize,
    pub mls_content_enabled: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("missing required runtime config: {0}")]
    Missing(&'static str),
    #[error("invalid runtime config {0}: {1}")]
    Invalid(&'static str, String),
}

impl RuntimeConfig {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    pub fn from_lookup<F>(lookup: F) -> Result<Self, ConfigError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let get = |key: &str| {
            lookup(key)
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let server_url = get("ATOLL_SERVER_URL")
            .or_else(|| get("BOT_RUNTIME_SERVER_URL"))
            .ok_or(ConfigError::Missing("ATOLL_SERVER_URL"))?;
        let master_raw = get("ATOLL_RUNTIME_MASTER_KEY")
            .or_else(|| get("BOT_RUNTIME_MASTER_KEY"))
            .ok_or(ConfigError::Missing("ATOLL_RUNTIME_MASTER_KEY"))?;
        let master_bytes = URL_SAFE_NO_PAD
            .decode(master_raw.as_bytes())
            .map_err(|e| ConfigError::Invalid("ATOLL_RUNTIME_MASTER_KEY", e.to_string()))?;
        let master_key: [u8; 32] = master_bytes
            .try_into()
            .map_err(|_| ConfigError::Invalid("ATOLL_RUNTIME_MASTER_KEY", "must be 32 bytes base64url".into()))?;
        let keystore_path = get("ATOLL_RUNTIME_KEYSTORE_PATH")
            .or_else(|| get("BOT_RUNTIME_KEYSTORE_PATH"))
            .unwrap_or_else(|| "./runtime-keystore.enc".to_string());
        Ok(Self {
            server_url: server_url.trim_end_matches('/').to_string(),
            runtime_id: get("ATOLL_RUNTIME_ID"),
            enrollment_token: get("ATOLL_RUNTIME_ENROLLMENT_TOKEN")
                .or_else(|| get("BOT_RUNTIME_ENROLLMENT_TOKEN")),
            master_key,
            keystore_path: PathBuf::from(keystore_path),
            poll_interval_ms: get("ATOLL_RUNTIME_POLL_MS")
                .and_then(|v| v.parse().ok())
                .unwrap_or(500),
            heartbeat_interval_ms: get("ATOLL_RUNTIME_HEARTBEAT_MS")
                .and_then(|v| v.parse().ok())
                .unwrap_or(15_000),
            max_steps_per_event: get("ATOLL_RUNTIME_MAX_STEPS")
                .and_then(|v| v.parse().ok())
                .unwrap_or(10_000),
            max_nodes: get("ATOLL_RUNTIME_MAX_NODES")
                .and_then(|v| v.parse().ok())
                .unwrap_or(500),
            max_depth: get("ATOLL_RUNTIME_MAX_DEPTH")
                .and_then(|v| v.parse().ok())
                .unwrap_or(32),
            mls_content_enabled: get("BOT_RUNTIME_MLS_ENABLED")
                .map(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"))
                .unwrap_or(false),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn production_style_env_requires_server_and_master_key() {
        assert!(matches!(
            RuntimeConfig::from_lookup(|_| None),
            Err(ConfigError::Missing("ATOLL_SERVER_URL"))
        ));
        let values = HashMap::from([
            ("ATOLL_SERVER_URL".to_string(), "https://chat.example".to_string()),
            ("ATOLL_RUNTIME_MASTER_KEY".to_string(), URL_SAFE_NO_PAD.encode([1u8; 32])),
            ("ATOLL_RUNTIME_ID".to_string(), "rt_1".to_string()),
            ("ATOLL_RUNTIME_ENROLLMENT_TOKEN".to_string(), "tok".to_string()),
        ]);
        let cfg = RuntimeConfig::from_lookup(|k| values.get(k).cloned()).unwrap();
        assert_eq!(cfg.server_url, "https://chat.example");
        assert_eq!(cfg.runtime_id.as_deref(), Some("rt_1"));
        assert!(!cfg.mls_content_enabled);

        let mut values = values;
        values.insert("BOT_RUNTIME_MLS_ENABLED".to_string(), "true".to_string());
        let cfg = RuntimeConfig::from_lookup(|k| values.get(k).cloned()).unwrap();
        assert!(cfg.mls_content_enabled);
    }
}
