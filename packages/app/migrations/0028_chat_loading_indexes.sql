-- Room-scoped chat loading helpers: attachments/reactions are queried per room
-- without scanning the whole table, and undecrypted rows are found without
-- loading large ciphertext blobs from every message.
CREATE INDEX IF NOT EXISTS idx_attachments_room_message ON attachments(room_id, message_id);
CREATE INDEX IF NOT EXISTS idx_reactions_room_message ON reactions(room_id, message_id);
CREATE INDEX IF NOT EXISTS idx_messages_room_undecrypted
  ON messages(room_id, created_at)
  WHERE plaintext IS NULL AND deleted_at IS NULL;
