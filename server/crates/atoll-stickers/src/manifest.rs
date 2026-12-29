//! Versioned sticker bundle manifest types and structural validation.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use thiserror::Error;

pub const SUPPORTED_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum ManifestError {
    #[error("manifest JSON is invalid: {0}")]
    InvalidJson(String),
    #[error("unsupported manifest schema_version: {0}")]
    UnsupportedSchemaVersion(u32),
    #[error("manifest missing or invalid field: {0}")]
    InvalidField(&'static str),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[serde(deny_unknown_fields)]
pub struct ModelInfo {
    pub id: String,
    pub license: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum ReviewStatus {
    Pending,
    Approved,
    Rejected,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[serde(deny_unknown_fields)]
pub struct ManifestFile {
    pub path: String,
    pub content_type: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[serde(deny_unknown_fields)]
pub struct ManifestSticker {
    pub id: String,
    pub category: String,
    pub tags: Vec<String>,
    pub style_version: String,
    pub seed: i64,
    pub prompt_hash: String,
    #[serde(default)]
    pub prompt: Option<String>,
    pub alpha_verified: bool,
    pub review_status: ReviewStatus,
    pub created_at: String,
    #[serde(default)]
    pub full_bleed: bool,
    #[serde(default)]
    pub rejection_reason: Option<String>,
    pub files: BTreeMap<String, ManifestFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub schema_version: u32,
    pub bundle_id: String,
    pub generated_at: String,
    pub forge_version: String,
    pub model: ModelInfo,
    pub stickers: Vec<ManifestSticker>,
}

impl Manifest {
    /// Parse and validate the manifest envelope. Per-sticker file checks happen
    /// in the catalog loader so one bad item can be skipped without rejecting
    /// the whole bundle.
    pub fn parse(raw: &str) -> Result<Self, ManifestError> {
        let manifest: Manifest =
            serde_json::from_str(raw).map_err(|err| ManifestError::InvalidJson(err.to_string()))?;
        manifest.validate_envelope()?;
        Ok(manifest)
    }

    pub fn validate_envelope(&self) -> Result<(), ManifestError> {
        if self.schema_version != SUPPORTED_SCHEMA_VERSION {
            return Err(ManifestError::UnsupportedSchemaVersion(self.schema_version));
        }
        if self.bundle_id.trim().is_empty() {
            return Err(ManifestError::InvalidField("bundle_id"));
        }
        if self.generated_at.trim().is_empty() {
            return Err(ManifestError::InvalidField("generated_at"));
        }
        if self.forge_version.trim().is_empty() {
            return Err(ManifestError::InvalidField("forge_version"));
        }
        if self.model.id.trim().is_empty() {
            return Err(ManifestError::InvalidField("model.id"));
        }
        if self.model.license.trim().is_empty() {
            return Err(ManifestError::InvalidField("model.license"));
        }
        Ok(())
    }
}

pub(crate) fn is_valid_sticker_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("stk_") else {
        return false;
    };
    !rest.is_empty()
        && rest
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

pub(crate) fn is_valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn is_valid_preset_key(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_' || byte == b'-'
        })
}
