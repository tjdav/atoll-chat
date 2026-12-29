use std::env;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct RateLimitConfig {
    pub invite_create_hourly: u32,
    pub invite_create_daily: u32,
    pub invite_redeem_per_min: u32,
    pub kp_claim_per_min: u32,
    pub kp_claim_hourly: u32,
    pub login_per_min: u32,
    pub login_lockout_min: u32,
    pub export_rate_limit_hours: u64,
    pub presign_per_min: u32,
    pub oprf_blind_per_min: u32,
    pub oprf_blind_per_hour: u32,
    pub read_state_per_min: u32,
    pub preference_per_min: u32,
    pub rate_device_name_per_min: u32,
    pub rate_admin_oprf_rotate_per_hour: u32,
    pub rate_room_metadata_per_min: u32,
    pub rate_edit_per_min: u32,
    pub rate_reaction_per_min: u32,
    pub rate_member_list_per_min: u32,
    pub rate_recover_start_per_min: u32,
    pub rate_recover_start_per_hour: u32,
    pub rate_link_preview_per_min: u32,
    pub rate_model_download_per_min: u32,
    pub rate_turn_credentials_per_min: u32,
    pub rate_session_create_hourly: u32,
    pub rate_session_create_daily: u32,
    pub rate_session_join_per_min: u32,
    pub rate_session_heartbeat_per_min: u32,
    pub rate_session_signal_per_min: u32,
    pub rate_call_signal_per_min: u32,
    pub rate_bot_create_per_hour: u32,
    pub rate_bot_grant_per_hour: u32,
    pub rate_bot_token_issue_per_hour: u32,
    pub rate_bot_command_per_min: u32,
    pub rate_bot_message_per_min: u32,
    pub rate_bot_command_result_per_min: u32,
    pub rate_bot_local_message_per_min: u32,
    pub rate_bot_key_rotate_per_hour: u32,
    pub rate_bot_observer_stream_per_min: u32,
    pub rate_operator_queue_list_per_min: u32,
    pub rate_operator_queue_respond_per_min: u32,
    pub rate_operator_queue_enqueue_per_min: u32,
    pub rate_websocket_auth_per_min: u32,
    pub rate_p2p_signal_per_min: u32,
    pub rate_mls_self_repair_per_min: u32,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub app_env: String,
    pub app_url: Option<String>,
    pub app_name: String,
    #[allow(dead_code)]
    pub log_level: String,
    pub server_bind: String,
    pub db_path: String,
    pub db_busy_timeout_ms: u64,
    pub opaque_oprf_key_path: String,
    pub oprf_blind_enabled: bool,
    pub username_oprf_enabled: bool,
    pub key_transparency_enabled: bool,
    // used by Task 34b
    pub key_transparency_log_path: String,
    // used by Task 34b
    pub key_transparency_auditor_keys: Option<String>,
    pub link_preview_proxy_enabled: bool,
    pub link_preview_proxy_timeout_seconds: u64,
    pub link_preview_proxy_max_bytes: u64,
    pub link_preview_proxy_key_path: String,

    pub extension_proxy_enabled: bool,
    // used by Task 45.2
    pub extension_proxy_max_requests_per_min: u32,
    // used by Task 45.2
    pub extension_proxy_max_requests_per_hour: u32,
    // used by Task 45.2
    pub extension_proxy_max_requests_per_min_total: u32,
    // used by Task 45.2
    pub extension_proxy_max_requests_per_hour_total: u32,
    // used by Task 45.2
    pub extension_proxy_max_bandwidth_per_hour_bytes: u64,
    // used by Task 45.2
    pub extension_proxy_max_bandwidth_per_day_bytes: u64,
    // used by Task 45.2
    pub extension_proxy_max_bandwidth_per_hour_bytes_total: u64,
    // used by Task 45.2
    pub extension_proxy_max_bandwidth_per_day_bytes_total: u64,
    pub extension_proxy_timeout_connect_seconds: u64,
    pub extension_proxy_timeout_read_seconds: u64,
    pub extension_proxy_max_response_bytes: u64,
    pub extension_proxy_max_request_bytes: u64,
    pub extension_proxy_user_agent: String,
    pub extension_proxy_deny_domains: String,
    pub extension_proxy_deny_domains_path: String,
    pub sessions_enabled: bool,
    pub server_max_sessions_per_room: u32,
    pub server_max_session_participants: u32,
    pub session_heartbeat_interval_seconds: u64,
    pub session_heartbeat_timeout_seconds: u64,
    pub session_occupancy_debounce_ms: u64,
    pub session_types_config_path: String,

    pub calling_enabled: bool,
    pub turn_url: String,
    pub turn_shared_secret: String,
    pub turn_ttl_seconds: u64,
    pub call_max_participants: u32,
    /// Call media backend: "mesh" (default) or "livekit".
    pub call_backend: String,
    pub livekit_url: String,
    pub livekit_api_key: String,
    pub livekit_api_secret: String,
    pub livekit_token_endpoint: String,
    pub livekit_instance_token: String,
    /// Tenant id sent to the platform LiveKit token broker.
    pub tenant_id: String,
    /// Prefix for LiveKit room names when sharing a cluster.
    pub call_room_namespace: String,

    pub model_hosting_enabled: bool,
    pub model_hosting_mode: String,
    pub model_external_base_url: Option<String>,
    pub model_storage_path: PathBuf,
    pub stt_models_path: PathBuf,
    pub tts_models_path: PathBuf,
    pub native_stt_models_path: PathBuf,
    pub stt_default_model: String,
    pub tts_default_model: String,
    pub backup_include_models: bool,

    pub sticker_catalog_enabled: bool,
    pub sticker_asset_dir: PathBuf,
    pub sticker_default_preset: String,
    pub sticker_max_page_size: usize,
    pub sticker_verify_checksums: bool,
    pub sticker_on_demand_enabled: bool,

    pub altcha_enabled: bool,
    pub altcha_hmac_secret: String,
    pub altcha_algorithm: String,
    pub altcha_cost: u32,
    /// When set, the first (owner) registration must present this token.
    /// Unset keeps the classic open bootstrap.
    pub owner_claim_token: Option<String>,
    pub session_expiry_days: u32,
    pub session_sliding: bool,
    pub max_file_size_bytes: u64,
    pub server_max_devices_per_user: u32,
    pub invite_default_uses: i64,
    pub invite_expiry_days: i64,
    pub invite_code_length: usize,
    pub invite_limited_max_uses: i64,
    pub invite_limited_max_open: i64,
    pub room_invite_default_uses: i64,
    pub room_invite_code_length: usize,
    pub server_max_room_metadata_bytes: i64,
    pub max_room_metadata_bytes: usize,
    pub server_max_edit_window_seconds: i64,
    pub edit_window_seconds: i64,
    pub bot_command_ttl_hours: u64,
    pub max_starred_items_per_user: u32,
    pub preferences_max_encrypted_bytes: usize,
    pub rate_limits: RateLimitConfig,
    pub cleanup_enabled: bool,
    pub cleanup_interval_minutes: u64,
    pub cleanup_startup_delay_secs: u64,
    pub audit_retention_days: u64,
    pub data_retention_days: u64,
    pub sync_event_retention_days: u64,
    pub pending_mls_remove_timeout_days: u64,
    pub export_rate_limit_hours: u64,
    pub trust_proxy: bool,
    pub hsts_max_age: u64,
    pub hsts_include_subdomains: bool,
    pub client_static_dir: Option<String>,
    pub websocket_url: String,
    pub pusher_app_id: String,
    pub pusher_app_key: String,
    pub pusher_app_secret: String,
    pub websocket_auth_path: String,
    pub websocket_enable_client_events: bool,
    pub websocket_public_url: Option<String>,

    pub storage_backend: String,
    pub storage_fs_path: PathBuf,
    pub s3_endpoint: Option<String>,
    pub s3_region: String,
    pub s3_bucket: Option<String>,
    pub s3_access_key_id: Option<String>,
    pub s3_secret_access_key: Option<String>,
    pub s3_path_style: bool,
    /// Optional key prefix for every S3 object (e.g. a tenant id).
    pub s3_prefix: Option<String>,
    pub s3_presign_ttl_seconds: u64,
    pub attachment_chunk_size: u64,
    pub attachment_bucket_sizes: Vec<u64>,
    pub attachment_tolerance_bytes: u64,

    pub backup_enabled: bool,
    pub backup_path: PathBuf,
    pub backup_interval_hours: u64,
    pub backup_retention_count: u64,
    pub backup_include_attachments: bool,

    pub push_enabled: bool,
    pub push_vapid_public_key: String,
    pub push_vapid_private_key: String,
    pub push_vapid_subject: Option<String>,
    pub push_gateway_url: Option<String>,
    pub push_delivery_enabled: bool,
    pub push_suppression_window_secs: u64,
    pub push_delivery_timeout_secs: u64,
    pub push_max_concurrent_deliveries: usize,

    pub push_apns_key: Option<String>,
    pub push_apns_key_id: Option<String>,
    pub push_apns_team_id: Option<String>,
    pub push_apns_bundle_id: Option<String>,
    pub push_apns_use_sandbox: bool,

    pub push_fcm_service_account_json: Option<String>,
}

