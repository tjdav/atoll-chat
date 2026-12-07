CREATE TABLE IF NOT EXISTS messages (
  message_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_type TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  content_type TEXT NOT NULL,
  ciphertext BLOB NOT NULL,
  plaintext TEXT,
  reply_to TEXT,
  edit_of TEXT,
  edit_sequence INTEGER NOT NULL DEFAULT 0,
  send_state TEXT NOT NULL DEFAULT 'sent',
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER,
  expires_at INTEGER,
  FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_room_epoch_seq ON messages(room_id, epoch, seq);
CREATE INDEX IF NOT EXISTS idx_messages_room_created ON messages(room_id, created_at);

CREATE TABLE IF NOT EXISTS message_versions (
  message_id TEXT NOT NULL,
  version_seq INTEGER NOT NULL,
  ciphertext BLOB NOT NULL,
  plaintext TEXT,
  edit_sequence INTEGER NOT NULL,
  edited_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, version_seq),
  FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reactions (
  reaction_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_reactions_message ON reactions(message_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS local_messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  speaker TEXT NOT NULL,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL,
  card_data TEXT,
  created_at INTEGER NOT NULL,
  dismissed_at INTEGER,
  searchable INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_local_messages_room ON local_messages(room_id, created_at);
