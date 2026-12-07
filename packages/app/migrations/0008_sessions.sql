CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  extension_id TEXT NOT NULL,
  session_type TEXT NOT NULL,
  metadata_encrypted BLOB,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_room ON sessions(room_id, position);
