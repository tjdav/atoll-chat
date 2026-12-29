use std::path::PathBuf;

/// Explicit host-provided configuration for the sticker catalog.
///
/// The crate never reads environment variables. An embedding server maps its
/// own environment settings (for example `STICKER_CATALOG_ENABLED`,
/// `STICKER_ASSET_DIR`, `STICKER_DEFAULT_PRESET`, `STICKER_MAX_PAGE_SIZE`,
/// `STICKER_VERIFY_CHECKSUMS` and `STICKER_ON_DEMAND_ENABLED`) into this
/// struct.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StickerSettings {
    /// When false, every sticker route responds with `503 Service Unavailable`.
    pub enabled: bool,
    /// Directory containing a published `manifest.json` and `files/` tree.
    pub asset_dir: PathBuf,
    /// Preset preferred for catalog previews and default file responses.
    pub default_preset: String,
    /// Hard cap applied to catalog page sizes.
    pub max_page_size: usize,
    /// Verify each file's SHA-256 against the manifest during startup.
    /// File existence and byte size are always checked.
    pub verify_checksums: bool,
    /// Reserved flag for a future on-demand generator. The route is always a
    /// documented `501 Not Implemented` stub in this version.
    pub on_demand_enabled: bool,
}

impl StickerSettings {
    /// Construct enabled catalog settings with conservative defaults.
    pub fn new(asset_dir: impl Into<PathBuf>) -> Self {
        Self {
            enabled: true,
            asset_dir: asset_dir.into(),
            default_preset: "atoll".to_string(),
            max_page_size: 100,
            verify_checksums: true,
            on_demand_enabled: false,
        }
    }

    pub fn with_enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    pub fn with_default_preset(mut self, preset: impl Into<String>) -> Self {
        self.default_preset = preset.into();
        self
    }

    pub fn with_max_page_size(mut self, max_page_size: usize) -> Self {
        self.max_page_size = max_page_size;
        self
    }

    pub fn with_verify_checksums(mut self, verify_checksums: bool) -> Self {
        self.verify_checksums = verify_checksums;
        self
    }

    pub fn with_on_demand_enabled(mut self, on_demand_enabled: bool) -> Self {
        self.on_demand_enabled = on_demand_enabled;
        self
    }
}
