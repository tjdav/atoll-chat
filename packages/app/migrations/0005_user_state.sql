CREATE TABLE IF NOT EXISTS read_state (
  room_id TEXT PRIMARY KEY,
  last_read_message_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS drafts (
  room_id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  reply_to TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox (
  outbox_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_attempt_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_room ON outbox(room_id, created_at);

CREATE TABLE IF NOT EXISTS blocked_users (
  user_id TEXT PRIMARY KEY,
  blocked_at INTEGER NOT NULL
);
