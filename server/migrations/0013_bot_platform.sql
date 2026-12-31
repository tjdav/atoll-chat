-- The legacy bot tables lived in 0001 on older databases. They are dropped
-- before creating the bot-platform schema so existing and fresh databases
-- converge on the same schema. All legacy data belonged to the removed bot
-- implementation.
DROP TABLE IF EXISTS room_bot_scopes;
DROP TABLE IF EXISTS bot_settings;
DROP TABLE IF EXISTS bot_commands;
DROP TABLE IF EXISTS bot_operator_queue;
DROP TABLE IF EXISTS bot_operators;
DROP TABLE IF EXISTS bot_request_log;
DROP TABLE IF EXISTS bot_event_log;
DROP TABLE IF EXISTS bot_seq;
DROP TABLE IF EXISTS room_bots;
DROP TABLE IF EXISTS bot_declared_scopes;
DROP TABLE IF EXISTS bot_tokens;
DROP TABLE IF EXISTS bot_accounts;
DROP TABLE IF EXISTS room_publisher_keys;

-- Bot platform foundation schema (bot-spec-v1 §6, §5.5–§6.7).
-- All private values stored here are opaque ciphertext/encrypted blobs produced
-- by clients or the bot runtime. The server never decrypts them.

CREATE TABLE IF NOT EXISTS bot_capsules (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    handle TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    icon TEXT,
    status TEXT NOT NULL DEFAULT 'draft'
        CHECK(status IN ('draft','provisioning','active','disabled','suspended','deleted')),
    active_version_id TEXT,
    visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    disabled_at DATETIME,
    deleted_at DATETIME
);
CREATE INDEX IF NOT EXISTS idx_bot_capsules_owner ON bot_capsules(owner_user_id);

CREATE TABLE IF NOT EXISTS bot_capsule_versions (
    id TEXT PRIMARY KEY,
    capsule_id TEXT NOT NULL REFERENCES bot_capsules(id) ON DELETE CASCADE,
    version TEXT NOT NULL,
    schema_version TEXT NOT NULL DEFAULT '1.0',
    min_runtime_version TEXT NOT NULL,
    min_catalog_version TEXT NOT NULL,
    capabilities_json TEXT NOT NULL,
    commands_json TEXT NOT NULL DEFAULT '[]',
    settings_json TEXT NOT NULL DEFAULT '[]',
    surfaces_json TEXT NOT NULL DEFAULT '[]',
    actions_json TEXT NOT NULL DEFAULT '[]',
    asset_slots_json TEXT NOT NULL DEFAULT '[]',
    network_allowlist_json TEXT NOT NULL DEFAULT '[]',
    ui_component_tag TEXT,
    ui_source TEXT,
    encrypted_bot_bundle_json TEXT NOT NULL,
    recipe_provenance_json TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','active','superseded','failed')),
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    activated_at DATETIME,
    UNIQUE(capsule_id, version)
);
CREATE INDEX IF NOT EXISTS idx_bot_capsule_versions_capsule ON bot_capsule_versions(capsule_id);

CREATE TABLE IF NOT EXISTS bot_identities (
    id TEXT PRIMARY KEY,
    capsule_id TEXT NOT NULL UNIQUE REFERENCES bot_capsules(id) ON DELETE CASCADE,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    handle TEXT NOT NULL,
    key_bundle_version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','provisioning','active','disabled','suspended','deleted')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    activated_at DATETIME,
    disabled_at DATETIME,
    suspended_at DATETIME,
    deleted_at DATETIME
);
CREATE INDEX IF NOT EXISTS idx_bot_identities_owner ON bot_identities(owner_user_id);

CREATE TABLE IF NOT EXISTS bot_key_bundles (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    bot_identity_pubkey TEXT NOT NULL,
    bot_command_pubkey TEXT NOT NULL,
    bot_mls_identity_pubkey TEXT NOT NULL,
    kt_leaf_index INTEGER,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    rotated_at DATETIME,
    UNIQUE(bot_id, version)
);
CREATE INDEX IF NOT EXISTS idx_bot_key_bundles_active ON bot_key_bundles(bot_id, active);