/// Enforces the C2SP startup invariant: at least the smallest bucket (plus its
/// overhead) must fit the limit, otherwise no attachment could ever upload.
///
/// Buckets above the limit are allowed: the client filters them out per room
/// (`B + 56 + 16*ceil(B/chunk) <= effective_max`), and the server spec caps the
/// default limit at 100 MB while the bucket ladder reaches 128 MB.
pub fn validate_attachment_limit(
    max_file_size_bytes: u64,
    attachment_bucket_sizes: &[u64],
    attachment_chunk_size: u64,
) -> anyhow::Result<()> {
    let Some(&smallest_bucket) = attachment_bucket_sizes.iter().min() else {
        anyhow::bail!("Attachment bucket sizes must not be empty");
    };
    let overhead = 56 + 16 * smallest_bucket.div_ceil(attachment_chunk_size);
    if max_file_size_bytes < smallest_bucket + overhead {
        anyhow::bail!(
            "MAX_FILE_SIZE_BYTES ({}) must be at least the smallest bucket ({}) + C2SP overhead ({})",
            max_file_size_bytes,
            smallest_bucket,
            overhead
        );
    }
    Ok(())
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let app_env = env::var("APP_ENV").unwrap_or_else(|_| "production".to_string());

        let app_url = env::var("APP_URL").ok();
        if app_env == "production" {
            match &app_url {
                Some(url) => {
                    if !url.starts_with("https://") {
                        anyhow::bail!(
                            "FATAL: APP_URL must use https:// in production (got \"{}\")",
                            url
                        );
                    }
                }
                None => anyhow::bail!("APP_URL must be set in production mode"),
            }
        }

        let app_name = env::var("APP_NAME").unwrap_or_else(|_| "Encrypted Chat".to_string());
        let log_level = env::var("LOG_LEVEL").unwrap_or_else(|_| "info".to_string());
        let server_bind = env::var("SERVER_BIND").unwrap_or_else(|_| "0.0.0.0:8080".to_string());
        let db_path = env::var("DB_PATH").unwrap_or_else(|_| "/data/app.db".to_string());

        let db_busy_timeout_ms = env::var("DB_BUSY_TIMEOUT_MS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(5000);

        let opaque_oprf_key_path =
            env::var("OPAQUE_OPRF_KEY_PATH").unwrap_or_else(|_| "./data/oprf.key".to_string());

        let oprf_blind_enabled = env::var("OPRF_BLIND_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let username_oprf_enabled = env::var("USERNAME_OPRF_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let key_transparency_enabled = env::var("KEY_TRANSPARENCY_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let key_transparency_log_path =
            env::var("KEY_TRANSPARENCY_LOG_PATH").unwrap_or_else(|_| "/data/kt-log".to_string());

        let key_transparency_auditor_keys = env::var("KEY_TRANSPARENCY_AUDITOR_KEYS")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let altcha_enabled = env::var("ALTCHA_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let altcha_hmac_secret =
            env::var("ALTCHA_HMAC_SECRET").unwrap_or_else(|_| "auto".to_string());

        let altcha_algorithm =
            env::var("ALTCHA_ALGORITHM").unwrap_or_else(|_| "PBKDF2/SHA-256".to_string());

        let altcha_cost = env::var("ALTCHA_COST")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(5000);

        let owner_claim_token = env::var("OWNER_CLAIM_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let session_expiry_days = env::var("SESSION_EXPIRY_DAYS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let session_sliding = env::var("SESSION_SLIDING")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let max_file_size_bytes = env::var("MAX_FILE_SIZE_BYTES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(104_857_600);

        let server_max_devices_per_user = env::var("SERVER_MAX_DEVICES_PER_USER")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(20);

        let invite_default_uses = env::var("INVITE_DEFAULT_USES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(1);

        let invite_expiry_days = env::var("INVITE_EXPIRY_DAYS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);

        let sync_event_retention_days = match env::var("SYNC_EVENT_RETENTION_DAYS") {
            Ok(v) => match v.trim().parse() {
                Ok(val) if (30..=365).contains(&val) => val,
                Ok(val) => anyhow::bail!(
                    "SYNC_EVENT_RETENTION_DAYS must be between 30 and 365 (got {})",
                    val
                ),
                Err(_) => anyhow::bail!("Invalid SYNC_EVENT_RETENTION_DAYS value: {}", v),
            },
            Err(_) => 90,
        };

        let invite_code_length = env::var("INVITE_CODE_LENGTH")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(8);

        let invite_limited_max_uses = env::var("INVITE_LIMITED_MAX_USES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);

        let invite_limited_max_open = env::var("INVITE_LIMITED_MAX_OPEN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(50);

        let room_invite_default_uses = env::var("ROOM_INVITE_DEFAULT_USES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(1);

        let room_invite_code_length = env::var("ROOM_INVITE_CODE_LENGTH")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(8);

        let rate_invite_create_hourly = env::var("RATE_INVITE_CREATE_HOURLY")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(50);

        let rate_invite_create_daily = env::var("RATE_INVITE_CREATE_DAILY")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(200);

        let rate_invite_redeem_per_min = env::var("RATE_INVITE_REDEEM_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);

        let rate_kp_claim_per_min = env::var("RATE_KP_CLAIM_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let rate_kp_claim_hourly = env::var("RATE_KP_CLAIM_HOURLY")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(200);

        let rate_login_per_min = env::var("RATE_LOGIN_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);

        let rate_login_lockout_min = env::var("RATE_LOGIN_LOCKOUT_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(15);

        let export_rate_limit_hours = env::var("EXPORT_RATE_LIMIT_HOURS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(24);

        let rate_presign_per_min = env::var("RATE_PRESIGN_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let rate_bot_message_per_min = env::var("RATE_BOT_MESSAGE_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let rate_oprf_blind_per_min = env::var("RATE_OPRF_BLIND_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let rate_oprf_blind_per_hour = env::var("RATE_OPRF_BLIND_PER_HOUR")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(300);

        let rate_p2p_signal_per_min = env::var("RATE_P2P_SIGNAL_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(120);

        let rate_mls_self_repair_per_min = env::var("RATE_MLS_SELF_REPAIR_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(5);

        let rate_read_state_per_min = env::var("RATE_READ_STATE_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(120);

        let rate_preference_per_min = env::var("RATE_PREFERENCE_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(120);

        let rate_device_name_per_min = env::var("RATE_DEVICE_NAME_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let rate_admin_oprf_rotate_per_hour = env::var("RATE_ADMIN_OPRF_ROTATE_PER_HOUR")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(1);

        let rate_room_metadata_per_min = env::var("RATE_ROOM_METADATA_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let server_max_room_metadata_bytes = env::var("SERVER_MAX_ROOM_METADATA_BYTES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(65_536);

        if !(1024..=65536).contains(&server_max_room_metadata_bytes) {
            anyhow::bail!(
                "SERVER_MAX_ROOM_METADATA_BYTES must be between 1024 and 65536 (got {})",
                server_max_room_metadata_bytes
            );
        }

        let max_room_metadata_bytes = env::var("ROOM_METADATA_MAX_BYTES")
            .or_else(|_| env::var("MAX_ROOM_METADATA_BYTES"))
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(16_384);

        if !(1024..=65536).contains(&max_room_metadata_bytes) {
            anyhow::bail!(
                "ROOM_METADATA_MAX_BYTES must be between 1024 and 65536 (got {})",
                max_room_metadata_bytes
            );
        }

        let server_max_edit_window_seconds = env::var("SERVER_MAX_EDIT_WINDOW_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(86400);

        if !(60..=86400).contains(&server_max_edit_window_seconds) {
            anyhow::bail!(
                "SERVER_MAX_EDIT_WINDOW_SECONDS must be between 60 and 86400 (got {})",
                server_max_edit_window_seconds
            );
        }

        let edit_window_seconds = env::var("EDIT_WINDOW_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(900);

        if !(60..=server_max_edit_window_seconds).contains(&edit_window_seconds) {
            anyhow::bail!(
                "EDIT_WINDOW_SECONDS must be between 60 and {} (got {})",
                server_max_edit_window_seconds,
                edit_window_seconds
            );
        }

        let max_starred_items_per_user: u32 = env::var("SERVER_MAX_STARRED_ITEMS_PER_USER")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10000);

        if !(100..=100000).contains(&max_starred_items_per_user) {
            anyhow::bail!(
                "SERVER_MAX_STARRED_ITEMS_PER_USER must be between 100 and 100000 (got {})",
                max_starred_items_per_user
            );
        }

        let preferences_max_encrypted_bytes: usize =
            match env::var("PREFERENCES_MAX_ENCRYPTED_BYTES") {
                Ok(v) => match v.trim().parse() {
                    Ok(val) if (1024..=1_048_576).contains(&val) => val,
                    Ok(val) => anyhow::bail!(
                        "PREFERENCES_MAX_ENCRYPTED_BYTES must be between 1024 and 1048576 (got {})",
                        val
                    ),
                    Err(_) => anyhow::bail!("Invalid PREFERENCES_MAX_ENCRYPTED_BYTES value: {}", v),
                },
                Err(_) => 131_072,
            };

        let rate_edit_per_min = env::var("RATE_EDIT_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let rate_reaction_per_min = env::var("RATE_REACTION_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let rate_member_list_per_min = env::var("RATE_MEMBER_LIST_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let rate_recover_start_per_min = env::var("RATE_RECOVER_START_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(5);

        let rate_recover_start_per_hour = env::var("RATE_RECOVER_START_PER_HOUR")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(20);

        let rate_link_preview_per_min = env::var("RATE_LINK_PREVIEW_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);

        let rate_model_download_per_min = env::var("RATE_MODEL_DOWNLOAD_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let rate_turn_credentials_per_min = env::var("RATE_TURN_CREDENTIALS_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);

        let rate_session_create_hourly = env::var("RATE_SESSION_CREATE_HOURLY")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(20);

        let rate_session_create_daily = env::var("RATE_SESSION_CREATE_DAILY")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(100);

        let rate_session_join_per_min = env::var("RATE_SESSION_JOIN_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let rate_session_heartbeat_per_min = env::var("RATE_SESSION_HEARTBEAT_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);

        let rate_session_signal_per_min = env::var("RATE_SESSION_SIGNAL_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(120);

        let rate_call_signal_per_min = env::var("RATE_CALL_SIGNAL_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(120);

        let rate_bot_create_per_hour = env::var("RATE_BOT_CREATE_PER_HOUR")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(5);

        let rate_bot_grant_per_hour = env::var("RATE_BOT_GRANT_PER_HOUR")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(50);

        let rate_bot_token_issue_per_hour = env::var("RATE_BOT_TOKEN_ISSUE_PER_HOUR")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(20);

        let rate_bot_command_per_min = env::var("RATE_BOT_COMMAND_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let rate_bot_command_result_per_min = env::var("RATE_BOT_COMMAND_RESULT_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(120);

        let rate_bot_local_message_per_min = env::var("RATE_BOT_LOCAL_MESSAGE_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let rate_bot_key_rotate_per_hour = env::var("RATE_BOT_KEY_ROTATE_PER_HOUR")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(5);

        let rate_bot_observer_stream_per_min = env::var("RATE_BOT_OBSERVER_STREAM_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);

        let rate_operator_queue_list_per_min = env::var("RATE_OPERATOR_QUEUE_LIST_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let rate_operator_queue_respond_per_min = env::var("RATE_OPERATOR_QUEUE_RESPOND_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let rate_operator_queue_enqueue_per_min = env::var("RATE_OPERATOR_QUEUE_ENQUEUE_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let rate_websocket_auth_per_min = env::var("RATE_WEBSOCKET_AUTH_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(300);

        let bot_command_ttl_hours = env::var("BOT_COMMAND_TTL_HOURS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(24);

        let rate_limits = RateLimitConfig {
            invite_create_hourly: rate_invite_create_hourly,
            invite_create_daily: rate_invite_create_daily,
            invite_redeem_per_min: rate_invite_redeem_per_min,
            kp_claim_per_min: rate_kp_claim_per_min,
            kp_claim_hourly: rate_kp_claim_hourly,
            login_per_min: rate_login_per_min,
            login_lockout_min: rate_login_lockout_min,
            export_rate_limit_hours,
            presign_per_min: rate_presign_per_min,
            oprf_blind_per_min: rate_oprf_blind_per_min,
            oprf_blind_per_hour: rate_oprf_blind_per_hour,
            read_state_per_min: rate_read_state_per_min,
            preference_per_min: rate_preference_per_min,
            rate_device_name_per_min,
            rate_admin_oprf_rotate_per_hour,
            rate_room_metadata_per_min,
            rate_edit_per_min,
            rate_reaction_per_min,
            rate_member_list_per_min,
            rate_recover_start_per_min,
            rate_recover_start_per_hour,
            rate_link_preview_per_min,
            rate_model_download_per_min,
            rate_turn_credentials_per_min,
            rate_session_create_hourly,
            rate_session_create_daily,
            rate_session_join_per_min,
            rate_session_heartbeat_per_min,
            rate_session_signal_per_min,
            rate_call_signal_per_min,
            rate_bot_create_per_hour,
            rate_bot_grant_per_hour,
            rate_bot_token_issue_per_hour,
            rate_bot_command_per_min,
            rate_bot_message_per_min,
            rate_bot_command_result_per_min,
            rate_bot_local_message_per_min,
            rate_bot_key_rotate_per_hour,
            rate_bot_observer_stream_per_min,
            rate_operator_queue_list_per_min,
            rate_operator_queue_respond_per_min,
            rate_operator_queue_enqueue_per_min,
            rate_websocket_auth_per_min,
            rate_p2p_signal_per_min,
            rate_mls_self_repair_per_min,
        };

        let link_preview_proxy_enabled = env::var("LINK_PREVIEW_PROXY_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        let link_preview_proxy_timeout_seconds = env::var("LINK_PREVIEW_PROXY_TIMEOUT_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(5);

        let link_preview_proxy_max_bytes = env::var("LINK_PREVIEW_PROXY_MAX_BYTES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(1_048_576);

        let link_preview_proxy_key_path = env::var("LINK_PREVIEW_PROXY_KEY_PATH")
            .unwrap_or_else(|_| "./data/link-preview.key".to_string());

        let extension_proxy_enabled = env::var("EXTENSION_PROXY_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        let extension_proxy_max_requests_per_min = env::var("EXTENSION_PROXY_MAX_REQUESTS_PER_MIN")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let extension_proxy_max_requests_per_hour =
            env::var("EXTENSION_PROXY_MAX_REQUESTS_PER_HOUR")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(500);

        let extension_proxy_max_requests_per_min_total =
            env::var("EXTENSION_PROXY_MAX_REQUESTS_PER_MIN_TOTAL")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(120);

        let extension_proxy_max_requests_per_hour_total =
            env::var("EXTENSION_PROXY_MAX_REQUESTS_PER_HOUR_TOTAL")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(1000);

        let extension_proxy_max_bandwidth_per_hour_bytes =
            env::var("EXTENSION_PROXY_MAX_BANDWIDTH_PER_HOUR_BYTES")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(52_428_800);

        let extension_proxy_max_bandwidth_per_day_bytes =
            env::var("EXTENSION_PROXY_MAX_BANDWIDTH_PER_DAY_BYTES")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(524_288_000);

        let extension_proxy_max_bandwidth_per_hour_bytes_total =
            env::var("EXTENSION_PROXY_MAX_BANDWIDTH_PER_HOUR_BYTES_TOTAL")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(104_857_600);

        let extension_proxy_max_bandwidth_per_day_bytes_total =
            env::var("EXTENSION_PROXY_MAX_BANDWIDTH_PER_DAY_BYTES_TOTAL")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(1_073_741_824);

        let extension_proxy_timeout_connect_seconds =
            env::var("EXTENSION_PROXY_TIMEOUT_CONNECT_SECONDS")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(5);

        let extension_proxy_timeout_read_seconds = env::var("EXTENSION_PROXY_TIMEOUT_READ_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let extension_proxy_max_response_bytes = env::var("EXTENSION_PROXY_MAX_RESPONSE_BYTES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10_485_760);

        let extension_proxy_max_request_bytes = env::var("EXTENSION_PROXY_MAX_REQUEST_BYTES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(262_144);

        let extension_proxy_user_agent =
            env::var("EXTENSION_PROXY_USER_AGENT").unwrap_or_else(|_| "Atoll/2.0".to_string());

        let extension_proxy_deny_domains =
            env::var("EXTENSION_PROXY_DENY_DOMAINS").unwrap_or_default();

        let extension_proxy_deny_domains_path =
            env::var("EXTENSION_PROXY_DENY_DOMAINS_PATH").unwrap_or_default();

        if extension_proxy_timeout_connect_seconds == 0 {
            anyhow::bail!("EXTENSION_PROXY_TIMEOUT_CONNECT_SECONDS must be >= 1");
        }
        if extension_proxy_timeout_read_seconds < extension_proxy_timeout_connect_seconds {
            anyhow::bail!("EXTENSION_PROXY_TIMEOUT_READ_SECONDS must be >= EXTENSION_PROXY_TIMEOUT_CONNECT_SECONDS");
        }
        if extension_proxy_max_request_bytes == 0 {
            anyhow::bail!("EXTENSION_PROXY_MAX_REQUEST_BYTES must be >= 1");
        }
        if extension_proxy_max_response_bytes == 0 {
            anyhow::bail!("EXTENSION_PROXY_MAX_RESPONSE_BYTES must be >= 1");
        }

        let sessions_enabled = env::var("SESSIONS_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let server_max_sessions_per_room: u32 = env::var("SERVER_MAX_SESSIONS_PER_ROOM")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(25);

        if !(1..=25).contains(&server_max_sessions_per_room) {
            anyhow::bail!(
                "SERVER_MAX_SESSIONS_PER_ROOM must be between 1 and 25 (got {})",
                server_max_sessions_per_room
            );
        }

        let server_max_session_participants: u32 = env::var("SERVER_MAX_SESSION_PARTICIPANTS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(50);

        if !(2..=100).contains(&server_max_session_participants) {
            anyhow::bail!(
                "SERVER_MAX_SESSION_PARTICIPANTS must be between 2 and 100 (got {})",
                server_max_session_participants
            );
        }

        let session_heartbeat_interval_seconds: u64 =
            env::var("SESSION_HEARTBEAT_INTERVAL_SECONDS")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(15);

        if !(5..=60).contains(&session_heartbeat_interval_seconds) {
            anyhow::bail!(
                "SESSION_HEARTBEAT_INTERVAL_SECONDS must be between 5 and 60 (got {})",
                session_heartbeat_interval_seconds
            );
        }

        let session_heartbeat_timeout_seconds: u64 = env::var("SESSION_HEARTBEAT_TIMEOUT_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(45);

        if !(15..=180).contains(&session_heartbeat_timeout_seconds) {
            anyhow::bail!(
                "SESSION_HEARTBEAT_TIMEOUT_SECONDS must be between 15 and 180 (got {})",
                session_heartbeat_timeout_seconds
            );
        }

        if session_heartbeat_timeout_seconds < 2 * session_heartbeat_interval_seconds {
            anyhow::bail!(
                "SESSION_HEARTBEAT_TIMEOUT_SECONDS ({}) must be >= 2 * SESSION_HEARTBEAT_INTERVAL_SECONDS ({})",
                session_heartbeat_timeout_seconds,
                session_heartbeat_interval_seconds
            );
        }

        let session_occupancy_debounce_ms: u64 = env::var("SESSION_OCCUPANCY_DEBOUNCE_MS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(1000);

        if session_occupancy_debounce_ms > 5000 {
            anyhow::bail!(
                "SESSION_OCCUPANCY_DEBOUNCE_MS must be between 0 and 5000 (got {})",
                session_occupancy_debounce_ms
            );
        }

        let session_types_config_path = env::var("SESSION_TYPES_CONFIG_PATH")
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|_| "/data/session-types.toml".to_string());

        if sessions_enabled && session_types_config_path.is_empty() {
            anyhow::bail!("SESSION_TYPES_CONFIG_PATH must not be empty when SESSIONS_ENABLED=true");
        }

        let calling_enabled = env::var("CALLING_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        let turn_url = env::var("TURN_URL")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let turn_shared_secret = env::var("TURN_SHARED_SECRET")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();

        if !turn_url.is_empty() && turn_shared_secret.is_empty() {
            anyhow::bail!("TURN_URL is set but TURN_SHARED_SECRET is empty");
        }

        let turn_ttl_seconds: u64 = match env::var("TURN_TTL_SECONDS") {
            Ok(v) => match v.trim().parse() {
                Ok(val) if (60..=86400).contains(&val) => val,
                Ok(val) => {
                    anyhow::bail!("TURN_TTL_SECONDS must be between 60 and 86400, got {}", val)
                }
                Err(_) => anyhow::bail!("Invalid TURN_TTL_SECONDS value: {}", v),
            },
            Err(_) => 600,
        };

        let call_max_participants: u32 = match env::var("CALL_MAX_PARTICIPANTS") {
            Ok(v) => match v.trim().parse() {
                Ok(val) if (2..=100).contains(&val) => val,
                Ok(val) => anyhow::bail!(
                    "CALL_MAX_PARTICIPANTS must be between 2 and 100, got {}",
                    val
                ),
                Err(_) => anyhow::bail!("Invalid CALL_MAX_PARTICIPANTS value: {}", v),
            },
            Err(_) => 8,
        };

        let call_backend = env::var("CALL_BACKEND")
            .map(|s| s.trim().to_lowercase())
            .unwrap_or_else(|_| "mesh".to_string());
        if call_backend != "mesh" && call_backend != "livekit" {
            anyhow::bail!("CALL_BACKEND must be mesh or livekit, got {}", call_backend);
        }
        let livekit_url = env::var("LIVEKIT_URL")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let livekit_api_key = env::var("LIVEKIT_API_KEY")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let livekit_api_secret = env::var("LIVEKIT_API_SECRET")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let livekit_token_endpoint = env::var("LIVEKIT_TOKEN_ENDPOINT")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let livekit_instance_token = env::var("LIVEKIT_INSTANCE_TOKEN")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let tenant_id = env::var("TENANT_ID")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                env::var("PUSHER_APP_ID")
                    .ok()
                    .and_then(|id| id.trim().strip_prefix("atoll-").map(str::to_string))
                    .filter(|id| !id.is_empty())
            })
            .unwrap_or_default();
        let call_room_namespace = env::var("CALL_ROOM_NAMESPACE")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        if call_room_namespace.len() > 32
            || !call_room_namespace
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        {
            anyhow::bail!("CALL_ROOM_NAMESPACE must match [a-z0-9-]{{0,32}}");
        }
        if calling_enabled && call_backend == "livekit" {
            let local = !livekit_url.is_empty()
                && !livekit_api_key.is_empty()
                && !livekit_api_secret.is_empty();
            let broker = !livekit_token_endpoint.is_empty() && !livekit_instance_token.is_empty();
            if local == broker {
                anyhow::bail!(
                    "CALL_BACKEND=livekit requires exactly one of \
                     (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET) or \
                     (LIVEKIT_TOKEN_ENDPOINT, LIVEKIT_INSTANCE_TOKEN)"
                );
            }
            if broker && tenant_id.is_empty() {
                anyhow::bail!(
                    "LIVEKIT_TOKEN_ENDPOINT requires TENANT_ID (or PUSHER_APP_ID=atoll-<tenant>)"
                );
            }
        }

        let model_hosting_enabled = env::var("MODEL_HOSTING_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let model_hosting_mode = env::var("MODEL_HOSTING_MODE")
            .unwrap_or_else(|_| "local".to_string())
            .trim()
            .to_lowercase();

        let model_external_base_url = env::var("MODEL_EXTERNAL_BASE_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let model_storage_path = PathBuf::from(
            env::var("MODEL_STORAGE_PATH").unwrap_or_else(|_| "/data/models".to_string()),
        );

        let stt_models_path = PathBuf::from(
            env::var("STT_MODELS_PATH").unwrap_or_else(|_| "/data/models/stt".to_string()),
        );

        let tts_models_path = PathBuf::from(
            env::var("TTS_MODELS_PATH").unwrap_or_else(|_| "/data/models/tts".to_string()),
        );

        let native_stt_models_path = match env::var("NATIVE_STT_MODELS_PATH") {
            Ok(path) if !path.trim().is_empty() => PathBuf::from(path.trim()),
            _ => stt_models_path
                .parent()
                .unwrap_or_else(|| Path::new("/data/models"))
                .join("native")
                .join("stt"),
        };

        let stt_default_model = env::var("STT_DEFAULT_MODEL")
            .unwrap_or_else(|_| "whisper-small".to_string())
            .trim()
            .to_string();

        let tts_default_model = env::var("TTS_DEFAULT_MODEL")
            .unwrap_or_else(|_| "kokoro-82m".to_string())
            .trim()
            .to_string();

        let backup_include_models = env::var("BACKUP_INCLUDE_MODELS")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        let sticker_catalog_enabled = env::var("STICKER_CATALOG_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        let sticker_asset_dir = PathBuf::from(
            env::var("STICKER_ASSET_DIR").unwrap_or_else(|_| "./data/stickers".to_string()),
        );

        let sticker_default_preset = env::var("STICKER_DEFAULT_PRESET")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "atoll".to_string());

        let sticker_max_page_size = env::var("STICKER_MAX_PAGE_SIZE")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(100);

        if sticker_max_page_size == 0 {
            anyhow::bail!("STICKER_MAX_PAGE_SIZE must be greater than 0");
        }

        let sticker_verify_checksums = env::var("STICKER_VERIFY_CHECKSUMS")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let sticker_on_demand_enabled = env::var("STICKER_ON_DEMAND_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        if model_hosting_enabled {
            if model_hosting_mode != "local"
                && model_hosting_mode != "external"
                && model_hosting_mode != "proxy"
            {
                anyhow::bail!(
                    "Invalid MODEL_HOSTING_MODE \"{}\"; must be 'local', 'external', or 'proxy'",
                    model_hosting_mode
                );
            }

            if stt_default_model.is_empty() {
                anyhow::bail!("STT_DEFAULT_MODEL must not be empty");
            }
            if tts_default_model.is_empty() {
                anyhow::bail!("TTS_DEFAULT_MODEL must not be empty");
            }

            if model_hosting_mode == "external" || model_hosting_mode == "proxy" {
                let ext_url = match &model_external_base_url {
                    Some(url) => url,
                    None => anyhow::bail!(
                        "MODEL_EXTERNAL_BASE_URL must be set when MODEL_HOSTING_MODE is '{}'",
                        model_hosting_mode
                    ),
                };

                if app_env == "production" && !ext_url.starts_with("https://") {
                    anyhow::bail!(
                        "MODEL_EXTERNAL_BASE_URL must begin with https:// in production when MODEL_HOSTING_MODE is '{}'",
                        model_hosting_mode
                    );
                }
            }

            if model_hosting_mode == "local" {
                if !stt_models_path.exists() || !stt_models_path.is_dir() {
                    anyhow::bail!(
                        "STT_MODELS_PATH directory does not exist or is not a directory: {:?}",
                        stt_models_path
                    );
                }

                if !tts_models_path.exists() || !tts_models_path.is_dir() {
                    anyhow::bail!(
                        "TTS_MODELS_PATH directory does not exist or is not a directory: {:?}",
                        tts_models_path
                    );
                }
            } else if model_hosting_mode == "proxy" {
                if let Err(e) = std::fs::create_dir_all(&model_storage_path) {
                    anyhow::bail!(
                        "Failed to create MODEL_STORAGE_PATH directory {:?}: {}",
                        model_storage_path,
                        e
                    );
                }
                if let Err(e) = std::fs::create_dir_all(&stt_models_path) {
                    anyhow::bail!(
                        "Failed to create STT_MODELS_PATH directory {:?}: {}",
                        stt_models_path,
                        e
                    );
                }
                if let Err(e) = std::fs::create_dir_all(&tts_models_path) {
                    anyhow::bail!(
                        "Failed to create TTS_MODELS_PATH directory {:?}: {}",
                        tts_models_path,
                        e
                    );
                }
            }
        }

        let cleanup_enabled = env::var("CLEANUP_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let cleanup_interval_minutes = env::var("CLEANUP_INTERVAL_MINUTES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);

        let cleanup_startup_delay_secs = env::var("CLEANUP_STARTUP_DELAY_SECS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let pending_mls_remove_timeout_days = env::var("PENDING_MLS_REMOVE_TIMEOUT_DAYS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let audit_retention_days = env::var("AUDIT_RETENTION_DAYS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(90);

        let data_retention_days = env::var("DATA_RETENTION_DAYS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);

        let trust_proxy = env::var("TRUST_PROXY")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        let hsts_max_age = env::var("HSTS_MAX_AGE")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(31_536_000);

        let hsts_include_subdomains = env::var("HSTS_INCLUDE_SUBDOMAINS")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let client_static_dir = env::var("CLIENT_STATIC_DIR")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let websocket_url = match env::var("WEBSOCKET_URL") {
            Ok(val) if !val.trim().is_empty() => val.trim().to_string(),
            _ => {
                if app_env == "production" {
                    anyhow::bail!("WEBSOCKET_URL must be set in production mode");
                } else {
                    "http://localhost:6001".to_string()
                }
            }
        };

        let pusher_app_id = env::var("PUSHER_APP_ID")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "chat".to_string());

        let pusher_app_key = env::var("PUSHER_APP_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "auto".to_string());

        let pusher_app_secret = env::var("PUSHER_APP_SECRET")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "auto".to_string());

        let websocket_auth_path = env::var("WEBSOCKET_AUTH_PATH")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/ws/auth".to_string());

        let websocket_enable_client_events = env::var("WEBSOCKET_ENABLE_CLIENT_EVENTS")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let websocket_public_url = env::var("WEBSOCKET_PUBLIC_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let storage_backend = env::var("STORAGE_BACKEND")
            .unwrap_or_else(|_| "fs".to_string())
            .trim()
            .to_lowercase();

        if storage_backend != "fs" && storage_backend != "s3" {
            anyhow::bail!(
                "STORAGE_BACKEND must be 'fs' or 's3' (got \"{}\")",
                storage_backend
            );
        }

        let storage_fs_path = PathBuf::from(
            env::var("STORAGE_FS_PATH").unwrap_or_else(|_| "./data/attachments".to_string()),
        );

        let s3_endpoint = env::var("S3_ENDPOINT")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let s3_region = env::var("S3_REGION")
            .unwrap_or_else(|_| "us-east-1".to_string())
            .trim()
            .to_string();

        let s3_bucket = env::var("S3_BUCKET")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let s3_access_key_id = env::var("S3_ACCESS_KEY_ID")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let s3_secret_access_key = env::var("S3_SECRET_ACCESS_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let s3_path_style = env::var("S3_PATH_STYLE")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        let s3_prefix = env::var("S3_PREFIX")
            .ok()
            .map(|s| s.trim().trim_matches('/').to_string())
            .filter(|s| !s.is_empty());

        let s3_presign_ttl_seconds = env::var("S3_PRESIGN_TTL_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(600);

        if storage_backend == "s3"
            && (s3_bucket.is_none() || s3_access_key_id.is_none() || s3_secret_access_key.is_none())
        {
            anyhow::bail!(
                "When STORAGE_BACKEND is 's3', S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY must all be set"
            );
        }

        let attachment_chunk_size = env::var("ATTACHMENT_CHUNK_SIZE")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(16384);

        if attachment_chunk_size == 0 || attachment_chunk_size % 4096 != 0 {
            anyhow::bail!(
                "ATTACHMENT_CHUNK_SIZE must be greater than 0 and a multiple of 4096 (got {})",
                attachment_chunk_size
            );
        }

        let bucket_sizes_raw = env::var("ATTACHMENT_BUCKET_SIZES").unwrap_or_else(|_| {
            "65536,524288,4194304,16777216,33554432,67108864,134217728".to_string()
        });

        let mut attachment_bucket_sizes = Vec::new();
        for item in bucket_sizes_raw.split(',') {
            let item_trimmed = item.trim();
            if item_trimmed.is_empty() {
                continue;
            }
            let val: u64 = item_trimmed.parse().map_err(|_| {
                anyhow::anyhow!(
                    "Invalid number in ATTACHMENT_BUCKET_SIZES: \"{}\"",
                    item_trimmed
                )
            })?;
            if val == 0 || val % 4096 != 0 {
                anyhow::bail!(
                    "Each size in ATTACHMENT_BUCKET_SIZES must be greater than 0 and a multiple of 4096 (got {})",
                    val
                );
            }
            attachment_bucket_sizes.push(val);
        }

        if attachment_bucket_sizes.is_empty() {
            anyhow::bail!("ATTACHMENT_BUCKET_SIZES must not be empty");
        }

        for windows in attachment_bucket_sizes.windows(2) {
            if windows[0] >= windows[1] {
                anyhow::bail!(
                    "ATTACHMENT_BUCKET_SIZES must be strictly increasing (got {} >= {})",
                    windows[0],
                    windows[1]
                );
            }
        }

        let attachment_tolerance_bytes = env::var("ATTACHMENT_TOLERANCE_BYTES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(256);

        // Startup invariant: the effective file-size limit must accommodate the top bucket plus C2SP overhead.
        validate_attachment_limit(
            max_file_size_bytes,
            &attachment_bucket_sizes,
            attachment_chunk_size,
        )?;

        let backup_enabled = env::var("BACKUP_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let backup_path =
            PathBuf::from(env::var("BACKUP_PATH").unwrap_or_else(|_| "./data/backups".to_string()));

        let backup_interval_hours = env::var("BACKUP_INTERVAL_HOURS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(24);

        let backup_retention_count = env::var("BACKUP_RETENTION_COUNT")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let backup_include_attachments = env::var("BACKUP_INCLUDE_ATTACHMENTS")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        if backup_enabled && storage_backend == "s3" && backup_include_attachments {
            anyhow::bail!(
                "FATAL: BACKUP_INCLUDE_ATTACHMENTS=true is not supported with STORAGE_BACKEND=s3.\nS3 attachment blobs are not backed up by the server. Use S3 versioning\nand lifecycle policies, or set BACKUP_INCLUDE_ATTACHMENTS=false."
            );
        }

        let push_enabled = env::var("PUSH_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let push_vapid_public_key = env::var("PUSH_VAPID_PUBLIC_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "auto".to_string());

        let push_vapid_private_key = env::var("PUSH_VAPID_PRIVATE_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "auto".to_string());

        let push_vapid_subject = env::var("PUSH_VAPID_SUBJECT")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let push_gateway_url = env::var("PUSH_GATEWAY_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let push_delivery_enabled = env::var("PUSH_DELIVERY_ENABLED")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(true);

        let push_suppression_window_secs = env::var("PUSH_SUPPRESSION_WINDOW_SECS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30);

        let push_delivery_timeout_secs = env::var("PUSH_DELIVERY_TIMEOUT_SECS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(10);

        let push_max_concurrent_deliveries = env::var("PUSH_MAX_CONCURRENT_DELIVERIES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(32);

        if push_delivery_enabled && !push_enabled {
            anyhow::bail!("FATAL: PUSH_DELIVERY_ENABLED=true requires PUSH_ENABLED=true.");
        }

        let push_apns_key = env::var("PUSH_APNS_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let push_apns_key_id = env::var("PUSH_APNS_KEY_ID")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let push_apns_team_id = env::var("PUSH_APNS_TEAM_ID")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let push_apns_bundle_id = env::var("PUSH_APNS_BUNDLE_ID")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let push_apns_use_sandbox = env::var("PUSH_APNS_USE_SANDBOX")
            .map(|v| v.trim().eq_ignore_ascii_case("true") || v.trim() == "1")
            .unwrap_or(false);

        let push_fcm_service_account_json = env::var("PUSH_FCM_SERVICE_ACCOUNT_JSON")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if push_enabled {
            let pub_auto = push_vapid_public_key == "auto";
            let priv_auto = push_vapid_private_key == "auto";

            if pub_auto != priv_auto {
                anyhow::bail!(
                    "FATAL: PUSH_VAPID_PUBLIC_KEY and PUSH_VAPID_PRIVATE_KEY must both be \"auto\" or both be explicit values."
                );
            }

            if !pub_auto && !priv_auto {
                use base64::engine::general_purpose::URL_SAFE_NO_PAD;
                use base64::Engine;

                let pub_bytes = URL_SAFE_NO_PAD
                    .decode(&push_vapid_public_key)
                    .map_err(|e| anyhow::anyhow!("Invalid PUSH_VAPID_PUBLIC_KEY base64url: {e}"))?;
                if pub_bytes.len() != 65 || pub_bytes[0] != 0x04 {
                    anyhow::bail!(
                        "Invalid PUSH_VAPID_PUBLIC_KEY: must decode to 65 bytes starting with 0x04"
                    );
                }

                let priv_bytes = URL_SAFE_NO_PAD
                    .decode(&push_vapid_private_key)
                    .map_err(|e| {
                        anyhow::anyhow!("Invalid PUSH_VAPID_PRIVATE_KEY base64url: {e}")
                    })?;
                if priv_bytes.len() != 32 {
                    anyhow::bail!("Invalid PUSH_VAPID_PRIVATE_KEY: must decode to 32 bytes");
                }
            }
        }

        Ok(Self {
            app_env,
            app_url,
            app_name,
            log_level,
            server_bind,
            db_path,
            db_busy_timeout_ms,
            opaque_oprf_key_path,
            oprf_blind_enabled,
            username_oprf_enabled,
            key_transparency_enabled,
            key_transparency_log_path,
            key_transparency_auditor_keys,
            link_preview_proxy_enabled,
            link_preview_proxy_timeout_seconds,
            link_preview_proxy_max_bytes,
            link_preview_proxy_key_path,
            extension_proxy_enabled,
            extension_proxy_max_requests_per_min,
            extension_proxy_max_requests_per_hour,
            extension_proxy_max_requests_per_min_total,
            extension_proxy_max_requests_per_hour_total,
            extension_proxy_max_bandwidth_per_hour_bytes,
            extension_proxy_max_bandwidth_per_day_bytes,
            extension_proxy_max_bandwidth_per_hour_bytes_total,
            extension_proxy_max_bandwidth_per_day_bytes_total,
            extension_proxy_timeout_connect_seconds,
            extension_proxy_timeout_read_seconds,
            extension_proxy_max_response_bytes,
            extension_proxy_max_request_bytes,
            extension_proxy_user_agent,
            extension_proxy_deny_domains,
            extension_proxy_deny_domains_path,
            sessions_enabled,
            server_max_sessions_per_room,
            server_max_session_participants,
            session_heartbeat_interval_seconds,
            session_heartbeat_timeout_seconds,
            session_occupancy_debounce_ms,
            session_types_config_path,
            calling_enabled,
            turn_url,
            turn_shared_secret,
            turn_ttl_seconds,
            call_max_participants,
            call_backend,
            livekit_url,
            livekit_api_key,
            livekit_api_secret,
            livekit_token_endpoint,
            livekit_instance_token,
            tenant_id,
            call_room_namespace,
            model_hosting_enabled,
            model_hosting_mode,
            model_external_base_url,
            model_storage_path,
            stt_models_path,
            tts_models_path,
            native_stt_models_path,
            stt_default_model,
            tts_default_model,
            backup_include_models,
            sticker_catalog_enabled,
            sticker_asset_dir,
            sticker_default_preset,
            sticker_max_page_size,
            sticker_verify_checksums,
            sticker_on_demand_enabled,
            altcha_enabled,
            altcha_hmac_secret,
            altcha_algorithm,
            altcha_cost,
            owner_claim_token,
            session_expiry_days,
            session_sliding,
            max_file_size_bytes,
            server_max_devices_per_user,
            invite_default_uses,
            invite_expiry_days,
            invite_code_length,
            invite_limited_max_uses,
            invite_limited_max_open,
            room_invite_default_uses,
            room_invite_code_length,
            server_max_room_metadata_bytes,
            max_room_metadata_bytes,
            server_max_edit_window_seconds,
            edit_window_seconds,
            bot_command_ttl_hours,
            max_starred_items_per_user,
            preferences_max_encrypted_bytes,
            rate_limits,
            cleanup_enabled,
            cleanup_interval_minutes,
            cleanup_startup_delay_secs,
            pending_mls_remove_timeout_days,
            audit_retention_days,
            data_retention_days,
            sync_event_retention_days,
            export_rate_limit_hours,
            trust_proxy,
            hsts_max_age,
            hsts_include_subdomains,
            client_static_dir,
            websocket_url,
            pusher_app_id,
            pusher_app_key,
            pusher_app_secret,
            websocket_auth_path,
            websocket_enable_client_events,
            websocket_public_url,
            storage_backend,
            storage_fs_path,
            s3_endpoint,
            s3_region,
            s3_bucket,
            s3_access_key_id,
            s3_secret_access_key,
            s3_path_style,
            s3_prefix,
            s3_presign_ttl_seconds,
            attachment_chunk_size,
            attachment_bucket_sizes,
            attachment_tolerance_bytes,
            backup_enabled,
            backup_path,
            backup_interval_hours,
            backup_retention_count,
            backup_include_attachments,
            push_enabled,
            push_vapid_public_key,
            push_vapid_private_key,
            push_vapid_subject,
            push_gateway_url,
            push_delivery_enabled,
            push_suppression_window_secs,
            push_delivery_timeout_secs,
            push_max_concurrent_deliveries,
            push_apns_key,
            push_apns_key_id,
            push_apns_team_id,
            push_apns_bundle_id,
            push_apns_use_sandbox,
            push_fcm_service_account_json,
        })
    }

    pub fn test_default() -> Self {
        Self {
            app_env: "development".to_string(),
            app_url: Some("http://localhost:8080".to_string()),
            app_name: "Test".to_string(),
            log_level: "error".to_string(),
            server_bind: "127.0.0.1:0".to_string(),
            db_path: ":memory:".to_string(),
            db_busy_timeout_ms: 5000,
            opaque_oprf_key_path: "/tmp/test-oprf.key".to_string(),
            oprf_blind_enabled: true,
            username_oprf_enabled: true,
            key_transparency_enabled: true,
            key_transparency_log_path: "/tmp/test-kt-log".to_string(),
            key_transparency_auditor_keys: None,
            altcha_enabled: false,
            altcha_hmac_secret: "auto".to_string(),
            altcha_algorithm: "PBKDF2/SHA-256".to_string(),
            altcha_cost: 100,
            owner_claim_token: None,
            session_expiry_days: 30,
            session_sliding: true,
            max_file_size_bytes: 104_857_600,
            server_max_devices_per_user: 20,
            invite_default_uses: 1,
            invite_expiry_days: 0,
            invite_code_length: 8,
            invite_limited_max_uses: 10,
            invite_limited_max_open: 50,
            room_invite_default_uses: 1,
            room_invite_code_length: 8,
            server_max_room_metadata_bytes: 65536,
            max_room_metadata_bytes: 16384,
            rate_limits: RateLimitConfig {
                invite_create_hourly: 50,
                invite_create_daily: 200,
                invite_redeem_per_min: 10,
                kp_claim_per_min: 30,
                kp_claim_hourly: 200,
                login_per_min: 10,
                login_lockout_min: 15,
                export_rate_limit_hours: 24,
                presign_per_min: 60,
                oprf_blind_per_min: 30,
                oprf_blind_per_hour: 300,
                read_state_per_min: 120,
                preference_per_min: 120,
                rate_device_name_per_min: 30,
                rate_admin_oprf_rotate_per_hour: 1,
                rate_room_metadata_per_min: 30,
                rate_edit_per_min: 30,
                rate_reaction_per_min: 60,
                rate_member_list_per_min: 60,
                rate_recover_start_per_min: 5,
                rate_recover_start_per_hour: 20,
                rate_link_preview_per_min: 10,
                rate_model_download_per_min: 30,
                rate_turn_credentials_per_min: 10,
                rate_session_create_hourly: 20,
                rate_session_create_daily: 100,
                rate_session_join_per_min: 30,
                rate_session_heartbeat_per_min: 10,
                rate_session_signal_per_min: 120,
                rate_call_signal_per_min: 120,
                rate_bot_create_per_hour: 5,
                rate_bot_grant_per_hour: 50,
                rate_bot_token_issue_per_hour: 20,
                rate_bot_command_per_min: 60,
                rate_bot_message_per_min: 60,
                rate_bot_command_result_per_min: 120,
                rate_bot_local_message_per_min: 60,
                rate_bot_key_rotate_per_hour: 5,
                rate_bot_observer_stream_per_min: 10,
                rate_operator_queue_list_per_min: 60,
                rate_operator_queue_respond_per_min: 30,
                rate_operator_queue_enqueue_per_min: 60,
                rate_websocket_auth_per_min: 300,
                rate_p2p_signal_per_min: 120,
                rate_mls_self_repair_per_min: 5,
            },
            bot_command_ttl_hours: 24,
            link_preview_proxy_enabled: false,
            link_preview_proxy_timeout_seconds: 5,
            link_preview_proxy_max_bytes: 1_048_576,
            link_preview_proxy_key_path: "./data/link-preview.key".to_string(),
            extension_proxy_enabled: false,
            extension_proxy_max_requests_per_min: 60,
            extension_proxy_max_requests_per_hour: 500,
            extension_proxy_max_requests_per_min_total: 120,
            extension_proxy_max_requests_per_hour_total: 1000,
            extension_proxy_max_bandwidth_per_hour_bytes: 52_428_800,
            extension_proxy_max_bandwidth_per_day_bytes: 524_288_000,
            extension_proxy_max_bandwidth_per_hour_bytes_total: 104_857_600,
            extension_proxy_max_bandwidth_per_day_bytes_total: 1_073_741_824,
            extension_proxy_timeout_connect_seconds: 5,
            extension_proxy_timeout_read_seconds: 30,
            extension_proxy_max_response_bytes: 10_485_760,
            extension_proxy_max_request_bytes: 262_144,
            extension_proxy_user_agent: "Atoll/2.0".to_string(),
            extension_proxy_deny_domains: String::new(),
            extension_proxy_deny_domains_path: String::new(),
            sessions_enabled: true,
            server_max_sessions_per_room: 25,
            server_max_session_participants: 50,
            session_heartbeat_interval_seconds: 15,
            session_heartbeat_timeout_seconds: 45,
            session_occupancy_debounce_ms: 1000,
            session_types_config_path: "/data/session-types.toml".to_string(),
            calling_enabled: false,
            turn_url: String::new(),
            turn_shared_secret: String::new(),
            turn_ttl_seconds: 600,
            call_max_participants: 8,
            call_backend: "mesh".to_string(),
            livekit_url: String::new(),
            livekit_api_key: String::new(),
            livekit_api_secret: String::new(),
            livekit_token_endpoint: String::new(),
            livekit_instance_token: String::new(),
            tenant_id: String::new(),
            call_room_namespace: String::new(),
            model_hosting_enabled: false,
            model_hosting_mode: "local".to_string(),
            model_external_base_url: None,
            model_storage_path: PathBuf::from("/tmp/models"),
            stt_models_path: PathBuf::from("/tmp/models/stt"),
            tts_models_path: PathBuf::from("/tmp/models/tts"),
            native_stt_models_path: PathBuf::from("/tmp/models/native/stt"),
            stt_default_model: "whisper-small".to_string(),
            tts_default_model: "kokoro-82m".to_string(),
            backup_include_models: false,
            sticker_catalog_enabled: false,
            sticker_asset_dir: PathBuf::from("/tmp/test-stickers"),
            sticker_default_preset: "atoll".to_string(),
            sticker_max_page_size: 100,
            sticker_verify_checksums: true,
            sticker_on_demand_enabled: false,
            server_max_edit_window_seconds: 86400,
            edit_window_seconds: 900,
            max_starred_items_per_user: 10000,
            preferences_max_encrypted_bytes: 131_072,
            cleanup_enabled: false,
            cleanup_interval_minutes: 60,
            cleanup_startup_delay_secs: 0,
            pending_mls_remove_timeout_days: 30,
            audit_retention_days: 90,
            data_retention_days: 0,
            sync_event_retention_days: 90,
            export_rate_limit_hours: 24,
            trust_proxy: false,
            hsts_max_age: 0,
            hsts_include_subdomains: false,
            client_static_dir: None,
            websocket_url: "http://localhost:6001".to_string(),
            pusher_app_id: "chat".to_string(),
            pusher_app_key: "test-key".to_string(),
            pusher_app_secret: "test-secret".to_string(),
            websocket_auth_path: "/ws/auth".to_string(),
            websocket_enable_client_events: true,
            websocket_public_url: None,
            storage_backend: "fs".to_string(),
            storage_fs_path: PathBuf::from("/tmp/test-attachments"),
            s3_endpoint: None,
            s3_region: "us-east-1".to_string(),
            s3_bucket: None,
            s3_access_key_id: None,
            s3_secret_access_key: None,
            s3_path_style: false,
            s3_prefix: None,
            s3_presign_ttl_seconds: 600,
            attachment_chunk_size: 16384,
            attachment_bucket_sizes: vec![
                65536, 524288, 4194304, 16777216, 33554432, 67108864, 134217728,
            ],
            attachment_tolerance_bytes: 256,
            backup_enabled: true,
            backup_path: PathBuf::from("/tmp/test-backups"),
            backup_interval_hours: 24,
            backup_retention_count: 30,
            backup_include_attachments: false,
            push_enabled: true,
            push_vapid_public_key: "auto".to_string(),
            push_vapid_private_key: "auto".to_string(),
            push_vapid_subject: None,
            push_gateway_url: None,
            push_delivery_enabled: true,
            push_suppression_window_secs: 30,
            push_delivery_timeout_secs: 10,
            push_max_concurrent_deliveries: 32,
            push_apns_key: None,
            push_apns_key_id: None,
            push_apns_team_id: None,
            push_apns_bundle_id: None,
            push_apns_use_sandbox: false,
            push_fcm_service_account_json: None,
        }
    }
}

#[cfg(test)]
mod attachment_limit_tests {
    use super::validate_attachment_limit;

    const BUCKETS: [u64; 7] = [
        65536, 524288, 4194304, 16777216, 33554432, 67108864, 134217728,
    ];
    const CHUNK: u64 = 16384;

    #[test]
    fn the_documented_default_limit_satisfies_the_invariant() {
        // The server spec's 100 MB default and the 150 MB deployment value
        // both work: buckets above the limit are filtered by the client.
        assert!(validate_attachment_limit(104_857_600, &BUCKETS, CHUNK).is_ok());
        assert!(validate_attachment_limit(157_286_400, &BUCKETS, CHUNK).is_ok());
    }

    #[test]
    fn the_invariant_tracks_the_smallest_bucket_and_chunk_size() {
        let smallest = 65536;
        let exact = smallest + 56 + 16 * (smallest / CHUNK);
        assert!(validate_attachment_limit(exact, &BUCKETS, CHUNK).is_ok());
        assert!(validate_attachment_limit(exact - 1, &BUCKETS, CHUNK).is_err());

        // a larger chunk size needs less overhead
        assert!(validate_attachment_limit(65_624, &BUCKETS, 32768).is_ok());
        assert!(validate_attachment_limit(65_623, &BUCKETS, 32768).is_err());

        assert!(validate_attachment_limit(0, &[], CHUNK).is_err());
    }
}
