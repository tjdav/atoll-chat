CREATE TABLE IF NOT EXISTS mls_rooms (
  room_id TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL DEFAULT 0,
  group_state BLOB NOT NULL,
  pending_commit BLOB,
  welcome_processed INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS room_secrets (
  room_id TEXT PRIMARY KEY,
  rmk_encrypted BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
