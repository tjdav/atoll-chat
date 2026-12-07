CREATE TABLE IF NOT EXISTS attachments (
  attachment_id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  thumbnail_file_id TEXT,
  file_size INTEGER NOT NULL,
  padded_size INTEGER NOT NULL,
  content_type TEXT NOT NULL,
  file_name TEXT,
  encryption_key BLOB,
  encryption_salt BLOB,
  downloaded_at INTEGER,
  FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
