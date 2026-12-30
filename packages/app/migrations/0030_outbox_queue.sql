ALTER TABLE outbox ADD COLUMN queue_seq INTEGER;
ALTER TABLE outbox ADD COLUMN last_error TEXT;
ALTER TABLE outbox ADD COLUMN state TEXT NOT NULL DEFAULT 'queued';
UPDATE outbox SET queue_seq = created_at WHERE queue_seq IS NULL;
CREATE INDEX IF NOT EXISTS idx_outbox_room_seq ON outbox(room_id, queue_seq);
