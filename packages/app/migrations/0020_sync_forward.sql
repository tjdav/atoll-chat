CREATE TABLE IF NOT EXISTS starred_items (
  item_id TEXT NOT NULL,
  item_type TEXT NOT NULL,
  room_id TEXT NOT NULL,
  user_seq INTEGER NOT NULL DEFAULT 0,
  starred_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (item_id, item_type)
);

CREATE INDEX IF NOT EXISTS idx_starred_items_room ON starred_items(room_id, starred_at DESC);

CREATE TABLE IF NOT EXISTS bot_settings (
  bot_id TEXT NOT NULL,
  key TEXT NOT NULL,
  is_secret INTEGER NOT NULL DEFAULT 0,
  value_encrypted_client BLOB,
  user_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, key)
);
