CREATE TABLE IF NOT EXISTS nicknames (
  room_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  nickname TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS device_names (
  device_id TEXT PRIMARY KEY,
  encrypted_device_name BLOB NOT NULL,
  user_seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
