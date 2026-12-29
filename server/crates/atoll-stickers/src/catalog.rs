//! Startup manifest loading, path/checksum validation and the in-memory catalog.

use crate::config::StickerSettings;
use crate::manifest::{
    is_valid_preset_key, is_valid_sha256, is_valid_sticker_id, Manifest, ManifestFile,
    ManifestSticker, ReviewStatus,
};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tracing::{error, info, warn};

/// Summary of a catalog load attempt. Counts refer to stickers.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LoadReport {
    pub loaded: usize,
    pub skipped: usize,
    pub bundle_id: Option<String>,
    /// Per-item warnings that never include absolute filesystem paths.
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct ResolvedFile {
    pub metadata: ManifestFile,
    pub disk_path: PathBuf,
}

#[derive(Debug, Clone)]
pub(crate) struct CatalogEntry {
    pub sticker: ManifestSticker,
    pub files: BTreeMap<String, ResolvedFile>,
}

#[derive(Debug, Clone)]
struct CatalogData {
    entries: BTreeMap<String, CatalogEntry>,
    report: LoadReport,
}

/// Read-only in-memory catalog backed by files on disk.
///
/// Cloning is cheap and shares the loaded catalog. A missing or invalid
/// manifest produces an empty catalog plus an error log and a report; it never
/// panics or aborts startup.
#[derive(Debug, Clone)]
pub struct StickerCatalog {
    settings: StickerSettings,
    data: Arc<CatalogData>,
}

impl StickerCatalog {
    /// Load a published bundle from `settings.asset_dir`.
    pub fn load(settings: StickerSettings) -> Self {
        let mut warnings = Vec::new();
        if !settings.enabled {
            info!("sticker catalog disabled");
            return Self {
                settings,
                data: Arc::new(CatalogData {
                    entries: BTreeMap::new(),
                    report: LoadReport::default(),
                }),
            };
        }

        let root = match settings.asset_dir.canonicalize() {
            Ok(root) if root.is_dir() => root,
            Ok(_) => {
                error!("sticker asset directory is not a directory");
                return Self::empty_with_warning(
                    settings,
                    "sticker asset directory is not a directory",
                );
            }
            Err(err) => {
                error!(reason = %err.kind(), "sticker asset directory is unavailable");
                return Self::empty_with_warning(
                    settings,
                    "sticker asset directory is unavailable",
                );
            }
        };

        let manifest_path = root.join("manifest.json");
        let raw = match fs::read_to_string(&manifest_path) {
            Ok(raw) => raw,
            Err(err) => {
                error!(reason = %err.kind(), "sticker manifest is missing or unreadable");
                return Self::empty_with_warning(
                    settings,
                    "sticker manifest is missing or unreadable",
                );
            }
        };

        let manifest = match Manifest::parse(&raw) {
            Ok(manifest) => manifest,
            Err(err) => {
                error!(reason = %err, "sticker manifest is invalid");
                warnings.push(format!("invalid manifest: {err}"));
                let mut data = CatalogData {
                    entries: BTreeMap::new(),
                    report: LoadReport::default(),
                };
                data.report.warnings = warnings;
                return Self {
                    settings,
                    data: Arc::new(data),
                };
            }
        };

        let bundle_id = manifest.bundle_id.clone();
        let mut entries = BTreeMap::new();
        let mut skipped = 0usize;

        for sticker in manifest.stickers {
            let sticker_id = sticker.id.clone();
            match resolve_entry(&root, &settings, sticker) {
                Ok(entry) => {
                    if entries.contains_key(&entry.sticker.id) {
                        skipped += 1;
                        let reason = "duplicate sticker id";
                        warn!(sticker_id = %sticker_id, reason, "skipping sticker");
                        warnings.push(format!("{sticker_id}: {reason}"));
                    } else {
                        entries.insert(entry.sticker.id.clone(), entry);
                    }
                }
                Err(reason) => {
                    skipped += 1;
                    warn!(sticker_id = %sticker_id, reason = %reason, "skipping sticker");
                    warnings.push(format!("{sticker_id}: {reason}"));
                }
            }
        }

        let loaded = entries.len();
        let report = LoadReport {
            loaded,
            skipped,
            bundle_id: Some(bundle_id),
            warnings,
        };
        info!(loaded, skipped, "sticker catalog loaded");
        Self {
            settings,
            data: Arc::new(CatalogData { entries, report }),
        }
    }

