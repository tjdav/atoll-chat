-- Device linking (docs/device-linking.md): the server relays an end-to-end
-- sealed bundle between a new device and an approving existing device.
CREATE TABLE IF NOT EXISTS device_links (
    id                  TEXT PRIMARY KEY,
    client_id           TEXT NOT NULL,
    platform            TEXT NOT NULL CHECK(platform IN ('web', 'ios', 'android', 'desktop')),
    ephemeral_pubkey    TEXT NOT NULL,
    secret_hash         BLOB NOT NULL,
    code                TEXT NOT NULL,
    approver_pubkey     TEXT,
    approver_session_id TEXT,
    device_id           TEXT,
    session_id          TEXT,
    sealed_bundle       TEXT,
    status              TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'cancelled')),
    created_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at          DATETIME NOT NULL,
    approved_at         DATETIME
);

CREATE INDEX IF NOT EXISTS idx_device_links_expiry ON device_links(expires_at);
