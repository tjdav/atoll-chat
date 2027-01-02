/// Published API/spec version reported by capabilities and OpenAPI.
pub const API_VERSION: &str = "3.0.6";

pub mod altcha;
pub mod attachments;
pub mod audit;
pub mod auth;
pub mod backup;
pub mod bot;
pub mod bot_config;
pub mod bot_signing;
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
pub mod sockudo;
pub mod starred;
pub mod storage;
pub mod sync;
pub mod welcomes;

use axum::{
    extract::DefaultBodyLimit,
    http::{header, HeaderName, HeaderValue, Method},
    routing::{delete, get, patch, post, put},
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
    RoomEventBroadcast, RoomEventEnvelope,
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
    SubmitRequest, SubmitResult,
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
    pub bot_signing_key: Arc<bot_signing::ServerSigningKey>,
    pub room_events: RoomEventBroadcast,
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

impl axum::extract::FromRef<AppState> for Arc<bot_signing::ServerSigningKey> {
    fn from_ref(state: &AppState) -> Self {
        state.bot_signing_key.clone()
    }
}

impl axum::extract::FromRef<AppState> for RoomEventBroadcast {
    fn from_ref(state: &AppState) -> Self {
        state.room_events.clone()
    }
}

pub fn build_app(state: AppState) -> Router {
    let sticker_router = routes::stickers::router(state.clone());
    let max_upload = usize::try_from(state.config.max_file_size_bytes).unwrap_or(usize::MAX);
    let multipart_upload_limit = max_upload.saturating_add(1_048_576);
    let json_upload_limit = max_upload.saturating_mul(4).saturating_div(3).saturating_add(1_048_576);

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
            post(routes::attachments::upload_avatar)
                .delete(routes::attachments::delete_avatar)
                .layer(DefaultBodyLimit::max(multipart_upload_limit)),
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
            "/users/me/notification-previews",
            patch(routes::push_subscriptions::set_notification_previews),
        )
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
        .route(
            "/rooms/{id}/attachments",
            post(routes::attachments::upload).layer(DefaultBodyLimit::max(multipart_upload_limit)),
        )
        .route(
            "/attachments/{id}",
            get(routes::attachments::download).delete(routes::attachments::delete_attachment),
        )
        .route(
            "/attachments/{id}/presign",
            post(routes::attachments::presign),
        )
        .route("/runtime/enroll", post(routes::bot_runtime::enroll))
        .route("/runtime/heartbeat", post(routes::bot_runtime::heartbeat))
        .route("/runtime/assignments", get(routes::bot_runtime::assignments))
        .route("/runtime/control", get(routes::bot_runtime::control_ws))
        .route("/runtime/jobs/ack", post(routes::bot_runtime::ack_job))
        .route("/runtime/bots/{bot_id}/keys", post(routes::bot_runtime::submit_keys))
        .route("/runtime/bots/{bot_id}/keys/rotate", post(routes::bot_runtime::rotate_keys))
        .route("/capsules/build/catalog", get(routes::bot_capsules::build_catalog))
        .route("/capsules/build/match", post(routes::bot_capsules::build_match))
        .route("/capsules/build/compose", post(routes::bot_capsules::build_compose))
        .route("/capsules/build/preview", post(routes::bot_capsules::build_preview))
        .route("/capsules/build/compile", post(routes::bot_capsules::build_compile))
        .route("/capsules", post(routes::bot_capsules::deploy).get(routes::bot_capsules::list))
        .route("/capsules/{capsule_id}", get(routes::bot_capsules::get).patch(routes::bot_capsules::patch).delete(routes::bot_capsules::delete))
        .route("/capsules/{capsule_id}/versions", get(routes::bot_capsules::list_versions).post(routes::bot_capsules::create_version))
        .route("/capsules/{capsule_id}/versions/{version}/activate", post(routes::bot_capsules::activate_version))
        .route("/capsules/{capsule_id}/versions/{version}/manifest", get(routes::bot_capsules::get_manifest))
        .route("/capsules/{capsule_id}/versions/{version}/bot-bundle", get(routes::bot_capsules::get_bot_bundle))
        .route("/rooms/{room_id}/bots", get(routes::bot_grants::list_room_bots).post(routes::bot_grants::grant_bot))
        .route("/rooms/{room_id}/bots/{bot_id}", get(routes::bot_grants::get_grant).patch(routes::bot_grants::patch_grant).delete(routes::bot_grants::revoke_grant))
        .route("/rooms/{room_id}/bots/{bot_id}/reapprove", post(routes::bot_grants::reapprove_grant))
        .route("/rooms/{id}/bots/{bot_id}/welcome", post(routes::bot_mls::upload_bot_welcome))
        .route("/rooms/{room_id}/bot-commands", post(routes::bot_commands::invoke_command))
        .route("/rooms/{room_id}/bot-commands/{command_id}/cancel", post(routes::bot_commands::cancel_command))
        .route("/users/me/commands", get(routes::bot_commands::list_user_commands))
        .route("/users/me/commands/{command_id}", get(routes::bot_commands::get_user_command))
        .route("/users/me/commands/{command_id}/ack", post(routes::bot_commands::ack_user_command))
        .route("/bots/{bot_id}", get(routes::bot_capsules::get_public_bot))
        .route("/bots/me", get(routes::bot_commands::bot_me))
        .route("/bots/me/events", get(routes::bot_commands::get_bot_events))
        .route("/bots/me/events/ack", post(routes::bot_commands::ack_bot_events))
        .route("/bots/me/events/outcome", post(routes::bot_commands::report_event_outcome))
        .route(
            "/bots/me/keypackages",
            post(routes::bot_mls::upload_key_packages).delete(routes::bot_mls::delete_key_packages),
        )
        .route("/bots/me/keypackages/count", get(routes::bot_mls::count_key_packages))
        .route("/bots/me/welcomes", get(routes::bot_mls::list_welcomes))
        .route("/bots/me/welcomes/{id}", get(routes::bot_mls::get_welcome))
        .route("/bots/me/welcomes/{id}/consume", post(routes::bot_mls::consume_welcome))
        .route("/bots/me/rooms/{room_id}/mls/self-repair", post(routes::bot_mls::self_repair))
        .route("/bots/me/rooms/{room_id}/content", get(routes::bot_mls::content_stream))
        .route("/bots/me/tokens/rotate", post(routes::bot_commands::rotate_bot_token))
        .route("/bots/me/sync", get(routes::bot_commands::sync_bot_events))
        .route("/bots/me/commands/{command_id}/ack", post(routes::bot_commands::ack_bot_command))
        .route("/bots/me/commands/{command_id}/result", post(routes::bot_commands::submit_bot_command_result))
        .route("/users/me/encryption-key", get(routes::bot_user::get_encryption_key).put(routes::bot_user::put_encryption_key))
        .route("/users/me/bots/{bot_id}/settings", get(routes::bot_user::list_user_settings))
        .route("/users/me/bots/{bot_id}/settings/{key}", get(routes::bot_user::get_user_setting).put(routes::bot_user::put_user_setting))
        .route("/rooms/{room_id}/bots/{bot_id}/settings", get(routes::bot_user::list_room_settings))
        .route("/rooms/{room_id}/bots/{bot_id}/settings/{key}", put(routes::bot_user::put_room_setting))
        .route("/capsules/{capsule_id}/settings", get(routes::bot_user::list_bot_settings))
        .route("/capsules/{capsule_id}/settings/{key}", put(routes::bot_user::put_bot_setting))
        .route("/users/me/bot-inbox", get(routes::bot_user::list_inbox_threads))
        .route("/users/me/bot-inbox/{bot_id}", get(routes::bot_user::list_inbox_messages))
        .route("/users/me/bot-inbox/{bot_id}/ack", post(routes::bot_user::ack_inbox_messages))
        .route("/users/me/bots/{bot_id}/preferences", get(routes::bot_user::get_bot_preferences).put(routes::bot_user::update_bot_preferences))
        .route("/rooms/{room_id}/publisher-keys", get(routes::bot_user::get_publisher_keys).post(routes::bot_user::publish_publisher_key))
        .route("/bots/me/rooms/{room_id}/publisher-keys", get(routes::bot_user::get_publisher_keys_bot))
        .route("/bots/me/operators", get(routes::bot_user::bot_list_operators))
        .route("/bots/me/users/{user_id}", get(routes::bot_user::bot_lookup_user))
        .route("/bots/me/kt/user/{user_id}", get(routes::bot_user::bot_get_user_key))
        .route("/kt/bot/{bot_id}", get(routes::bot_user::get_bot_kt))
        .route("/bots/me/settings", get(routes::bot_botapi::bot_list_settings))
        .route("/bots/me/settings/{key}", get(routes::bot_botapi::bot_get_setting).put(routes::bot_botapi::bot_write_setting))
        .route("/bots/me/state/transaction", post(routes::bot_botapi::state_transaction))
        .route("/bots/me/state/migrate", post(routes::bot_botapi::state_migrate))
        .route("/bots/me/state/partitions/{namespace}", get(routes::bot_botapi::state_partitions))
        .route("/bots/me/state/activate", post(routes::bot_botapi::state_activate_put))
        .route("/bots/me/state/{*rest}", get(routes::bot_botapi::state_get).put(routes::bot_botapi::state_put).delete(routes::bot_botapi::state_delete))
        .route("/bots/me/timers", get(routes::bot_botapi::list_timers).post(routes::bot_botapi::create_timer))
        .route("/bots/me/timers/{timer_id}", delete(routes::bot_botapi::cancel_timer))
        .route("/bots/me/surfaces/{surface_id}/state", post(routes::bot_botapi::publish_surface_state))
        .route("/surfaces/{surface_id}/state", get(routes::bot_botapi::get_surface_state))
        .route("/rooms/{room_id}/surfaces", get(routes::bot_botapi::list_room_surfaces))
        .route("/bots/me/acks", post(routes::bot_botapi::register_ack))
        .route("/bots/me/acks/{ack_id}", get(routes::bot_botapi::get_ack).delete(routes::bot_botapi::cancel_ack))
        .route("/bots/me/acks/{ack_id}/ack", post(routes::bot_botapi::receive_ack))
        .route("/bots/me/ledger/{stream_id}/append", post(routes::bot_botapi::append_ledger))
        .route("/bots/me/ledger/{stream_id}/entries", get(routes::bot_botapi::list_ledger))
        .route("/bots/me/ledger/{stream_id}/verify", get(routes::bot_botapi::verify_ledger))
        .route("/bots/me/proxy", post(routes::bot_botapi::outbound_proxy))
        .route("/bots/me/llm/complete", post(routes::bot_botapi::llm_complete))
        .route(
            "/bots/me/rooms/{room_id}/attachments",
            post(routes::bot_messages::upload_attachment).layer(DefaultBodyLimit::max(json_upload_limit)),
        )
        .route("/rooms/{room_id}/bot-messages", post(routes::bot_messages::post_message))
        .route("/rooms/{room_id}/bot-messages/{message_id}/reactions", post(routes::bot_messages::add_reaction).delete(routes::bot_messages::remove_reaction))
        .route("/rooms/{room_id}/bot-messages/{message_id}", patch(routes::bot_messages::edit_message).delete(routes::bot_messages::delete_message))
        .route("/bots/me/rooms/{room_id}/messages", get(routes::bot_messages::history))
        .route("/bots/me/rooms/{room_id}/sessions", get(routes::bot_sessions::list).post(routes::bot_sessions::create))
        .route("/bots/me/rooms/{room_id}/sessions/{session_id}/join", post(routes::bot_sessions::join))
        .route("/bots/me/rooms/{room_id}/sessions/{session_id}/leave", post(routes::bot_sessions::leave))
        .route("/bots/me/rooms/{room_id}/sessions/{session_id}", delete(routes::bot_sessions::close))
        .route("/bots/me/messages", post(routes::bot_messages::send_user_message))
        .route("/capsules/{capsule_id}/assets", post(routes::bot_assets::upload))
        .route("/capsules/{capsule_id}/assets/{asset_id}", get(routes::bot_assets::get))
        .route("/capsules/{capsule_id}/assets/{asset_id}/wraps", post(routes::bot_assets::add_wrap))
        .route("/capsules/{capsule_id}/versions/{version}/assets", get(routes::bot_assets::list_bindings))
        .route("/capsules/{capsule_id}/versions/{version}/assets/{slot_id}", put(routes::bot_assets::bind))
        .route("/users/me/operator-bots", get(routes::bot_operators::list_my_operator_bots))
        .route("/bots/{bot_id}/operators", get(routes::bot_operators::list_operators).post(routes::bot_operators::bind_operator))
        .route("/bots/{bot_id}/operators/{user_id}", delete(routes::bot_operators::unbind_operator))
        .route("/bots/me/operator-queue", post(routes::bot_operators::enqueue))
        .route("/bots/{bot_id}/operator-queue", get(routes::bot_operators::list_queue))
        .route("/bots/{bot_id}/operator-queue/{request_id}", get(routes::bot_operators::get_queue_entry))
        .route("/bots/{bot_id}/operator-queue/{request_id}/respond", post(routes::bot_operators::respond))
        .route("/bots/me/webhooks", get(routes::bot_webhooks::list).post(routes::bot_webhooks::provision))
        .route("/bots/me/webhooks/{hook_id}/rotate-secret", post(routes::bot_webhooks::rotate_secret))
        .route("/webhooks/bot/{hook_id}", post(routes::bot_webhooks::ingress))
        .route("/bots/{bot_id}/tokens", get(routes::bot_ops::list_bot_tokens))
        .route("/bots/{bot_id}/tokens/{token_id}", delete(routes::bot_ops::revoke_bot_token))
        .route("/bots/{bot_id}/activity", get(routes::bot_ops::activity))
        .route("/bots/{bot_id}/health", get(routes::bot_ops::health))
        .route("/bots/{bot_id}/resume", post(routes::bot_ops::resume_bot))
        .route("/admin/bots", get(routes::bot_ops::admin_list_bots))
        .route("/admin/bots/kill-switch", get(routes::bot_ops::admin_get_kill_switch).post(routes::bot_ops::admin_set_kill_switch))
        .route("/admin/bots/{bot_id}", get(routes::bot_ops::admin_get_bot).delete(routes::bot_ops::admin_remove_bot))
        .route("/admin/bots/{bot_id}/disable", post(routes::bot_ops::admin_disable_bot))
        .route("/admin/bots/{bot_id}/enable", post(routes::bot_ops::admin_enable_bot))
        .route("/admin/bots/{bot_id}/suspend", post(routes::bot_ops::admin_suspend_bot))
        .route("/admin/bots/{bot_id}/revoke", post(routes::bot_ops::admin_revoke_bot));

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
                // Native shells issue ranged attachment requests cross-origin;
                // cache the preflight so range streaming does not pay an OPTIONS
                // round trip for every decrypted chunk batch.
                .max_age(std::time::Duration::from_secs(600))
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
