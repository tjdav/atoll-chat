-- Pending ownership transfers (three-step initiate / accept / cancel).
CREATE TABLE IF NOT EXISTS room_transfers (
    room_id      TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
    from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_room_transfers_to ON room_transfers(to_user_id);
