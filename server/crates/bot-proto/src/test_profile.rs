//! Deterministic LLM/reviewer test-profile stubs and production fail-closed rules.
//!
//! Production deployments must configure an actual provider and reviewer; the
//! deterministic stubs are accepted only when the explicit test profile is on.

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServiceProfile {
    Production,
    Test,
}

impl Default for ServiceProfile {
    fn default() -> Self {
        Self::Production
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderSelection {
    /// Selected LLM provider name, e.g. `openai`, `anthropic`, or `stub`.
    pub llm_provider: Option<String>,
    /// Selected security reviewer provider name or `stub`.
    pub reviewer_provider: Option<String>,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ProfileError {
    #[error("production profile requires a configured LLM provider")]
    MissingLlmProvider,
    #[error("production profile requires a configured security reviewer provider")]
    MissingReviewerProvider,
    #[error("deterministic stub providers are only allowed in the test profile")]
    StubInProduction,
}

impl ProviderSelection {
    pub fn validate(&self, profile: ServiceProfile) -> Result<(), ProfileError> {
        let missing = |v: &Option<String>| match v {
            None => true,
            Some(s) => s.trim().is_empty(),
        };
        match profile {
            ServiceProfile::Production => {
                if missing(&self.llm_provider) {
                    return Err(ProfileError::MissingLlmProvider);
                }
                if missing(&self.reviewer_provider) {
                    return Err(ProfileError::MissingReviewerProvider);
                }
                if self
                    .llm_provider
                    .as_deref()
                    .map(|v| v.eq_ignore_ascii_case("stub") || v.eq_ignore_ascii_case("test"))
                    .unwrap_or(false)
                    || self
                        .reviewer_provider
                        .as_deref()
                        .map(|v| v.eq_ignore_ascii_case("stub") || v.eq_ignore_ascii_case("test"))
                        .unwrap_or(false)
                {
                    return Err(ProfileError::StubInProduction);
                }
                Ok(())
            }
            ServiceProfile::Test => Ok(()),
        }
    }
}

/// Deterministic canned completion used only by the test profile.
pub fn deterministic_llm_completion(prompt: &str) -> String {
    // FNV-1a keeps this stable across platforms and Rust versions.
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in prompt.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("stub-completion-{:016x}", hash)
}

/// Deterministic reviewer decision used only by the test profile.
pub fn deterministic_reviewer_decision(ui_source: &str) -> Result<(), String> {
    let lower = ui_source.to_ascii_lowercase();
    for forbidden in [
        "fetch(",
        "xmlhttprequest",
        "eval(",
        "new function",
        "innerhtml",
        "document.cookie",
        "localstorage",
        "onclick=",
        "<script src",
        "import(",
    ] {
        if lower.contains(forbidden) {
            return Err(format!("forbidden UI pattern in test reviewer: {forbidden}"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_rejects_missing_providers_and_stubs() {
        let empty = ProviderSelection::default();
        assert_eq!(
            empty.validate(ServiceProfile::Production),
            Err(ProfileError::MissingLlmProvider)
        );
        let only_llm = ProviderSelection {
            llm_provider: Some("openai".into()),
            reviewer_provider: None,
        };
        assert_eq!(
            only_llm.validate(ServiceProfile::Production),
            Err(ProfileError::MissingReviewerProvider)
        );
        let stub = ProviderSelection {
            llm_provider: Some("stub".into()),
            reviewer_provider: Some("openai".into()),
        };
        assert_eq!(
            stub.validate(ServiceProfile::Production),
            Err(ProfileError::StubInProduction)
        );
        let valid = ProviderSelection {
            llm_provider: Some("openai".into()),
            reviewer_provider: Some("openai".into()),
        };
        assert_eq!(valid.validate(ServiceProfile::Production), Ok(()));
    }

    #[test]
    fn test_profile_stubs_are_deterministic_and_reject_malicious_ui() {
        assert_eq!(
            ProviderSelection::default().validate(ServiceProfile::Test),
            Ok(())
        );
        assert_eq!(
            deterministic_llm_completion("hello"),
            deterministic_llm_completion("hello")
        );
        assert_ne!(
            deterministic_llm_completion("hello"),
            deterministic_llm_completion("world")
        );
        assert!(deterministic_reviewer_decision(
            "<template><button>Ask</button></template>"
        )
        .is_ok());
        assert!(deterministic_reviewer_decision(
            "<template><button onclick=\"fetch('x')\">Ask</button></template>"
        )
        .is_err());
    }
}
