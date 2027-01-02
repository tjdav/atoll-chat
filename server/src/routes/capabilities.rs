use axum::{extract::State, response::IntoResponse, Json};
use serde::Serialize;
use std::env;
use utoipa::ToSchema;

use crate::models::TtsCapabilityModelView;
use crate::sessions::SessionTypeCapView;
use crate::AppState;

pub const WEBSOCKET_PROTOCOL: &str = "pusher-v7";

fn construct_base_url(app_url: Option<&str>, path_suffix: &str) -> String {
    let base = app_url
        .unwrap_or("http://localhost:8080")
        .trim_end_matches('/');
    format!("{}{}", base, path_suffix)
}

#[derive(Serialize, ToSchema)]
pub struct AltchaCapView {
    pub enabled: bool,
    pub algorithm: String,
    pub cost: u32,
}

#[derive(Serialize, ToSchema)]
pub struct RegistrationCapability {
    /// True when registration requires a server invite (i.e. the bootstrap
    /// owner already exists or the instance is otherwise closed).
    pub invite_required: bool,
}

#[derive(Serialize, ToSchema)]
pub struct PushProvidersCapability {
    pub web: bool,
    pub desktop: bool,
    pub ios: bool,
    /// Deprecated: FCM support has been removed from Android clients.
    pub android: bool,
    pub unifiedpush: bool,
    pub unifiedpush_server_url: Option<String>,
}