CREATE TABLE IF NOT EXISTS bot_credentials (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME,
    revoked_at DATETIME,
    last_used_at DATETIME
);
CREATE INDEX IF NOT EXISTS idx_bot_credentials_bot ON bot_credentials(bot_id, revoked_at);

CREATE TABLE IF NOT EXISTS runtime_enrollments (
    id TEXT PRIMARY KEY,
    runtime_id TEXT NOT NULL UNIQUE,
    credential_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at DATETIME,
    last_seen_at DATETIME,
    metadata_json TEXT
);

CREATE TABLE IF NOT EXISTS runtime_assignments (
    runtime_id TEXT NOT NULL REFERENCES runtime_enrollments(runtime_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    assigned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (runtime_id, bot_id)
);

CREATE TABLE IF NOT EXISTS runtime_jobs (
    id TEXT PRIMARY KEY,
    runtime_id TEXT NOT NULL REFERENCES runtime_enrollments(runtime_id) ON DELETE CASCADE,
    bot_id TEXT REFERENCES bot_identities(id) ON DELETE CASCADE,
    capsule_version_id TEXT REFERENCES bot_capsule_versions(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','delivered','acked','failed','expired')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    delivered_at DATETIME,
    acked_at DATETIME,
    error_code TEXT
);
CREATE INDEX IF NOT EXISTS idx_runtime_jobs_pending ON runtime_jobs(runtime_id, status, created_at);

CREATE TABLE IF NOT EXISTS room_bot_grants (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    capsule_id TEXT NOT NULL REFERENCES bot_capsules(id) ON DELETE CASCADE,
    version_id TEXT REFERENCES bot_capsule_versions(id) ON DELETE SET NULL,
    requested_by TEXT NOT NULL REFERENCES users(id),
    granted_by TEXT REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','active','revoked','upgrade_pending')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    granted_at DATETIME,
    revoked_at DATETIME,
    revoke_grace_until DATETIME,
    UNIQUE(room_id, bot_id)
);
CREATE INDEX IF NOT EXISTS idx_room_bot_grants_room ON room_bot_grants(room_id, status);
CREATE INDEX IF NOT EXISTS idx_room_bot_grants_bot ON room_bot_grants(bot_id, status);

CREATE TABLE IF NOT EXISTS room_bot_scopes (
    grant_id TEXT NOT NULL REFERENCES room_bot_grants(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    PRIMARY KEY (grant_id, scope)
);
CREATE INDEX IF NOT EXISTS idx_room_bot_scopes_scope ON room_bot_scopes(scope, grant_id);

CREATE TABLE IF NOT EXISTS bot_settings (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    scope_kind TEXT NOT NULL CHECK(scope_kind IN ('user','room','bot')),
    scope_id TEXT NOT NULL DEFAULT '',
    key TEXT NOT NULL,
    is_secret INTEGER NOT NULL DEFAULT 0 CHECK(is_secret IN (0,1)),
    value_encrypted_client TEXT,
    value_encrypted_bot TEXT NOT NULL,
    user_seq INTEGER NOT NULL DEFAULT 0,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(bot_id, scope_kind, scope_id, key),
    CHECK (
        (is_secret = 1 AND value_encrypted_client IS NULL)
        OR
        (is_secret = 0 AND value_encrypted_client IS NOT NULL)
    )
);
CREATE INDEX IF NOT EXISTS idx_bot_settings_bot_scope ON bot_settings(bot_id, scope_kind, scope_id);
CREATE INDEX IF NOT EXISTS idx_bot_settings_user_seq ON bot_settings(user_seq);

CREATE TABLE IF NOT EXISTS bot_commands (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    sender_user_id TEXT NOT NULL REFERENCES users(id),
    sender_client_id TEXT NOT NULL,
    action TEXT NOT NULL,
    request_id TEXT,
    ciphertext BLOB NOT NULL,
    origin_json TEXT,
    context_json TEXT,
    state TEXT NOT NULL DEFAULT 'queued'
        CHECK(state IN ('queued','delivered','acked','completed','failed','expired','cancelled')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    delivered_at DATETIME,
    acked_at DATETIME,
    completed_at DATETIME,
    expires_at DATETIME,
    result_ciphertext BLOB,
    result_type TEXT,
    result_at DATETIME,
    result_expires_at DATETIME,
    result_acked_at DATETIME,
    error_code TEXT
);
CREATE INDEX IF NOT EXISTS idx_bot_commands_pending ON bot_commands(bot_id, state, created_at);
CREATE INDEX IF NOT EXISTS idx_bot_commands_sender ON bot_commands(sender_user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_commands_request ON bot_commands(bot_id, sender_user_id, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS bot_events (
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    event_id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    envelope_json TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (bot_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_bot_events_created ON bot_events(created_at);

CREATE TABLE IF NOT EXISTS bot_event_cursors (
    bot_id TEXT PRIMARY KEY REFERENCES bot_identities(id) ON DELETE CASCADE,
    acked_seq INTEGER NOT NULL DEFAULT 0,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bot_state (
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    scope_kind TEXT NOT NULL CHECK(scope_kind IN ('bot','room','user','session','user-room')),
    scope_key TEXT NOT NULL DEFAULT '',
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value_ciphertext BLOB NOT NULL,
    record_version INTEGER NOT NULL DEFAULT 1,
    schema_version INTEGER NOT NULL DEFAULT 1,
    expires_at DATETIME,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (bot_id, scope_kind, scope_key, namespace, key)
);
CREATE INDEX IF NOT EXISTS idx_bot_state_expiry ON bot_state(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bot_state_prefix ON bot_state(bot_id, scope_kind, scope_key, namespace);

CREATE TABLE IF NOT EXISTS bot_state_migrations (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    namespace TEXT NOT NULL,
    capsule_version_id TEXT REFERENCES bot_capsule_versions(id),
    from_version INTEGER NOT NULL,
    to_version INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','completed','failed')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME,
    error_code TEXT
);

CREATE TABLE IF NOT EXISTS bot_timers (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    name TEXT,
    kind TEXT NOT NULL CHECK(kind IN ('recurring','once','interval')),
    schedule_when TEXT NOT NULL,
    timezone TEXT,
    scope_kind TEXT NOT NULL CHECK(scope_kind IN ('bot','room','user','session','user-room')),
    scope_key TEXT NOT NULL DEFAULT '',
    catchup TEXT NOT NULL DEFAULT 'skip'
        CHECK(catchup IN ('skip','coalesce','run-all','fire-once-if-still-relevant')),
    payload_ciphertext BLOB,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active','cancelled','fired','expired')),
    next_fire_at DATETIME,
    last_fired_at DATETIME,
    fire_count INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    cancelled_at DATETIME
);
CREATE INDEX IF NOT EXISTS idx_bot_timers_due ON bot_timers(status, next_fire_at);
CREATE INDEX IF NOT EXISTS idx_bot_timers_bot ON bot_timers(bot_id, status);

CREATE TABLE IF NOT EXISTS bot_surfaces (
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    surface_id TEXT NOT NULL,
    capsule_id TEXT NOT NULL REFERENCES bot_capsules(id) ON DELETE CASCADE,
    room_id TEXT REFERENCES rooms(id) ON DELETE CASCADE,
    session_id TEXT,
    scope_kind TEXT NOT NULL CHECK(scope_kind IN ('room','session','user')),
    scope_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL DEFAULT 0,
    expires_at DATETIME,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (bot_id, surface_id)
);

CREATE TABLE IF NOT EXISTS bot_surface_snapshots (
    bot_id TEXT NOT NULL,
    surface_id TEXT NOT NULL,
    recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('shared','user')),
    recipient_user_id TEXT NOT NULL DEFAULT '',
    sequence INTEGER NOT NULL,
    ciphertext BLOB NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME,
    PRIMARY KEY (bot_id, surface_id, recipient_kind, recipient_user_id),
    FOREIGN KEY (bot_id, surface_id) REFERENCES bot_surfaces(bot_id, surface_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bot_assets (
    id TEXT PRIMARY KEY,
    capsule_id TEXT NOT NULL REFERENCES bot_capsules(id) ON DELETE CASCADE,
    scope_kind TEXT NOT NULL CHECK(scope_kind IN ('room','session','user')),
    scope_key TEXT NOT NULL DEFAULT '',
    uploaded_by TEXT NOT NULL REFERENCES users(id),
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    ciphertext BLOB NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bot_assets_capsule ON bot_assets(capsule_id);

CREATE TABLE IF NOT EXISTS bot_asset_key_wraps (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL REFERENCES bot_assets(id) ON DELETE CASCADE,
    recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('room-epoch','user')),
    recipient_id TEXT NOT NULL DEFAULT '',
    epoch INTEGER,
    wrapped_key TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(asset_id, recipient_kind, recipient_id, epoch)
);

CREATE TABLE IF NOT EXISTS bot_asset_bindings (
    capsule_version_id TEXT NOT NULL REFERENCES bot_capsule_versions(id) ON DELETE CASCADE,
    slot_id TEXT NOT NULL,
    scope_kind TEXT NOT NULL CHECK(scope_kind IN ('room','session','user')),
    scope_key TEXT NOT NULL DEFAULT '',
    asset_id TEXT NOT NULL REFERENCES bot_assets(id) ON DELETE CASCADE,
    updated_by TEXT NOT NULL REFERENCES users(id),
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (capsule_version_id, slot_id, scope_kind, scope_key)
);

CREATE TABLE IF NOT EXISTS bot_operator_bindings (
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bound_by TEXT REFERENCES users(id),
    bound_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (bot_id, user_id)
);

CREATE TABLE IF NOT EXISTS bot_operator_queue (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL,
    requester_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    request_id TEXT,
    payload_wraps_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','answered','expired','cancelled')),
    timeout_policy TEXT NOT NULL DEFAULT 'never',
    expires_at DATETIME,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    answered_at DATETIME,
    responded_by TEXT REFERENCES users(id),
    response_ciphertext TEXT
);
CREATE INDEX IF NOT EXISTS idx_bot_operator_queue_pending ON bot_operator_queue(bot_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_bot_operator_queue_expiry ON bot_operator_queue(status, expires_at);

CREATE TABLE IF NOT EXISTS bot_user_messages (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    command_id TEXT REFERENCES bot_commands(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK(kind IN ('command_result','local_message','direct_message','error')),
    result_type TEXT NOT NULL DEFAULT 'text',
    ciphertext BLOB NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME,
    acked_at DATETIME
);
CREATE INDEX IF NOT EXISTS idx_bot_user_messages_inbox ON bot_user_messages(recipient_user_id, acked_at, created_at);

CREATE TABLE IF NOT EXISTS bot_webhooks (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    hook_id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
    secret_setting_key TEXT,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    rotated_at DATETIME,
    revoked_at DATETIME
);

CREATE TABLE IF NOT EXISTS bot_webhook_replays (
    hook_id TEXT NOT NULL REFERENCES bot_webhooks(hook_id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (hook_id, request_id)
);

CREATE TABLE IF NOT EXISTS bot_pending_acks (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    correlation_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','acked','timeout','cancelled')),
    expires_at DATETIME,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at DATETIME,
    UNIQUE(bot_id, correlation_key)
);
CREATE INDEX IF NOT EXISTS idx_bot_pending_acks_expiry ON bot_pending_acks(status, expires_at);

CREATE TABLE IF NOT EXISTS bot_ledger_entries (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    stream_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    ciphertext BLOB NOT NULL,
    prev_hash BLOB NOT NULL,
    entry_hash BLOB NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(bot_id, stream_id, seq),
    UNIQUE(bot_id, stream_id, entry_hash)
);

CREATE TABLE IF NOT EXISTS bot_activity_metadata (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bot_activity_bot_created ON bot_activity_metadata(bot_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_activity_created ON bot_activity_metadata(created_at);
