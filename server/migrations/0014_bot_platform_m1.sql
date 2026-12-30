-- Bot platform M1 additions (bot-spec-v1 §2.3, §5.5, §5.6, §6).

ALTER TABLE key_transparency_log ADD COLUMN encryption_pubkey TEXT;
ALTER TABLE key_transparency_log ADD COLUMN encryption_key_version INTEGER;

CREATE TABLE IF NOT EXISTS user_encryption_keys (
    user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    version      INTEGER NOT NULL DEFAULT 1,
    pubkey       TEXT NOT NULL,
    kt_leaf_index INTEGER,
    created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS room_publisher_keys (
    id           TEXT PRIMARY KEY,
    room_id      TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    epoch        INTEGER NOT NULL,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key   TEXT NOT NULL,
    signature    TEXT,
    kt_leaf_index INTEGER,
    created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(room_id, epoch, user_id)
);
CREATE INDEX IF NOT EXISTS idx_room_publisher_keys_room_epoch ON room_publisher_keys(room_id, epoch);

CREATE TABLE IF NOT EXISTS bot_sync_events (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_seq     INTEGER NOT NULL,
    event_type   TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bot_sync_events_user_seq ON bot_sync_events(user_id, user_seq);
CREATE INDEX IF NOT EXISTS idx_bot_sync_events_retention ON bot_sync_events(created_at);

CREATE TABLE IF NOT EXISTS bot_drafts (
    id               TEXT PRIMARY KEY,
    owner_user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    composition_json TEXT NOT NULL,
    recipe_id        TEXT,
    preview_json     TEXT,
    created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at       DATETIME
);
CREATE INDEX IF NOT EXISTS idx_bot_drafts_owner ON bot_drafts(owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bot_webhook_events (
    id           TEXT PRIMARY KEY,
    hook_id      TEXT NOT NULL REFERENCES bot_webhooks(hook_id) ON DELETE CASCADE,
    request_id   TEXT,
    status       INTEGER NOT NULL,
    received_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bot_mls_triggers (
    id         TEXT PRIMARY KEY,
    room_id    TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    bot_id     TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK(kind IN ('add','remove')),
    status     TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','consumed','cancelled')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    consumed_at DATETIME
);
CREATE INDEX IF NOT EXISTS idx_bot_mls_triggers_pending ON bot_mls_triggers(room_id, bot_id, status);

ALTER TABLE room_messages ADD COLUMN sender_type TEXT NOT NULL DEFAULT 'user';
ALTER TABLE room_messages ADD COLUMN bot_id TEXT REFERENCES bot_identities(id) ON DELETE SET NULL;
ALTER TABLE room_messages ADD COLUMN bot_signature TEXT;
ALTER TABLE room_messages ADD COLUMN bot_kt_leaf_index INTEGER;
ALTER TABLE room_messages ADD COLUMN attachment_ids_json TEXT;

CREATE TABLE IF NOT EXISTS bot_user_preferences (
    user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bot_id               TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    allow_direct_messages INTEGER NOT NULL DEFAULT 0 CHECK(allow_direct_messages IN (0,1)),
    blocked              INTEGER NOT NULL DEFAULT 0 CHECK(blocked IN (0,1)),
    muted                INTEGER NOT NULL DEFAULT 0 CHECK(muted IN (0,1)),
    updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, bot_id)
);

ALTER TABLE bot_webhooks ADD COLUMN secret_encrypted TEXT;

CREATE TABLE IF NOT EXISTS bot_llm_usage (
    bot_id   TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    day      TEXT NOT NULL,
    units    INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bot_id, day)
);

CREATE TABLE IF NOT EXISTS bot_kill_switch (
    id         INTEGER PRIMARY KEY CHECK(id = 1),
    disabled   INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT
);
INSERT OR IGNORE INTO bot_kill_switch (id, disabled) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS bot_audit_records (
    id          TEXT PRIMARY KEY,
    bot_id      TEXT REFERENCES bot_identities(id) ON DELETE CASCADE,
    capsule_id  TEXT REFERENCES bot_capsules(id) ON DELETE CASCADE,
    actor_id    TEXT,
    action      TEXT NOT NULL,
    metadata_json TEXT,
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bot_audit_bot ON bot_audit_records(bot_id, created_at DESC);
