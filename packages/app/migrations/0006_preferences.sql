CREATE TABLE IF NOT EXISTS user_preferences (
  key TEXT PRIMARY KEY,
  value_encrypted BLOB NOT NULL,
  user_seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