impl Default for PushProvidersCapability {
    fn default() -> Self {
        Self {
            web: false,
            desktop: false,
            ios: false,
            android: false,
            unifiedpush: false,
            unifiedpush_server_url: None,
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct WebSocketCapability {
    pub url: String,
    pub protocol: String,
    pub app_key: String,
    pub auth_endpoint: String,
}

#[derive(Serialize, ToSchema)]
pub struct BotLimitsCapability {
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
}

#[derive(Serialize, ToSchema)]
pub struct CapabilitiesResponse {
    pub version: String,
    pub calling: bool,
    pub call_max_participants: u32,
    /// Call media backend: "mesh" or "livekit".
    pub call_backend: String,
    /// "e2ee-mesh" (peer-to-peer) or "sfu" (media terminates at LiveKit).
    pub call_transport_privacy: String,
    pub sessions_enabled: bool,
    pub max_sessions_per_room: u32,
    pub max_session_participants: u32,
    pub session_types: Vec<SessionTypeCapView>,
    pub model_hosting_enabled: bool,
    pub model_hosting_mode: String,
    pub stt_models_base_url: String,
    pub native_stt_models_base_url: String,
    pub stt_default_model: String,
    pub tts_models_base_url: String,
    pub tts_default_model: String,
    pub tts_models: Vec<TtsCapabilityModelView>,
    pub push_enabled: bool,
    pub push_vapid_public_key: Option<String>,
    /// Delivery providers currently registered by the server.
    pub push_providers: PushProvidersCapability,
    pub websocket: WebSocketCapability,
    /// Reflects the server's configured client events capability (Server Spec v3.0.4 §5.19). Note: The Sockudo container's enableClientMessages setting must match for typing events to work.
    pub client_events_enabled: bool,
    pub altcha: AltchaCapView,
    pub registration: RegistrationCapability,
    pub storage_backend: String,
    pub storage_presign_supported: bool,
    pub storage_presign_max_ttl_seconds: u64,
    pub attachment_format: String,
    pub attachment_chunk_size: u64,
    pub attachment_bucket_sizes: Vec<u64>,
    pub attachment_accept_ranges: bool,
    pub username_oprf_enabled: bool,
    pub oprf_suite: String,
    pub key_transparency_enabled: bool,
    pub link_preview_proxy_enabled: bool,
    pub safety_number_mode: String,
    pub moderation_mode: String,
    pub edit_window_seconds: i64,
    pub reactions_per_message: i64,
    pub sync_event_retention_days: u64,
    pub threading_enabled: bool,
    pub starred_items_per_user: u32,
    pub preferences_max_encrypted_bytes: usize,
    pub extension_proxy_enabled: bool,
    pub extension_proxy_max_request_bytes: u64,
    pub extension_proxy_max_response_bytes: u64,
    pub extension_proxy_supports_streaming: bool,
    pub extension_proxy_key: Option<String>,
    pub bots_enabled: bool,
    pub capsules_enabled: bool,
    pub engine_available: bool,
    pub llm_proxy_enabled: bool,
    pub operator_queue_enabled: bool,
    pub webhooks_enabled: bool,
    pub bot_mls_content_enabled: bool,
    pub bot_mls_domain: Option<String>,
    pub bot_limits: BotLimitsCapability,
    /// Runtime control protocol version supported by this server.
    pub bot_runtime_protocol_version: String,
    /// Base64url Ed25519 public key used to verify server-signed bot events.
    pub bot_server_signing_key: String,
    /// Versioned identifier of the currently active server signing key.
    pub bot_server_signing_key_id: String,
}

#[utoipa::path(
    get,
    path = "/api/v1/capabilities",
    tag = "Public",
    summary = "Feature advertisement",
    description = "Server capabilities and configuration advertisement endpoint (Server Spec v3.0.4 §8.1).",
    responses(
        (status = 200, description = "Capabilities retrieved successfully", body = CapabilitiesResponse)
    )
)]
pub async fn handler(State(state): State<AppState>) -> impl IntoResponse {
    // Instance config lives in the database and is editable from the admin
    // console; the environment only seeds the defaults. Reading env first made
    // clients keep a stale moderation/safety mode until a restart.
    let instance_config = crate::config_ops::get_config(&state.pool).await.ok();
    let safety_number_mode = instance_config
        .as_ref()
        .map(|config| config.safety_number_mode.clone())
        .or_else(|| env::var("SAFETY_NUMBER_MODE").ok())
        .unwrap_or_else(|| "warn".to_string());
    let moderation_mode = instance_config
        .as_ref()
        .map(|config| config.moderation_mode.clone())
        .or_else(|| env::var("MODERATION_MODE").ok())
        .unwrap_or_else(|| "messenger".to_string());

    let websocket_url = if state.config.app_env == "production" {
        if let Some(public_url) = state.config.websocket_public_url.as_deref() {
            public_url.trim_end_matches('/').to_string()
        } else {
            let app_url = state
                .config
                .app_url
                .as_deref()
                .unwrap_or("https://localhost");
            let base_ws = if app_url.starts_with("https://") {
                app_url.replacen("https://", "wss://", 1)
            } else if app_url.starts_with("http://") {
                app_url.replacen("http://", "ws://", 1)
            } else {
                format!("wss://{}", app_url)
            };
            format!("{}/realtime", base_ws.trim_end_matches('/'))
        }
    } else {
        let sockudo_url = &state.publisher.config().http_base;
        let base_ws = if sockudo_url.starts_with("https://") {
            sockudo_url.replacen("https://", "wss://", 1)
        } else if sockudo_url.starts_with("http://") {
            sockudo_url.replacen("http://", "ws://", 1)
        } else {
            format!("ws://{}", sockudo_url)
        };
        format!(
            "{}/app/{}",
            base_ws.trim_end_matches('/'),
            state.publisher.app_key()
        )
    };

    let is_s3 = state.config.storage_backend == "s3";
    let storage_presign_supported = is_s3;
    let storage_presign_max_ttl_seconds = if is_s3 {
        state.config.s3_presign_ttl_seconds.saturating_mul(2)
    } else {
        0
    };

    let push_enabled = state.config.push_enabled
        && instance_config
            .as_ref()
            .map(|config| config.push_enabled)
            .unwrap_or(false);
    let push_vapid_public_key = if push_enabled {
        state.vapid_keys.as_ref().map(|k| k.public_key.clone())
    } else {
        None
    };
    let push_providers = if push_enabled {
        let has = |platform_name: &str| {
            state
                .push_delivery
                .as_ref()
                .map(|delivery| delivery.has_sender(platform_name))
                .unwrap_or(false)
        };
        PushProvidersCapability {
            web: has("web"),
            desktop: has("desktop"),
            ios: has("ios"),
            android: false,
            unifiedpush: has("unifiedpush"),
            unifiedpush_server_url: if has("unifiedpush") {
                state.config.push_ntfy_url.clone()
            } else {
                None
            },
        }
    } else {
        PushProvidersCapability::default()
    };

    let extension_proxy_key =
        if state.config.extension_proxy_enabled || state.config.link_preview_proxy_enabled {
            state
                .link_preview_keys
                .as_ref()
                .map(|k| k.public_key_base64.clone())
        } else {
            None
        };

    let (stt_models_base_url, tts_models_base_url, tts_models) =
        if state.config.model_hosting_mode == "external" {
            if state.config.model_hosting_enabled {
                if let Some(cache) = state.models.external_cache() {
                    if cache.get_cached().is_none() {
                        let _ = cache.fetch_manifest(false).await;
                    }
                }
            }
            let ext_base = state
                .config
                .model_external_base_url
                .as_deref()
                .unwrap_or("https://localhost")
                .trim_end_matches('/');
            (
                format!("{}/stt/v1/", ext_base),
                format!("{}/tts/v1/", ext_base),
                if state.config.model_hosting_enabled {
                    state.models.tts_capability_models()
                } else {
                    Vec::new()
                },
            )
        } else {
            (
                construct_base_url(state.config.app_url.as_deref(), "/models/stt/v1/"),
                construct_base_url(state.config.app_url.as_deref(), "/models/tts/v1/"),
                if state.config.model_hosting_enabled {
                    state.models.tts_capability_models()
                } else {
                    Vec::new()
                },
            )
        };

    let native_stt_models_base_url = if state.config.model_hosting_mode == "external" {
        let ext_base = state
            .config
            .model_external_base_url
            .as_deref()
            .unwrap_or("https://localhost")
            .trim_end_matches('/');
        format!("{}/native/v1/", ext_base)
    } else {
        construct_base_url(state.config.app_url.as_deref(), "/models/native/v1/")
    };

    let sessions_enabled = state.session_types.is_effective_enabled();
    let session_types = if sessions_enabled {
        state.session_types.capabilities_types()
    } else {
        Vec::new()
    };

    let limits = crate::limits::get_limits(&state.pool, &state.server_hard_max)
        .await
        .ok();
    let call_max_participants = limits
        .as_ref()
        .map(|l| l.call_max_participants as u32)
        .unwrap_or(state.config.call_max_participants);
    let reactions_per_message = limits
        .as_ref()
        .map(|l| l.reactions_per_message)
        .unwrap_or(state.server_hard_max.reactions_per_message);

    let altcha = AltchaCapView {
        enabled: state.altcha_config.enabled,
        algorithm: state.altcha_config.algorithm.clone(),
        cost: state.altcha_config.cost,
    };

    let user_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&state.pool)
        .await
        .unwrap_or(1);
    let registration = RegistrationCapability {
        invite_required: user_count > 0,
    };

