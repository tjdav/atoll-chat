/// Published API/spec version reported by capabilities and OpenAPI.
pub const API_VERSION: &str = "3.0.6";

pub mod altcha;
pub mod attachments;
pub mod audit;
pub mod auth;
pub mod backup;
pub mod bots;
pub mod calls;
pub mod cleanup;
pub mod cli;
pub mod config;
pub mod config_ops;
pub mod db;
pub mod devices;
pub mod error;
pub mod events;
pub mod extensions_proxy;
pub mod gdpr;
pub mod identity;
pub mod invites;
pub mod key_packages;
pub mod key_transparency;
pub mod limits;
pub mod link_preview;
pub mod login;
pub mod passkeys;
pub mod middleware;
pub mod models;
pub mod opaque;
pub mod openapi;
pub mod oprf;
pub mod permission_check;
pub mod permissions;
pub mod proxy_common;
pub mod push;
pub mod rate_limit;
pub mod reactions;
pub mod password_change;
pub mod recovery;
pub mod recovery_code;
pub mod registration;
pub mod roles;
pub mod room_invites;
pub mod room_messages;
pub mod rooms;
pub mod routes;
pub mod session;
pub mod sessions;
pub mod signing;
pub mod sockudo;
pub mod starred;
pub mod storage;
pub mod sync;
pub mod welcomes;

use axum::{
    http::{header, HeaderName, HeaderValue, Method},
    routing::{delete, get, patch, post},
    Router,
};
use tower_http::cors::{AllowHeaders, AllowMethods, AllowOrigin, CorsLayer, ExposeHeaders};
use tower_http::trace::TraceLayer;

pub use altcha::{verify_altcha_payload, AltchaConfig, AltchaError};
pub use attachments::{
    delete_attachment, get_attachment, read_attachment_bytes, read_attachment_range,
    upload_attachment, AttachmentError, AttachmentView, UploadRequest,
};
pub use auth::AuthUser;
pub use cleanup::{
    audit::AuditJob, memory::MemoryStoresJob, rate_limits::RateLimitsJob, sessions::SessionsJob,
    welcomes::WelcomesJob, CleanupContext, CleanupContextOwned, CleanupError, CleanupJob,
    CleanupReport, Scheduler,
};
pub use config::Config;
pub use events::{
    ObserverCursor, ObserverCursorStore, ObserverKey, RoomEventBroadcast, RoomEventEnvelope,
};
pub use gdpr::{anonymise_user, build_export, DeletionSummary, GdprError};
pub use invites::{
    create_invite, get_invite_by_id, list_invites, revoke_invite, validate_and_consume_invite,
    ConsumedInvite, CreateInviteOptions, InviteError, ServerInvite,
};
pub use key_packages::{
    claim_key_package, count_unconsumed, upload_key_packages, ClaimedKeyPackage, KeyPackageError,
    KeyPackageSummary, UnconsumedCount, UploadedKeyPackage,
};
pub use limits::ServerHardMax;
pub use login::LoginStore;
pub use models::ModelStore;
pub use opaque::{DefaultCipherSuite, OpaqueServer};
pub use permission_check::{ConfigEdit, RequirePermission};
pub use rate_limit::{RateLimitConfig, RateLimitDecision, RateLimitError, RateLimitKey, Window};
pub use recovery::RecoveryStore;
pub use recovery_code::{
    generate, hash, hash_with_salt, persist_for_user, verify, verify_for_user, RecoveryCodeError,
};
pub use registration::RegistrationStore;
pub use room_messages::{
    edit_message, get_current_epoch, get_message_ciphertext, list_messages, submit_message,
    EditRequest, EditResult, MessageContentType, RoomMessageError, RoomMessageView, SubmitOutcome,
    SubmitRequest,
};
pub use rooms::{consume_pending_remove, list_pending_removes, PendingRemove};
pub use sockudo::{Publisher, SockudoConfig, SockudoError};
use sqlx::SqlitePool;
use std::sync::Arc;
pub use storage::{build_storage, FsStorage, S3Storage, Storage, StorageError};
pub use sync::{
    allocate_user_seq, execute_sync, publish_user_event, DeviceStateRow, PreferenceRow,
    ReadStateRow, StarredItemRow, SyncError, SyncQuery, SyncResponse, UserEventEnvelope,
};
pub use welcomes::{
    consume_welcome, create_welcome, get_welcome_data, list_pending, WelcomeError, WelcomeView,
};

