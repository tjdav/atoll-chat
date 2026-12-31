CREATE TABLE IF NOT EXISTS room_bot_declined_capabilities (
    grant_id TEXT NOT NULL REFERENCES room_bot_grants(id) ON DELETE CASCADE,
    capability TEXT NOT NULL,
    declined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (grant_id, capability)
);
