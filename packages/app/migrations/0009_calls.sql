CREATE TABLE IF NOT EXISTS calls (
  call_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  initiator_id TEXT NOT NULL,
  call_type TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_seconds INTEGER,
  FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_calls_room ON calls(room_id, started_at DESC);