#[derive(Clone)]
pub struct AppState {
    pub pool: SqlitePool,
    pub opaque_server: Arc<OpaqueServer>,
    pub registration_store: Arc<RegistrationStore>,
    pub password_change_store: Arc<password_change::PasswordRotationStore>,
    pub login_store: Arc<LoginStore>,
    pub passkey_store: passkeys::PasskeyStore,
    pub recovery_store: Arc<RecoveryStore>,
    pub altcha_config: Arc<AltchaConfig>,
    pub config: Arc<Config>,
    pub server_hard_max: Arc<ServerHardMax>,
    pub publisher: Arc<Publisher>,
    pub storage: Arc<dyn Storage>,
    pub backup_lock: Arc<tokio::sync::Mutex<()>>,
    pub oprf_rotation_lock: Arc<tokio::sync::Mutex<()>>,
    pub vapid_keys: Option<Arc<push::vapid::VapidKeys>>,
    pub push_delivery: Option<Arc<push::delivery::DeliveryCoordinator>>,
    pub oprf: Arc<oprf::OprfEvaluator>,
    pub oprf_audit: Arc<oprf::OprfAuditCounter>,
    pub link_preview_keys: Option<Arc<link_preview::LinkPreviewKeys>>,
    pub session_types: Arc<sessions::SessionTypesStore>,
    pub models: Arc<models::ModelStore>,
    pub occupancy: sessions::OccupancyStore,
    pub call_occupancy: calls::CallOccupancyStore,
    pub extension_proxy_blocklist: Arc<extensions_proxy::blocklist::DomainBlocklistStore>,
    pub bot_connection_state: bots::BotConnectionState,
    pub room_events: RoomEventBroadcast,
    pub observer_cursors: events::ObserverCursorStore,
}

impl axum::extract::FromRef<AppState> for Arc<tokio::sync::Mutex<()>> {
    fn from_ref(state: &AppState) -> Self {
        state.backup_lock.clone()
    }
}

