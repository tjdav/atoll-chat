-- Local-only attachments (documents/media added from the curation views, or
-- drafts before a message exists) have no owning message. SQLite cannot drop
-- NOT NULL in place, so rebuild the table with a nullable message_id while
-- keeping the cascade for real message attachments (V2-205).
CREATE TABLE attachments_new (
  attachment_id TEXT PRIMARY KEY,
  message_id TEXT,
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
  thumbnail_size INTEGER,
  thumbnail_padded_size INTEGER,
  thumbnail_key BLOB,
  FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
);

INSERT INTO attachments_new (
  attachment_id, message_id, room_id, file_id, thumbnail_file_id, file_size,
  padded_size, content_type, file_name, encryption_key, encryption_salt,
  downloaded_at, thumbnail_size, thumbnail_padded_size, thumbnail_key
)
SELECT
  attachment_id, message_id, room_id, file_id, thumbnail_file_id, file_size,
  padded_size, content_type, file_name, encryption_key, encryption_salt,
  downloaded_at, thumbnail_size, thumbnail_padded_size, thumbnail_key
FROM attachments;

DROP TABLE attachments;
ALTER TABLE attachments_new RENAME TO attachments;

CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
