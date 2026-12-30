ALTER TABLE room_messages ADD COLUMN client_message_id TEXT;
ALTER TABLE room_messages ADD COLUMN transcript_hash BLOB;
CREATE UNIQUE INDEX IF NOT EXISTS idx_room_messages_client_message
    ON room_messages(room_id, sender_user_id, sender_client_id, client_message_id)
    WHERE client_message_id IS NOT NULL;