impl axum::extract::FromRef<AppState> for SqlitePool {
    fn from_ref(state: &AppState) -> Self {
        state.pool.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<OpaqueServer> {
    fn from_ref(state: &AppState) -> Self {
        state.opaque_server.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<RegistrationStore> {
    fn from_ref(state: &AppState) -> Self {
        state.registration_store.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<LoginStore> {
    fn from_ref(state: &AppState) -> Self {
        state.login_store.clone()
    }
}

impl axum::extract::FromRef<AppState> for passkeys::PasskeyStore {
    fn from_ref(state: &AppState) -> Self {
        state.passkey_store.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<RecoveryStore> {
    fn from_ref(state: &AppState) -> Self {
        state.recovery_store.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<AltchaConfig> {
    fn from_ref(state: &AppState) -> Self {
        state.altcha_config.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<Config> {
    fn from_ref(state: &AppState) -> Self {
        state.config.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<ServerHardMax> {
    fn from_ref(state: &AppState) -> Self {
        state.server_hard_max.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<Publisher> {
    fn from_ref(state: &AppState) -> Self {
        state.publisher.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<dyn Storage> {
    fn from_ref(state: &AppState) -> Self {
        state.storage.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<oprf::OprfEvaluator> {
    fn from_ref(state: &AppState) -> Self {
        state.oprf.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<oprf::OprfAuditCounter> {
    fn from_ref(state: &AppState) -> Self {
        state.oprf_audit.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<sessions::SessionTypesStore> {
    fn from_ref(state: &AppState) -> Self {
        state.session_types.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<models::ModelStore> {
    fn from_ref(state: &AppState) -> Self {
        state.models.clone()
    }
}

impl axum::extract::FromRef<AppState> for sessions::OccupancyStore {
    fn from_ref(state: &AppState) -> Self {
        state.occupancy.clone()
    }
}

impl axum::extract::FromRef<AppState> for RoomEventBroadcast {
    fn from_ref(state: &AppState) -> Self {
        state.room_events.clone()
    }
}

impl axum::extract::FromRef<AppState> for events::ObserverCursorStore {
    fn from_ref(state: &AppState) -> Self {
        state.observer_cursors.clone()
    }
}

pub fn build_app(state: AppState) -> Router {
    let sticker_router = routes::stickers::router(state.clone());

    let api_routes = Router::new()
        .route(
            "/admin/config",
            get(routes::admin::get_config_handler).patch(routes::admin::patch_config_handler),
        )
        .route(
            "/admin/limits",
            get(routes::admin::get_limits_handler).patch(routes::admin::patch_limits_handler),
        )
        .route("/admin/audit", get(routes::admin::get_audit_handler))
        .route(
            "/admin/key-transparency",
            get(routes::admin::get_key_transparency_handler),
        )
        .route(
            "/admin/key-transparency/snapshot",
            post(routes::admin::post_key_transparency_snapshot_handler),
        )
        .route(
            "/kt/user/{id}",
            get(routes::key_transparency::get_user_kt_handler),
        )
        .route(
            "/kt/bot/{id}",
            get(routes::key_transparency::get_bot_kt_handler),
        )
        .route(
            "/kt/bot/{id}/history",
            get(routes::key_transparency::get_bot_kt_history_handler),
        )
        .route(
            "/kt/snapshot",
            get(routes::key_transparency::get_kt_snapshot_handler),
        )
        .route(
            "/admin/backups",
            get(routes::admin_backups::list).post(routes::admin_backups::trigger),
        )
        .route(
            "/admin/vapid/rotate",
            post(routes::admin::post_rotate_vapid_handler),
        )
        .route(
            "/admin/altcha/rotate",
            post(routes::admin::post_rotate_altcha_handler),
        )
        .route(
            "/admin/session-types/reload",
            post(routes::admin::post_reload_session_types_handler),
        )
        .route(
            "/admin/models/reload",
            post(routes::admin::post_reload_models_handler),
        )
        .route(
            "/admin/extension-proxy/reload-blocklist",
            post(routes::admin::post_reload_extension_proxy_blocklist_handler),
        )
        .route(
            "/admin/rooms/{id}/sessions",
            get(routes::room_sessions::list_admin),
        )
        .route("/admin/oprf/rotate", post(routes::admin_oprf::rotate))
        .route("/capabilities", get(routes::capabilities::handler))
        .route(
            "/link-preview/proxy",
            post(routes::link_preview::proxy_handler),
        )
        .route(
            "/extensions/proxy",
            post(routes::extensions_proxy::proxy_handler),
        )
        .route("/roles", get(routes::roles::handler))
        .route(
            "/auth/register/challenge",
            get(routes::register::register_challenge),
        )
        .route(
            "/auth/register/start",
            post(routes::register::register_start),
        )
        .route(
            "/auth/register/finish",
            post(routes::register::register_finish),
        )
        .route(
            "/auth/password/change/start",
            post(routes::password_change::change_start),
        )
        .route(
            "/auth/password/change/finish",
            post(routes::password_change::change_finish),
        )
        .route("/auth/recover/start", post(routes::recover::recover_start))
        .route(
            "/auth/recover/finish",
            post(routes::recover::recover_finish),
        )
        .route("/oprf/blind", post(routes::oprf::blind))
        .route("/auth/login/start", post(routes::login::login_start))
        .route("/auth/login/finish", post(routes::login::login_finish))
        .route("/users/me/passkeys", get(routes::passkeys::list))
        .route(
            "/users/me/passkeys/register/start",
            post(routes::passkeys::register_start),
        )
        .route(
            "/users/me/passkeys/register/finish",
            post(routes::passkeys::register_finish),
        )
        .route(
            "/users/me/passkeys/{id}",
            delete(routes::passkeys::delete),
        )
        .route(
            "/users/me/passkeys/assert/start",
            post(routes::passkeys::assert_start),
        )
        .route(
            "/users/me/passkeys/assert/finish",
            post(routes::passkeys::assert_finish),
        )
        .route("/users/lookup", post(routes::users::lookup_user))
        .route(
            "/users/me",
            get(routes::users::get_me)
                .patch(routes::users::patch_me)
                .delete(routes::users::delete_me),
        )
        .route(
            "/users/me/avatar",
            post(routes::attachments::upload_avatar).delete(routes::attachments::delete_avatar),
        )
        .route("/users/me/export", get(routes::users::export_me))
        .route("/users/me/sessions", get(routes::sessions::list))
        .route("/users/me/sessions/{id}", delete(routes::sessions::revoke))
        .route("/users/me/devices", get(routes::devices::list))
        .route("/users/me/read-state", post(routes::read_state::write))
        .route(
            "/users/me/room-order",
            patch(routes::room_order::patch_room_order),
        )
        .route(
            "/users/me/preferences/{key}",
            get(routes::preferences::get)
                .patch(routes::preferences::write)
                .delete(routes::preferences::delete),
        )
        .route(
            "/users/me/starred-items",
            get(routes::starred::get_starred_items).post(routes::starred::post_star),
        )
        .route(
            "/users/me/starred-items/{item_id}",
            delete(routes::starred::delete_star),
        )
        .route(
            "/users/me/devices/{id}",
            patch(routes::devices::update_name).delete(routes::devices::revoke),
        )
        .route("/devices/link", post(routes::device_links::start_link))
        .route(
            "/devices/link/{id}",
            get(routes::device_links::link_status).delete(routes::device_links::cancel_link),
        )
        .route("/devices/link/{id}/approve", post(routes::device_links::approve_link))
        .route("/devices/link/{id}/bundle", post(routes::device_links::upload_bundle))
        .route(
            "/users/me/push-subscriptions",
            get(routes::push_subscriptions::list).post(routes::push_subscriptions::register),
        )
        .route(
            "/users/me/push-subscriptions/{id}",
            delete(routes::push_subscriptions::revoke),
        )
        .route(
            "/users/me/recovery-codes/regenerate",
            post(routes::recovery_codes::regenerate),
        )
        .route("/users/me/sync", get(routes::sync::get_sync))
        .route(
            "/users/me/bots/{bot_id}/settings",
            get(routes::bots::get_bot_settings_owner),
        )
        .route(
            "/users/me/bots/{bot_id}/settings/{key}",
            patch(routes::bots::patch_bot_setting_owner)
                .delete(routes::bots::delete_bot_setting_owner),
        )
        .route("/auth/logout", post(routes::sessions::logout))
        .route(
            "/admin/invites",
            post(routes::invites::create_invite_handler).get(routes::invites::list_invites_handler),
        )
        .route(
            "/admin/invites/{id}",
            delete(routes::invites::revoke_invite_handler),
        )
        .route(
            "/invites/validate",
            post(routes::invites::validate_invite_handler),
        )
        .route(
            "/invites/{code}",
            get(routes::invites::validate_invite_public_handler),
        )
        .route(
            "/rooms",
            post(routes::rooms::create).get(routes::rooms::list),
        )
        .route("/rooms/join", post(routes::room_invites::join))
        .route(
            "/rooms/{id}",
            get(routes::rooms::get)
                .patch(routes::rooms::update_metadata)
                .delete(routes::rooms::delete),
        )
        .route(
            "/rooms/{id}/invites",
            post(routes::room_invites::create).get(routes::room_invites::list),
        )
        .route(
            "/rooms/{id}/invites/{invite_id}",
            delete(routes::room_invites::revoke),
        )
        .route("/rooms/{id}/leave", post(routes::rooms::leave))
        .route(
            "/rooms/{id}/members",
            get(routes::rooms::list_members).post(routes::rooms::add_member),
        )
        .route(
            "/rooms/{id}/members/{uid}",
            delete(routes::rooms::kick_member),
        )
        .route(
            "/rooms/{id}/members/{uid}/promote",
            post(routes::rooms::promote_member),
        )
        .route(
            "/rooms/{id}/members/{uid}/demote",
            post(routes::rooms::demote_member),
        )
        .route(
            "/rooms/{id}/retention/preview",
            post(routes::rooms::retention_preview),
        )
        .route(
            "/rooms/{id}/transfer-ownership",
            post(routes::rooms::initiate_transfer),
        )
        .route(
            "/rooms/{id}/transfer-ownership/accept",
            post(routes::rooms::accept_transfer),
        )
        .route(
            "/rooms/{id}/transfer-ownership/cancel",
            post(routes::rooms::cancel_transfer),
        )
        .route("/keypackages", post(routes::key_packages::upload).delete(routes::key_packages::delete))
        .route("/keypackages/count", get(routes::key_packages::count))
        .route("/keypackages/claim", post(routes::key_packages::claim))
        .route(
            "/rooms/{id}/messages",
            post(routes::room_messages::submit).get(routes::room_messages::list),
        )
        .route(
            "/rooms/{id}/messages/{message_id}",
            patch(routes::room_messages::edit).delete(routes::room_messages::delete_message),
        )
        .route("/bots", post(routes::bots::create_bot))
        .route("/bots/me/sync", get(routes::bots::get_bot_sync))
        .route("/bots/me/settings", get(routes::bots::get_bot_settings_me))
        .route("/bots/me/messages", post(routes::bots::post_bot_messages))
        .route(
            "/bots/me/operator-queue",
            post(routes::bots::enqueue_operator_queue_entry),
        )
        .route(
            "/bots/me/commands/{id}/ack",
            post(routes::bots::ack_bot_command),
        )
        .route(
            "/bots/{id}",
            get(routes::bots::get_bot)
                .patch(routes::bots::patch_bot)
                .delete(routes::bots::delete_bot),
        )
        .route("/bots/{id}/keys", patch(routes::bots::rotate_bot_keys))
        .route("/bots/{id}/tokens", post(routes::bots::create_token))
        .route(
            "/bots/{id}/tokens/{token_id}",
            delete(routes::bots::delete_token),
        )
        .route(
            "/bots/{id}/avatar",
            post(routes::bots::upload_bot_avatar).delete(routes::bots::delete_bot_avatar),
        )
        .route(
            "/bots/{id}/operator-queue",
            get(routes::bots::list_operator_queue),
        )
        .route(
            "/bots/{id}/operator-queue/{request_id}",
            get(routes::bots::get_operator_queue_entry),
        )
        .route(
            "/bots/{id}/operator-queue/{request_id}/respond",
            post(routes::bots::respond_operator_queue_entry),
        )
        .route(
            "/rooms/{id}/bots",
            get(routes::room_bots::list_room_bots).post(routes::room_bots::grant_bot),
        )
        .route(
            "/rooms/{id}/bots/{bot_id}",
            patch(routes::room_bots::patch_room_bot).delete(routes::room_bots::delete_room_bot),
        )
        .route(
            "/rooms/{id}/bot-messages",
            post(routes::room_bots::post_bot_message),
        )
        .route(
            "/rooms/{id}/bot-commands",
            post(routes::room_bots::post_bot_command),
        )
        .route(
            "/rooms/{id}/observer-stream",
            get(routes::observer_stream::observer_stream_handler),
        )
        .route(
            "/rooms/{id}/publisher-key",
            get(routes::publisher_keys::get_publisher_key)
                .post(routes::publisher_keys::publish_publisher_key),
        )
        .route(
            "/rooms/{id}/messages/{message_id}/reactions",
            get(routes::reactions::list).post(routes::reactions::add),
        )
        .route(
            "/rooms/{id}/messages/{message_id}/reactions/{reaction_id}",
            delete(routes::reactions::remove),
        )
        .route(
            "/rooms/{id}/messages/{message_id}/ciphertext",
            get(routes::room_messages::get_ciphertext),
        )
        .route("/rooms/{id}/epoch", get(routes::room_messages::get_epoch))
        .route("/welcomes", get(routes::welcomes::list))
        .route("/welcomes/{id}", get(routes::welcomes::get))
        .route("/welcomes/{id}/consume", post(routes::welcomes::consume))
        .route(
            "/rooms/{id}/pending-removes",
            get(routes::pending_removes::list),
        )
        .route(
            "/rooms/{id}/pending-removes/{remove_id}/consume",
            post(routes::pending_removes::consume),
        )
        .route(
            "/rooms/{id}/pending-adds",
            get(routes::rooms::list_pending_adds),
        )
        .route(
            "/rooms/{id}/pending-adds/{add_id}/consume",
            post(routes::rooms::consume_pending_add),
        )
        .route(
            "/rooms/{id}/mls/self-repair",
            post(routes::rooms::self_repair),
        )
        .route(
            "/rooms/{id}/mls/clients",
            get(routes::rooms::list_mls_clients),
        )
        .route(
            "/calls/turn-credentials",
            post(routes::calls::turn_credentials_handler),
        )
        .route(
            "/calls/decline",
            post(routes::calls::decline_handler),
        )
        .route(
            "/rooms/{id}/notification-preview-keys",
            get(routes::calls::notification_preview_keys_handler),
        )
        .route("/rooms/{id}/calls", get(routes::calls::list_handler))
        .route(
            "/rooms/{id}/calls/{call_id}/join",
            post(routes::calls::join_handler),
        )
        .route(
            "/rooms/{id}/calls/{call_id}/leave",
            post(routes::calls::leave_handler),
        )
        .route(
            "/rooms/{id}/calls/{call_id}/signal",
            post(routes::calls::signal_handler),
        )
        .route(
            "/rooms/{id}/calls/{call_id}/end",
            post(routes::calls::end_handler),
        )
        .route("/rooms/{id}/p2p/signal", post(routes::p2p::signal_handler))
        .route(
            "/rooms/{id}/sessions",
            get(routes::room_sessions::list).post(routes::room_sessions::create),
        )
        .route(
            "/rooms/{id}/sessions/{session_id}",
            patch(routes::room_sessions::patch).delete(routes::room_sessions::delete),
        )
        .route(
            "/rooms/{id}/sessions/{session_id}/join",
            post(routes::room_sessions::join),
        )
        .route(
            "/rooms/{id}/sessions/{session_id}/leave",
            post(routes::room_sessions::leave),
        )
        .route(
            "/rooms/{id}/sessions/{session_id}/heartbeat",
            post(routes::room_sessions::heartbeat),
        )
        .route(
            "/rooms/{id}/sessions/{session_id}/roster",
            get(routes::room_sessions::roster),
        )
        .route(
            "/rooms/{id}/sessions/{session_id}/signal",
            post(routes::room_sessions::signal),
        )
        .route("/rooms/{id}/attachments", post(routes::attachments::upload))
        .route(
            "/attachments/{id}",
            get(routes::attachments::download).delete(routes::attachments::delete_attachment),
        )
        .route(
            "/attachments/{id}/presign",
            post(routes::attachments::presign),
        );

    let cors = if state.config.app_env == "development" {
        tracing::info!("CORS mode: permissive (development)");
        CorsLayer::permissive()
    } else {
        // Native shells load their bundled UI from a local WebView origin and
        // talk to the selected instance cross-origin, so they need to be in
        // the allow-list alongside the web APP_URL.
        let native_origins = [
            "https://localhost",
            "http://localhost",
            "capacitor://localhost",
            "tauri://localhost",
            "http://tauri.localhost",
        ];
        let mut origins: Vec<HeaderValue> = Vec::new();
        let mut origin_labels: Vec<String> = Vec::new();
        if let Some(app_url) = &state.config.app_url {
            if let Ok(value) = app_url.parse::<HeaderValue>() {
                origins.push(value);
                origin_labels.push(app_url.clone());
            }
        }
        for origin in native_origins {
            if let Ok(value) = origin.parse::<HeaderValue>() {
                origins.push(value);
                origin_labels.push(origin.to_string());
            }
        }
        if origins.is_empty() {
            tracing::info!("CORS mode: no origin allowed (APP_URL missing)");
            CorsLayer::new()
        } else {
            tracing::info!("CORS mode: restricted to {}", origin_labels.join(", "));
            let methods: Vec<Method> = vec![
                Method::GET,
                Method::POST,
                Method::PUT,
                Method::PATCH,
                Method::DELETE,
                Method::HEAD,
                Method::OPTIONS,
            ];
            let headers: Vec<HeaderName> = vec![
                header::ACCEPT,
                header::AUTHORIZATION,
                header::CONTENT_TYPE,
                header::RANGE,
                header::IF_NONE_MATCH,
                header::IF_MODIFIED_SINCE,
            ];
            let expose: Vec<HeaderName> = vec![
                header::ACCEPT_RANGES,
                header::CONTENT_DISPOSITION,
                header::CONTENT_LENGTH,
                header::CONTENT_RANGE,
                header::ETAG,
            ];
            CorsLayer::new()
                .allow_origin(AllowOrigin::list(origins))
                .allow_methods(AllowMethods::list(methods))
                .allow_headers(AllowHeaders::list(headers))
                .expose_headers(ExposeHeaders::list(expose))
        }
    };

    let mut app = Router::new()
        .route("/health", get(routes::health::handler))
        .route("/ready", get(routes::ready::handler))
        .route(
            &state.config.websocket_auth_path,
            post(routes::sockudo::auth_handler),
        );

    let hosting_mode = state
        .config
        .model_hosting_mode
        .parse()
        .unwrap_or(models::ModelHostingMode::Local);

    if hosting_mode.registers_routes() {
        app = app
            .route(
                "/models/manifest.json",
                get(routes::models::get_manifest_handler),
            )
            .route(
                "/models/native/manifest.json",
                get(routes::models::get_native_manifest_handler),
            )
            .route(
                "/models/stt/v1/{model_id}/{version}/{filename}",
                get(routes::models::serve_stt_file_handler),
            )
            .route(
                "/models/tts/v1/{model_id}/{version}/{filename}",
                get(routes::models::serve_tts_file_handler),
            )
            .route(
                "/models/native/v1/{model_id}/{version}/{filename}",
                get(routes::models::serve_native_file_handler),
            );
    }

    app = app.nest(
        "/api/v1",
        api_routes.nest_service("/stickers", sticker_router),
    );

    if let Some(dir) = &state.config.client_static_dir {
        app = app.fallback_service(routes::r#static::build_spa_service(dir));
    }

    app.layer(TraceLayer::new_for_http())
        .layer(cors)
        .layer(axum::middleware::from_fn_with_state(
            state.config.clone(),
            middleware::https::enforce_https,
        ))
        .with_state(state)
}