    fn empty_with_warning(settings: StickerSettings, warning: &str) -> Self {
        Self {
            settings,
            data: Arc::new(CatalogData {
                entries: BTreeMap::new(),
                report: LoadReport {
                    loaded: 0,
                    skipped: 0,
                    bundle_id: None,
                    warnings: vec![warning.to_string()],
                },
            }),
        }
    }

    pub fn settings(&self) -> &StickerSettings {
        &self.settings
    }

    pub fn is_enabled(&self) -> bool {
        self.settings.enabled
    }

    pub fn report(&self) -> &LoadReport {
        &self.data.report
    }

    pub(crate) fn entries(&self) -> &BTreeMap<String, CatalogEntry> {
        &self.data.entries
    }

    pub(crate) fn entry(&self, id: &str) -> Option<&CatalogEntry> {
        self.data.entries.get(id)
    }
}

fn resolve_entry(
    root: &Path,
    settings: &StickerSettings,
    sticker: ManifestSticker,
) -> Result<CatalogEntry, String> {
    if !is_valid_sticker_id(&sticker.id) {
        return Err("invalid sticker id".to_string());
    }
    if sticker.category.trim().is_empty() {
        return Err("missing category".to_string());
    }
    if sticker.style_version.trim().is_empty() {
        return Err("missing style version".to_string());
    }
    if !is_valid_sha256(&sticker.prompt_hash) {
        return Err("invalid prompt hash".to_string());
    }
    if sticker.review_status != ReviewStatus::Approved || !sticker.alpha_verified {
        return Err("sticker is not approved with verified alpha".to_string());
    }
    if sticker.files.is_empty() {
        return Err("sticker has no files".to_string());
    }

    let mut files = BTreeMap::new();
    for (preset, metadata) in sticker.files.iter() {
        if !is_valid_preset_key(preset) {
            return Err("invalid preset key".to_string());
        }
        let disk_path = resolve_file_path(root, settings, &sticker.id, preset, metadata)?;
        files.insert(
            preset.clone(),
            ResolvedFile {
                metadata: metadata.clone(),
                disk_path,
            },
        );
    }

    Ok(CatalogEntry { sticker, files })
}

fn resolve_file_path(
    root: &Path,
    settings: &StickerSettings,
    sticker_id: &str,
    preset: &str,
    metadata: &ManifestFile,
) -> Result<PathBuf, String> {
    if metadata.content_type.is_empty()
        || !metadata
            .content_type
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'.' | b'+' | b'-'))
    {
        return Err("invalid content type".to_string());
    }
    if metadata.width == 0 || metadata.height == 0 || metadata.bytes == 0 {
        return Err("invalid file dimensions or size".to_string());
    }
    if !is_valid_sha256(&metadata.sha256) {
        return Err("invalid file sha256".to_string());
    }
    validate_manifest_path(sticker_id, preset, &metadata.path)?;

    let candidate = root.join(&metadata.path);
    let canonical = candidate
        .canonicalize()
        .map_err(|_| "file is missing or unreadable".to_string())?;
    if !canonical.starts_with(root) {
        return Err("file resolves outside the asset directory".to_string());
    }
    let fs_meta =
        fs::metadata(&canonical).map_err(|_| "file metadata is unreadable".to_string())?;
    if !fs_meta.is_file() {
        return Err("file path is not a regular file".to_string());
    }
    if fs_meta.len() != metadata.bytes {
        return Err("file byte size mismatch".to_string());
    }
    if settings.verify_checksums {
        let actual = sha256_file(&canonical).map_err(|_| "file could not be read".to_string())?;
        if actual != metadata.sha256 {
            return Err("file sha256 mismatch".to_string());
        }
    }
    Ok(canonical)
}

/// Enforce the bundle contract path shape: `files/<sticker_id>/<preset>.<ext>`.
fn validate_manifest_path(sticker_id: &str, preset: &str, path: &str) -> Result<(), String> {
    if path.is_empty() || path.contains('\\') || path.contains('\0') {
        return Err("unsafe file path".to_string());
    }
    let segments: Vec<&str> = path.split('/').collect();
    if segments.len() != 3 || segments[0] != "files" || segments[1] != sticker_id {
        return Err("invalid file path".to_string());
    }
    let filename = segments[2];
    let prefix = format!("{preset}.");
    let Some(extension) = filename.strip_prefix(&prefix) else {
        return Err("file path does not match preset".to_string());
    };
    if extension.is_empty()
        || !extension
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    {
        return Err("invalid file extension".to_string());
    }
    Ok(())
}

fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut handle = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = handle.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}
