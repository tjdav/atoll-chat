-- Bot MLS target support and explicit per-(room, bot) MLS membership state.

CREATE TABLE key_packages_new (
    id             TEXT PRIMARY KEY,
    user_id        TEXT REFERENCES users(id) ON DELETE CASCADE,
    bot_id         TEXT REFERENCES bot_identities(id) ON DELETE CASCADE,
    client_id      TEXT NOT NULL,
    cipher_suite   INTEGER NOT NULL DEFAULT 1,
    key_package    BLOB NOT NULL,
    init_key_hash  BLOB,
    is_last_resort INTEGER NOT NULL DEFAULT 0,
    consumed       INTEGER NOT NULL DEFAULT 0,
    consumed_at    DATETIME,
    created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (
        (user_id IS NOT NULL AND bot_id IS NULL)
        OR
        (user_id IS NULL AND bot_id IS NOT NULL)
    )
);
INSERT INTO key_packages_new (
    id, user_id, bot_id, client_id, cipher_suite, key_package, init_key_hash,
    is_last_resort, consumed, consumed_at, created_at
)
SELECT
    id, user_id, NULL, client_id, cipher_suite, key_package, init_key_hash,
    is_last_resort, consumed, consumed_at, created_at
FROM key_packages;
DROP TABLE key_packages;
ALTER TABLE key_packages_new RENAME TO key_packages;
CREATE INDEX idx_kp_claim_order
    ON key_packages(user_id, consumed, is_last_resort, created_at ASC, id ASC)
    WHERE consumed = 0 AND user_id IS NOT NULL;
CREATE INDEX idx_kp_bot_active
    ON key_packages(bot_id, client_id, consumed)
    WHERE consumed = 0 AND bot_id IS NOT NULL;

CREATE TABLE welcomes_new (
    id                  TEXT PRIMARY KEY,
    room_id             TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    recipient_user_id   TEXT REFERENCES users(id) ON DELETE CASCADE,
    recipient_bot_id    TEXT REFERENCES bot_identities(id) ON DELETE CASCADE,
    recipient_client_id TEXT NOT NULL,
    welcome_data        BLOB NOT NULL,
    consumed            INTEGER NOT NULL DEFAULT 0,
    created_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (
        (recipient_user_id IS NOT NULL AND recipient_bot_id IS NULL)
        OR
        (recipient_user_id IS NULL AND recipient_bot_id IS NOT NULL)
    )
);
INSERT INTO welcomes_new (
    id, room_id, recipient_user_id, recipient_bot_id, recipient_client_id,
    welcome_data, consumed, created_at
)
SELECT
    id, room_id, recipient_user_id, NULL, recipient_client_id,
    welcome_data, consumed, created_at
FROM welcomes;
DROP TABLE welcomes;
ALTER TABLE welcomes_new RENAME TO welcomes;
CREATE INDEX idx_welcomes_recipient
    ON welcomes(recipient_user_id, consumed, created_at DESC);
CREATE INDEX idx_welcomes_bot_recipient
    ON welcomes(recipient_bot_id, consumed, created_at DESC);

CREATE TABLE pending_mls_adds_new (
    id               TEXT PRIMARY KEY,
    room_id          TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    target_user_id   TEXT REFERENCES users(id) ON DELETE CASCADE,
    target_bot_id    TEXT REFERENCES bot_identities(id) ON DELETE CASCADE,
    target_client_id TEXT NOT NULL,
    key_package_id   TEXT NOT NULL REFERENCES key_packages(id),
    queued_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    consumed_at      DATETIME,
    repair           INTEGER NOT NULL DEFAULT 0 CHECK(repair IN (0,1)),
    CHECK (
        (target_user_id IS NOT NULL AND target_bot_id IS NULL)
        OR
        (target_user_id IS NULL AND target_bot_id IS NOT NULL)
    )
);
INSERT INTO pending_mls_adds_new (
    id, room_id, target_user_id, target_bot_id, target_client_id,
    key_package_id, queued_at, consumed_at, repair
)
SELECT
    id, room_id, target_user_id, NULL, target_client_id,
    key_package_id, queued_at, consumed_at, repair
FROM pending_mls_adds;
DROP TABLE pending_mls_adds;
ALTER TABLE pending_mls_adds_new RENAME TO pending_mls_adds;
CREATE INDEX idx_pending_mls_adds_active
    ON pending_mls_adds(room_id, consumed_at) WHERE consumed_at IS NULL;
CREATE INDEX idx_pending_mls_adds_bot_active
    ON pending_mls_adds(room_id, target_bot_id, consumed_at)
    WHERE consumed_at IS NULL AND target_bot_id IS NOT NULL;

CREATE TABLE pending_mls_removes_new (
    id                  TEXT PRIMARY KEY,
    room_id             TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    target_user_id      TEXT REFERENCES users(id) ON DELETE CASCADE,
    target_bot_id       TEXT REFERENCES bot_identities(id) ON DELETE CASCADE,
    queued_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    stale_at            DATETIME,
    consumed_at         DATETIME,
    cancelled_at        DATETIME,
    remove_confirmed_at DATETIME,
    target_client_id    TEXT,
    CHECK (
        (target_user_id IS NOT NULL AND target_bot_id IS NULL)
        OR
        (target_user_id IS NULL AND target_bot_id IS NOT NULL)
    )
);
INSERT INTO pending_mls_removes_new (
    id, room_id, target_user_id, target_bot_id, queued_at, stale_at,
    consumed_at, cancelled_at, remove_confirmed_at, target_client_id
)
SELECT
    id, room_id, target_user_id, NULL, queued_at, stale_at,
    consumed_at, cancelled_at, remove_confirmed_at, target_client_id
FROM pending_mls_removes;
DROP TABLE pending_mls_removes;
ALTER TABLE pending_mls_removes_new RENAME TO pending_mls_removes;
CREATE INDEX idx_pending_mls_removes_active
    ON pending_mls_removes(room_id, consumed_at)
    WHERE consumed_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX idx_pending_mls_removes_bot_active
    ON pending_mls_removes(room_id, target_bot_id, consumed_at)
    WHERE consumed_at IS NULL AND cancelled_at IS NULL AND target_bot_id IS NOT NULL;

CREATE TABLE bot_mls_memberships (
    room_id          TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    bot_id           TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    state            TEXT NOT NULL DEFAULT 'none' CHECK (state IN (
        'none',
        'key-package-ready',
        'pending-add',
        'welcome-ready',
        'joined',
        'pending-remove',
        'removed'
    )),
    detail           TEXT,
    failure_count    INTEGER NOT NULL DEFAULT 0,
    last_error       TEXT,
    repair_requested INTEGER NOT NULL DEFAULT 0 CHECK(repair_requested IN (0,1)),
    joined_epoch     INTEGER NOT NULL DEFAULT 0,
    joined_seq       INTEGER NOT NULL DEFAULT 0,
    joined_at        DATETIME,
    created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (room_id, bot_id)
);
CREATE INDEX idx_bot_mls_memberships_bot ON bot_mls_memberships(bot_id, state);

-- Legacy trigger rows are not authoritative: reconciliation rebuilds desired
-- membership from current active read_content grants.
DELETE FROM bot_mls_triggers;