    let websocket = WebSocketCapability {
        url: websocket_url,
        protocol: WEBSOCKET_PROTOCOL.to_string(),
        app_key: state.publisher.app_key().to_string(),
        auth_endpoint: state.config.websocket_auth_path.clone(),
    };

    Json(CapabilitiesResponse {
        version: crate::API_VERSION.to_string(),
        calling: state.config.calling_enabled,
        call_max_participants,
        call_backend: state.config.call_backend.clone(),
        call_transport_privacy: if state.config.call_backend == "livekit" {
            "sfu".to_string()
        } else {
            "e2ee-mesh".to_string()
        },
        sessions_enabled,
        max_sessions_per_room: state.config.server_max_sessions_per_room,
        max_session_participants: state.config.server_max_session_participants,
        session_types,
        model_hosting_enabled: state.config.model_hosting_enabled,
        model_hosting_mode: state.config.model_hosting_mode.clone(),
        stt_models_base_url,
        native_stt_models_base_url,
        stt_default_model: state.config.stt_default_model.clone(),
        tts_models_base_url,
        tts_default_model: state.config.tts_default_model.clone(),
        tts_models,
        push_enabled,
        push_vapid_public_key,
        push_providers,
        websocket,
        client_events_enabled: state.config.websocket_enable_client_events,
        altcha,
        registration,
        storage_backend: state.config.storage_backend.clone(),
        storage_presign_supported,
        storage_presign_max_ttl_seconds,
        attachment_format: "c2sp-chunked-aes256gcm-v1".to_string(),
        attachment_chunk_size: state.config.attachment_chunk_size,
        attachment_bucket_sizes: state.config.attachment_bucket_sizes.clone(),
        attachment_accept_ranges: true,
        username_oprf_enabled: state.config.username_oprf_enabled,
        oprf_suite: "ristretto255-sha512".to_string(),
        key_transparency_enabled: state.config.key_transparency_enabled,
        link_preview_proxy_enabled: state.config.link_preview_proxy_enabled,
        safety_number_mode,
        moderation_mode,
        edit_window_seconds: state.config.edit_window_seconds,
        reactions_per_message,
        sync_event_retention_days: state.config.sync_event_retention_days,
        threading_enabled: true,
        starred_items_per_user: state.config.max_starred_items_per_user,
        preferences_max_encrypted_bytes: state.config.preferences_max_encrypted_bytes,
        extension_proxy_enabled: state.config.extension_proxy_enabled,
        extension_proxy_max_request_bytes: state.config.extension_proxy_max_request_bytes,
        extension_proxy_max_response_bytes: state.config.extension_proxy_max_response_bytes,
        extension_proxy_supports_streaming: false,
        extension_proxy_key,
        bots_enabled: state.config.bot.bots_enabled,
        capsules_enabled: state.config.bot.capsules_enabled,
        engine_available: state.config.bot.engine_available,
        llm_proxy_enabled: state.config.bot.llm_proxy_enabled,
        operator_queue_enabled: state.config.bot.operator_queue_enabled,
        webhooks_enabled: state.config.bot.webhooks_enabled,
        bot_mls_content_enabled: state.config.bot.mls_content_enabled,
        bot_mls_domain: state.config.bot.mls_domain.clone(),
        bot_limits: BotLimitsCapability {
            max_capsules_per_user: state.config.bot.max_capsules_per_user,
            max_bots_per_room: state.config.bot.max_bots_per_room,
            max_bots_per_user: state.config.bot.max_bots_per_user,
            max_state_bytes_per_bot: state.config.bot.max_state_bytes_per_bot,
            max_state_keys_per_bot: state.config.bot.max_state_keys_per_bot,
            max_timers_per_bot: state.config.bot.max_timers_per_bot,
            max_manifest_bytes: state.config.bot.max_manifest_bytes,
            max_ui_source_bytes: state.config.bot.max_ui_source_bytes,
            max_asset_bytes: state.config.bot.max_asset_bytes,
            max_command_payload_bytes: state.config.bot.max_command_payload_bytes,
            max_events_per_minute: state.config.bot.max_events_per_minute,
            max_webhooks_per_minute: state.config.bot.max_webhooks_per_minute,
            auto_suspend_failure_threshold: state.config.bot.auto_suspend_failure_threshold,
            llm_daily_budget_units: state.config.bot.llm_daily_budget_units,
            event_log_retention_days: state.config.bot.event_log_retention_days,
            command_ttl_hours: state.config.bot.command_ttl_hours,
            state_revoke_grace_days: state.config.bot.state_revoke_grace_days,
        },
        bot_runtime_protocol_version: "1.0".to_string(),
        bot_server_signing_key: state.bot_signing_key.public_key_b64(),
        bot_server_signing_key_id: state.bot_signing_key.key_id().to_string(),
    })
}
