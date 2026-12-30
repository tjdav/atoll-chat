-- Bot platform client storage (bot-spec-v1 §5.5, §6; client migration batch 0029).

CREATE TABLE IF NOT EXISTS capsules (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    handle TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    icon TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    active_version_id TEXT,
    visibility TEXT NOT NULL DEFAULT 'private',
    metadata_json TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS capsule_versions (
    id TEXT PRIMARY KEY,
    capsule_id TEXT NOT NULL,
    version TEXT NOT NULL,
    manifest_json TEXT NOT NULL,
    min_runtime_version TEXT NOT NULL DEFAULT '0.1.0',
    min_catalog_version TEXT NOT NULL DEFAULT '1.0',
    status TEXT NOT NULL DEFAULT 'pending',
    activated_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT 0,
    UNIQUE(capsule_id, version)
);
CREATE TABLE IF NOT EXISTS capsule_assets_cache (
    asset_id TEXT PRIMARY KEY,
    capsule_id TEXT NOT NULL,
    mime_type TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    ciphertext_blob BLOB,
    cached_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bots (
    id TEXT PRIMARY KEY,
    capsule_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    handle TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    key_bundle_version INTEGER NOT NULL DEFAULT 1,
    metadata_json TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bot_grants (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    capsule_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    scopes_json TEXT NOT NULL DEFAULT '[]',
    version_id TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0,
    UNIQUE(room_id, bot_id)
);
CREATE TABLE IF NOT EXISTS bot_settings (
    bot_id TEXT NOT NULL,
    scope_kind TEXT NOT NULL CHECK(scope_kind IN ('user','room','bot')),
    scope_id TEXT NOT NULL DEFAULT '',
    key TEXT NOT NULL,
    is_secret INTEGER NOT NULL DEFAULT 0,
    value_encrypted_client TEXT,
    value_encrypted_bot TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bot_id, scope_kind, scope_id, key)
);
CREATE TABLE IF NOT EXISTS bot_commands (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    action TEXT NOT NULL,
    request_id TEXT,
    ciphertext TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued',
    result_type TEXT,
    result_ciphertext TEXT,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bot_command_results (
    command_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    result_type TEXT NOT NULL DEFAULT 'text',
    fetched_at INTEGER,
    acked_at INTEGER
);
CREATE TABLE IF NOT EXISTS bot_local_messages (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    room_id TEXT,
    command_id TEXT,
    kind TEXT NOT NULL DEFAULT 'local_message',
    result_type TEXT NOT NULL DEFAULT 'text',
    ciphertext TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT 0,
    acked_at INTEGER
);
CREATE TABLE IF NOT EXISTS bot_inbox_threads (
    bot_id TEXT PRIMARY KEY,
    display_name TEXT,
    handle TEXT,
    last_message_at INTEGER,
    unread_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bot_inbox_messages (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'direct_message',
    result_type TEXT NOT NULL DEFAULT 'text',
    ciphertext TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    acked_at INTEGER
);
CREATE TABLE IF NOT EXISTS room_publisher_keys (
    room_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    public_key TEXT NOT NULL,
    signature TEXT,
    kt_leaf_index INTEGER,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room_id, epoch, user_id)
);
CREATE TABLE IF NOT EXISTS surface_state_cache (
    surface_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    room_id TEXT,
    sequence INTEGER NOT NULL DEFAULT 0,
    shared_ciphertext TEXT,
    overlay_ciphertext TEXT,
    expires_at INTEGER,
    updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bot_activity_cache (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    metadata_json TEXT,
    created_at INTEGER NOT NULL DEFAULT 0
);
